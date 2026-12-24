/**
 * Shadow evaluations record measurements independently of the turn's decisions.
 * The packet projects conversation text and tool metadata for the external
 * backend. The event stores the packet's digest and the evaluation outcome.
 */
import { createHash } from "node:crypto";
import {
  type DecisionAnswer,
  type DecisionEvaluation,
  type DecisionHookPoint,
  type DecisionQuestion,
} from "../contract/mod.ts";
import {
  DecisionGateRequestInvalidError,
  HostedProviderCredentialMissingError,
  jevUsageCost,
  type WorkbenchMessage,
} from "../providers/mod.ts";
import { generateSpanId, generateULID, sanitizeBoundaryText } from "../kernel/mod.ts";
import { CONVERSATION_SUMMARY_MARKER } from "../context/mod.ts";
import { decisionEvaluatedEvent } from "../store/events/builders.ts";
import type { EventInsert } from "../store/generated/rows.ts";
import { classifyErrorKind } from "./errors.ts";
import { writeMaybe } from "./event-writes.ts";
import type { RoutedTurn } from "./routed-turn.ts";
import { commitEvent, type TurnSession, type TurnState } from "./turn-state.ts";

export type { DecisionGateServices } from "./runtime-types.ts";
import type { DecisionGateServices } from "./runtime-types.ts";

/**
 * The loop signals a `post_tool` packet carries beyond the shared fields:
 * what the step budget already knows about the step that just ran.
 */
export interface ToolStepShadowSignals {
  readonly toolSteps: number;
  readonly maxToolSteps: number;
  readonly allRepeats: boolean;
  readonly approvalDenied: boolean;
  readonly stepErrorCount: number;
}

/** What one state packet and the digest over it. */
export interface DecisionStatePacket {
  /** The serialized packet: JSON, bounded to the configured ceiling. */
  readonly state: string;
  /** sha256 hex over `state`, for offline replay and calibration. */
  readonly state_sha256: string;
  /** The packet's UTF-8 byte length. */
  readonly state_bytes: number;
}

/** The bounded prefix carried for the turn's current user prompt. */
const PROMPT_PREFIX_BYTES = 4 * 1024;

// Jev's default 64k request context covers state and all questions together.
// The adapter never enables long context. Integer nanodollars keep exact fits
// stable across repeated reservations at the standard input rate.
const CALL_RESERVE = Math.round(jevUsageCost(65_536, 0).costUsd * 1e9);
/** Number of recent transcript messages sampled for the packet. */
const RECENT_MESSAGES = 3;
/** The bounded prefix carried for each recent conversation message. */
const RECENT_MESSAGE_BYTES = 512;

/**
 * `text` as a sanitized bounded prefix, or undefined when it holds no
 * non-whitespace content.
 */
function boundedPrefix(text: string, maxBytes: number): string | undefined {
  if (maxBytes === 0) return undefined;
  const sanitized = sanitizeBoundaryText(text.slice(0, maxBytes), maxBytes).trim();
  return sanitized === "" ? undefined : sanitized;
}

/** The `recent_turns_summary` field: last conversation message prefixes. */
function recentTurnsSummary(
  conversation: readonly WorkbenchMessage[],
  maxBytes: number,
): Array<{ role: string; prefix?: string }> {
  return conversation.slice(-RECENT_MESSAGES).map((message) => {
    // A pinned compression summary can contain older tool output.
    const metadataOnly = message.role === "tool" ||
      (message.role === "assistant" && (message.toolCalls?.length ?? 0) > 0) ||
      message.content.startsWith(CONVERSATION_SUMMARY_MARKER);
    const prefix = metadataOnly ? undefined : boundedPrefix(message.content, maxBytes);
    return {
      role: message.role,
      ...(prefix === undefined ? {} : { prefix }),
    };
  });
}

/** The `estimated_transcript_tokens` field: the engine's 4-char estimate. */
function estimatedTranscriptTokens(
  conversation: readonly WorkbenchMessage[],
): number {
  const characters = conversation.reduce((total, message) => total + message.content.length, 0);
  return Math.ceil(characters / 4);
}

/**
 * Shrink optional fields before serializing so the byte ceiling preserves
 * valid JSON, even when escaping expands the message prefixes.
 */
export function buildDecisionStatePacket(input: {
  readonly hookPoint: DecisionHookPoint;
  readonly state: TurnState;
  readonly maxStateBytes: number;
  /** The active model's context window; undefined when the row has none. */
  readonly contextWindow: number | undefined;
  /** The transcript messages already loaded for this turn. */
  readonly conversation: readonly WorkbenchMessage[];
  /** Loop signals; present for `post_tool` packets only. */
  readonly signals?: ToolStepShadowSignals;
}): DecisionStatePacket {
  const { state } = input;
  const fields: Record<string, unknown> = {
    hook_point: input.hookPoint,
    active_model_slug: state.selectedForEvents?.slug ?? null,
    active_model_tier: state.selectedForReceipt?.tier ?? null,
    mode: "shadow",
    estimated_transcript_tokens: estimatedTranscriptTokens(input.conversation),
    context_window: input.contextWindow ?? null,
    recent_tool_calls: state.recentToolCalls.map((call) => ({
      step: call.step,
      commandId: call.commandId,
      outcome: call.outcome,
    })),
    last_step_failure: state.lastStepFailure === undefined
      ? null
      : {
        commandId: state.lastStepFailure.commandId,
        refused: state.lastStepFailure.refused,
      },
  };
  if (input.hookPoint === "post_tool" && input.signals !== undefined) {
    fields["loop_signals"] = {
      tool_steps: input.signals.toolSteps,
      max_tool_steps: input.signals.maxToolSteps,
      all_repeats: input.signals.allRepeats,
      approval_denied: input.signals.approvalDenied,
      step_error_count: input.signals.stepErrorCount,
    };
  }
  let textBudget = PROMPT_PREFIX_BYTES;
  for (;;) {
    const packet = JSON.stringify({
      ...fields,
      last_user_prompt: boundedPrefix(state.session.prompt, textBudget),
      recent_turns_summary: recentTurnsSummary(input.conversation, Math.min(textBudget, RECENT_MESSAGE_BYTES)),
    });
    const bytes = Buffer.byteLength(packet);
    if (bytes <= input.maxStateBytes) {
      return {
        state: packet,
        state_sha256: createHash("sha256").update(packet, "utf8").digest("hex"),
        state_bytes: bytes,
      };
    }
    if (textBudget > 0) {
      textBudget = Math.floor(textBudget / 2);
    } else if ("recent_tool_calls" in fields) {
      delete fields["recent_tool_calls"];
      delete fields["last_step_failure"];
    } else {
      throw new RangeError("Decision packet metadata exceeds the byte ceiling");
    }
  }
}

// ─── the initial question vectors ────────────────────────────────────────────

/**
 * The content-addressed version of one question: sha256 over the JSON of
 * `{ type, instructions, criteria }`. Changing a question's text or rubric
 * changes its version, which is what makes recorded answers comparable
 * across gate runs.
 */
export function questionVersion(question: DecisionQuestion): string {
  const canonical = JSON.stringify({
    type: question.type,
    instructions: question.instructions,
    criteria: question.criteria ?? null,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

function questionVersions(
  questions: Readonly<Record<string, DecisionQuestion>>,
): Readonly<Record<string, string>> {
  const versions: Record<string, string> = {};
  for (const [key, question] of Object.entries(questions)) {
    versions[key] = questionVersion(question);
  }
  return Object.freeze(versions);
}

/** The pre-turn vectors: four questions in one forward pass. */
export function buildPreTurnQuestions(): Readonly<
  Record<string, DecisionQuestion>
> {
  return Object.freeze({
    needs_frontier: {
      type: "predicate",
      instructions: "Does this request require deep architectural judgment, subtle multi-file code review, or high-stakes evaluation beyond routine tool coordination?",
    },
    missing_spec: {
      type: "predicate",
      instructions: "Are key requirements ambiguous or contradictory such that proceeding without clarification would require guessing?",
    },
    blast_radius: {
      type: "score",
      instructions: "Rate the blast radius and reversibility of the requested action.",
      criteria: Object.freeze([
        "0_read_only",
        "1_reversible_local",
        "2_multi_file_edit",
        "3_shared_state_or_git",
        "4_external_or_irreversible",
      ]),
    },
    suggested_lane: {
      type: "choice",
      instructions: "Which execution lane best fits this turn?",
      criteria: Object.freeze({
        local_private: "Offline or trivial local lookup",
        flash_coordinator: "Routine tool coordination, triage, or bounded edits",
        frontier_worklet: "Deep design, complex debugging, or judging frontier work",
        human_gate: "Ambiguous intent, policy boundary, or irreversible action requiring operator confirmation",
      }),
    },
  });
}

/** The post-tool vectors: three questions in one forward pass. */
export function buildPostToolQuestions(): Readonly<
  Record<string, DecisionQuestion>
> {
  return Object.freeze({
    loop_stalled: {
      type: "predicate",
      instructions: "Is the agent repeating failed approaches, thrashing, or failing to make concrete progress toward the user's goal?",
    },
    constraint_drift: {
      type: "predicate",
      instructions: "Do the recent tool calls or failures suggest the agent is drifting away from stated constraints or rationalizing an error?",
    },
    escalate_now: {
      type: "predicate",
      instructions: "Should the harness escalate the next step to a higher-capability model or pause for the operator instead of letting the current model continue?",
    },
  });
}

/**
 * The recorded version map for each hook point, computed once at module load
 * so the digests are deterministic for the life of the process and identical
 * across every turn.
 */
export const PRE_TURN_QUESTION_VERSIONS: Readonly<
  Record<string, string>
> = questionVersions(buildPreTurnQuestions());
export const POST_TOOL_QUESTION_VERSIONS: Readonly<
  Record<string, string>
> = questionVersions(buildPostToolQuestions());

// ─── the event record ────────────────────────────────────────────────────────

/** The fields every `decision_evaluated` `content` carries. */
interface ContentBase {
  mode: "shadow";
  hook_point: DecisionHookPoint;
  question_versions: Record<string, string>;
  state_sha256: string | null;
  state_bytes: number | null;
  active_model: string | null;
  tool_step: number;
}

/** The `content` of a successful evaluation. */
type OkContent = ContentBase & {
  status: "ok";
  answers: Record<string, DecisionAnswer>;
};

/** The `content` of a failed evaluation. */
type ErrorContent = ContentBase & {
  status: "error";
  error_class: string;
};

function baseContent(
  state: TurnState,
  hookPoint: DecisionHookPoint,
  packet: DecisionStatePacket | undefined,
  versions: Readonly<Record<string, string>>,
  toolStep: number,
): ContentBase {
  return {
    mode: "shadow",
    hook_point: hookPoint,
    question_versions: { ...versions },
    state_sha256: packet?.state_sha256 ?? null,
    state_bytes: packet?.state_bytes ?? null,
    active_model: state.selectedForEvents?.slug ?? null,
    tool_step: toolStep,
  };
}

/** The event row for one evaluation outcome. */
function decisionEventRow(
  services: DecisionGateServices,
  state: TurnState,
  hookPoint: DecisionHookPoint,
  content: OkContent | ErrorContent,
  evaluation?: DecisionEvaluation,
  errorClass?: string,
): EventInsert {
  const { session } = state;
  return decisionEvaluatedEvent({
    event_id: generateULID(),
    session_id: session.sessionId,
    trace_id: session.traceId,
    span_id: generateSpanId(),
    parent_span_id: session.turnRootSpanId,
    principal_id: session.principalId,
    principal_type: "human",
    action: "evaluate",
    resource: hookPoint,
    authz_basis: "system",
    ...session.authnEventFields,
    model_id: evaluation?.model ?? services.gate.model,
    provider: evaluation?.provider ?? services.gate.provider,
    api: "systemone",
    tokens_input: evaluation?.usage.inputTokens ?? null,
    tokens_output: evaluation?.usage.outputTokens ?? null,
    cost_total: evaluation?.usage.costUsd ?? null,
    duration_ms: evaluation?.durationMs ?? null,
    provider_error_class: errorClass ?? null,
    content: JSON.stringify(content),
  });
}

/**
 * Record packet preparation and backend failures by class. Caller cancellation
 * ends the evaluation without a decision event.
 */
export async function runShadowEvaluation(input: {
  readonly services: DecisionGateServices;
  readonly state: TurnState;
  readonly store: Parameters<typeof commitEvent>[0];
  readonly hookPoint: DecisionHookPoint;
  readonly conversation: readonly WorkbenchMessage[];
  readonly contextWindow: number | undefined;
  readonly signals?: ToolStepShadowSignals;
  readonly signal?: AbortSignal;
}): Promise<void> {
  const { services, state, store, hookPoint, signal } = input;
  if (signal?.aborted) return;
  const spend = state.shadowSpend;
  const ceiling = services.config.turnLimitUsd;
  const projected = spend.pricedNanoUsd + spend.reservedNanoUsd + CALL_RESERVE;
  if (ceiling !== undefined && (spend.exceededReserve || projected / 1e9 > ceiling)) {
    spend.skipped++;
    if (ceiling > 0 && ceiling < CALL_RESERVE / 1e9) spend.minimumNanoUsd = CALL_RESERVE;
    return;
  }
  const questions = hookPoint === "pre_turn"
    ? buildPreTurnQuestions()
    : buildPostToolQuestions();
  const versions = hookPoint === "pre_turn"
    ? PRE_TURN_QUESTION_VERSIONS
    : POST_TOOL_QUESTION_VERSIONS;
  const toolStep = state.toolSteps;
  let packet: DecisionStatePacket | undefined;
  let evaluation: DecisionEvaluation;
  try {
    packet = buildDecisionStatePacket({
      hookPoint,
      state,
      maxStateBytes: services.config.maxStateBytes,
      contextWindow: input.contextWindow,
      conversation: input.conversation,
      ...(input.signals === undefined ? {} : { signals: input.signals }),
    });
    // A timeout or missing usage cannot establish that the call was free.
    spend.reservedNanoUsd += CALL_RESERVE;
    try {
      evaluation = await services.gate.evaluate({ hookPoint, state: packet.state, questions }, signal);
    } catch (error) {
      // Only these adapter refusals establish that no request was sent.
      if (error instanceof DecisionGateRequestInvalidError ||
          error instanceof HostedProviderCredentialMissingError) {
        spend.reservedNanoUsd -= CALL_RESERVE;
      }
      throw error;
    }
    const charge = Math.round(evaluation.usage.costUsd * 1e9);
    if (Number.isSafeInteger(charge) && charge > 0 && evaluation.usage.inputTokens > 0) {
      spend.pricedNanoUsd += charge;
      if (charge > CALL_RESERVE) spend.exceededReserve = true;
      spend.reservedNanoUsd -= CALL_RESERVE;
    }
    if (
      evaluation.hookPoint !== hookPoint ||
      Object.keys(evaluation.answers).length !== Object.keys(questions).length ||
      Object.entries(questions).some(([key, question]) => evaluation.answers[key]?.type !== question.type)
    ) {
      throw new TypeError("Decision evaluation does not match its questions");
    }
  } catch (error: unknown) {
    if (signal?.aborted) return;
    // The class label is a fixed literal from the classifier's table, never
    // the error's own message: a provider failure text can quote what it
    // received, and this row must carry no packet content beyond the digest.
    const errorClass = classifyErrorKind(error);
    await writeMaybe(
      () => commitEvent(store, decisionEventRow(
        services,
        state,
        hookPoint,
        {
          ...baseContent(state, hookPoint, packet, versions, toolStep),
          status: "error",
          error_class: errorClass,
        },
        undefined,
        errorClass,
      )),
      true,
      state.audit.noteSkippedEventWrite,
    );
    return;
  }
  if (signal?.aborted) return;
  await writeMaybe(
    () => commitEvent(store, decisionEventRow(
      services,
      state,
      hookPoint,
      {
        ...baseContent(state, hookPoint, packet, versions, toolStep),
        status: "ok",
        answers: { ...evaluation.answers } as Record<string, DecisionAnswer>,
      },
      evaluation,
    )),
    true,
    state.audit.noteSkippedEventWrite,
  );
}

// ─── the pipeline seams ──────────────────────────────────────────────────────

/**
 * Whether this turn's gate is configured to evaluate `hookPoint` at all.
 * The pipeline calls this before building anything, so an unconfigured turn
 * costs no packet and no event.
 */
export function decisionHookEnabled(
  services: DecisionGateServices | undefined,
  hook: "pre_turn" | "post_tool",
): services is DecisionGateServices {
  return services !== undefined && services.config.mode === "shadow" &&
    services.config.hooks.includes(hook);
}

export function isCompanionDecisionTurn(session: TurnSession): boolean {
  return !session.isNextWork && !session.usesRepoAskContext && session.workletId === undefined;
}

/**
 * The `pre_turn` hook: run after the transcript is loaded and before the
 * agent loop starts. Skipped for a cancelled turn, which owes the log no
 * evaluation and no error event.
 */
export async function runPreTurnShadow(input: {
  readonly services: DecisionGateServices;
  readonly state: TurnState;
  readonly store: Parameters<typeof commitEvent>[0];
  readonly conversation: readonly WorkbenchMessage[];
  readonly contextWindow: number | undefined;
  readonly signal?: AbortSignal;
}): Promise<void> {
  await runShadowEvaluation({
    services: input.services,
    state: input.state,
    store: input.store,
    hookPoint: "pre_turn",
    conversation: input.conversation,
    contextWindow: input.contextWindow,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
}

/**
 * The `post_tool` hook, as the agent loop calls it: no-op unless the turn's
 * gate is configured with `post_tool` enabled, so an unconfigured turn pays
 * only this call. Skipped when the turn is cancelled.
 */
export async function decidePostToolShadow(
  turn: RoutedTurn,
  conversation: readonly WorkbenchMessage[],
  step: {
    readonly allRepeats: boolean;
    readonly approvalDenied: boolean;
  },
  stepErrorCount: number,
): Promise<void> {
  const services = turn.ports.decisionGate;
  if (!isCompanionDecisionTurn(turn.state.session) || !decisionHookEnabled(services, "post_tool")) return;
  await runPostToolShadow({
    services,
    state: turn.state,
    store: turn.ports.store,
    conversation,
    contextWindow: turn.route.selected.contextWindow,
    signals: {
      toolSteps: turn.state.toolSteps,
      maxToolSteps: turn.state.stepBudget.softLimit,
      allRepeats: step.allRepeats,
      approvalDenied: step.approvalDenied,
      stepErrorCount,
    },
    ...(turn.input.abortSignal === undefined ? {} : { signal: turn.input.abortSignal }),
  });
}

/**
 * The `post_tool` hook: run after a tool step's progress is noted and before
 * the follow-up call. Skipped when the turn is cancelled.
 */
export async function runPostToolShadow(input: {
  readonly services: DecisionGateServices;
  readonly state: TurnState;
  readonly store: Parameters<typeof commitEvent>[0];
  readonly conversation: readonly WorkbenchMessage[];
  readonly contextWindow: number | undefined;
  readonly signals: ToolStepShadowSignals;
  readonly signal?: AbortSignal;
}): Promise<void> {
  await runShadowEvaluation({
    services: input.services,
    state: input.state,
    store: input.store,
    hookPoint: "post_tool",
    conversation: input.conversation,
    contextWindow: input.contextWindow,
    signals: input.signals,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
}
