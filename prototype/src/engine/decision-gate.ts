/**
 * The shadow decision hooks (decision-gate spec section 5): the bounded state
 * packet a decision model is asked about, the initial question vectors, and
 * the fail-open runner that evaluates them without ever changing a turn.
 *
 * Shadow mode is one-directional. The engine hands this module the turn's
 * state and a configured `DecisionGate`; the module builds a redacted state
 * packet, asks the gate, and writes one `decision_evaluated` event. Nothing
 * here reads a gate answer back into routing, tools, messages or the turn's
 * exit status: a gate that times out, errors or is cancelled leaves the turn
 * exactly as it was, with an error event as the only trace. An aborted turn
 * skips the hook without recording anything, because a cancelled turn owes
 * the log no evaluation.
 *
 * Redaction is structural, not filter-shaped. The packet is constructed only
 * from fields that are already argument-free and result-free: the active
 * model, transcript token figures, bounded message prefixes, the turn's own
 * `recentToolCalls` (command id, step, outcome) and its scrubbed
 * `lastStepFailure`. The in-memory tool history - which can hold unredacted
 * payloads - is never read, and no raw tool result or argument appears in a
 * packet or in an event's `content`.
 */
import { createHash } from "node:crypto";
import {
  type DecisionAnswer,
  type DecisionEvaluation,
  type DecisionHookPoint,
  type DecisionQuestion,
} from "../contract/mod.ts";
import type { WorkbenchMessage } from "../providers/mod.ts";
import { generateSpanId, generateULID, sanitizeBoundaryText } from "../kernel/mod.ts";
import { clipToUtf8Bytes } from "../kernel/mod.ts";
import { decisionEvaluatedEvent } from "../store/events/builders.ts";
import type { EventInsert } from "../store/generated/rows.ts";
import { classifyErrorKind } from "./errors.ts";
import { writeMaybe } from "./event-writes.ts";
import type { RoutedTurn } from "./routed-turn.ts";
import { commitEvent, type TurnState } from "./turn-state.ts";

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
/** How many recent conversation turns the packet summarizes. */
const RECENT_TURNS = 3;
/** The bounded prefix carried for each recent conversation message. */
const RECENT_MESSAGE_BYTES = 512;
/** Per-message share of the ceiling when the packet must shrink to fit. */
const SHRINK_DIVISOR = 4;

/**
 * `text` as a sanitized bounded prefix, or undefined when it holds no
 * non-whitespace content.
 */
function boundedPrefix(text: string, maxBytes: number): string | undefined {
  const sanitized = sanitizeBoundaryText(text, maxBytes).trim();
  return sanitized === "" ? undefined : sanitized;
}

/** The `recent_turns_summary` field: last conversation message prefixes. */
function recentTurnsSummary(
  conversation: readonly WorkbenchMessage[],
  maxBytes: number,
): Array<{ role: string; prefix?: string }> {
  return conversation.slice(-RECENT_TURNS).map((message) => {
    const prefix = boundedPrefix(message.content, maxBytes);
    return {
      role: message.role,
      ...(prefix === undefined ? {} : { prefix }),
    };
  });
}

/** The `estimated_transcript_tokens` field: the engine's 4-char estimate. */
function estimatedTranscriptTokens(
  state: TurnState,
  conversation: readonly WorkbenchMessage[],
): number {
  const characters = state.session.prompt.length +
    conversation.reduce((total, message) => total + message.content.length, 0);
  return Math.ceil(characters / 4);
}

/**
 * Build the bounded state packet for one hook point. Pure over its inputs:
 * it reads the turn state's already-redacted fields and nothing else. The
 * serialized packet is clipped to `maxStateBytes` on a UTF-8 character
 * boundary, and the digest is computed over the final bytes, so the digest
 * always matches what the gate receives.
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
  const perMessageBytes = Math.max(
    64,
    Math.floor(input.maxStateBytes / SHRINK_DIVISOR),
  );
  const fields: Record<string, unknown> = {
    hook_point: input.hookPoint,
    active_model_slug: state.selectedForEvents?.slug ?? null,
    active_model_tier: state.selectedForReceipt?.tier ?? null,
    mode: "shadow",
    estimated_transcript_tokens: estimatedTranscriptTokens(
      state,
      input.conversation,
    ),
    context_window: input.contextWindow ?? null,
    last_user_prompt: boundedPrefix(state.session.prompt, PROMPT_PREFIX_BYTES),
    recent_turns_summary: recentTurnsSummary(
      input.conversation,
      perMessageBytes,
    ),
    recent_tool_calls: state.recentToolCalls.map((call) => ({
      step: call.step,
      commandId: call.commandId,
      outcome: call.outcome,
    })),
    last_step_failure: state.lastStepFailure === undefined
      ? null
      : {
        commandId: state.lastStepFailure.commandId,
        reason: state.lastStepFailure.reason,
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
  const full = JSON.stringify(fields);
  const clipped = clipToUtf8Bytes(full, input.maxStateBytes) ?? full;
  return {
    state: clipped,
    state_sha256: createHash("sha256").update(clipped, "utf8").digest("hex"),
    state_bytes: new TextEncoder().encode(clipped).byteLength,
  };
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
  state_sha256: string;
  state_bytes: number;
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
  packet: DecisionStatePacket,
  versions: Readonly<Record<string, string>>,
  toolStep: number,
): ContentBase {
  return {
    mode: "shadow",
    hook_point: hookPoint,
    question_versions: { ...versions },
    state_sha256: packet.state_sha256,
    state_bytes: packet.state_bytes,
    active_model: state.selectedForEvents?.slug ?? null,
    tool_step: toolStep,
  };
}

/** The event row for one evaluation outcome. */
function decisionEventRow(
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
    model_id: evaluation?.model ?? null,
    provider: evaluation?.provider ?? null,
    api: evaluation === undefined ? null : "systemone",
    tokens_input: evaluation?.usage.inputTokens ?? null,
    tokens_output: evaluation?.usage.outputTokens ?? null,
    cost_total: evaluation?.usage.costUsd ?? null,
    duration_ms: evaluation?.durationMs ?? null,
    provider_error_class: errorClass ?? null,
    content: JSON.stringify(content),
  });
}

/**
 * Build the packet, evaluate it and record the outcome - success or failure -
 * as one best-effort `decision_evaluated` event. Never throws: a gate
 * rejection is the expected failure shape here, recorded as
 * `status: "error"` with the classified error class and nothing of the
 * provider's own text. The caller's turn is untouched whatever happens.
 */
export async function runShadowEvaluation(input: {
  readonly services: DecisionGateServices;
  readonly state: TurnState;
  readonly store: Parameters<typeof commitEvent>[0];
  readonly hookPoint: DecisionHookPoint;
  readonly conversation: readonly WorkbenchMessage[];
  readonly contextWindow: number | undefined;
  readonly signals?: ToolStepShadowSignals;
}): Promise<void> {
  const { services, state, store, hookPoint } = input;
  const questions = hookPoint === "pre_turn"
    ? buildPreTurnQuestions()
    : buildPostToolQuestions();
  const versions = hookPoint === "pre_turn"
    ? PRE_TURN_QUESTION_VERSIONS
    : POST_TOOL_QUESTION_VERSIONS;
  const packet = buildDecisionStatePacket({
    hookPoint,
    state,
    maxStateBytes: services.config.maxStateBytes,
    contextWindow: input.contextWindow,
    conversation: input.conversation,
    ...(input.signals === undefined ? {} : { signals: input.signals }),
  });
  const toolStep = state.toolSteps;
  let evaluation: DecisionEvaluation;
  try {
    evaluation = await services.gate.evaluate({
      hookPoint,
      state: packet.state,
      questions,
    });
  } catch (error: unknown) {
    // The class label is a fixed literal from the classifier's table, never
    // the error's own message: a provider failure text can quote what it
    // received, and this row must carry no packet content beyond the digest.
    const errorClass = classifyErrorKind(error);
    await writeMaybe(
      () => commitEvent(store, decisionEventRow(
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
  await writeMaybe(
    () => commitEvent(store, decisionEventRow(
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
  readonly aborted: boolean;
}): Promise<void> {
  if (input.aborted) return;
  await runShadowEvaluation({
    services: input.services,
    state: input.state,
    store: input.store,
    hookPoint: "pre_turn",
    conversation: input.conversation,
    contextWindow: input.contextWindow,
  });
}

/**
 * The `post_tool` hook, as the agent loop calls it: no-op unless the turn's
 * gate is configured with `post_tool` enabled, so an unconfigured turn pays
 * only this call. Skipped when the turn is cancelled.
 */
export async function decidePostToolShadow(
  turn: RoutedTurn,
  step: {
    readonly allRepeats: boolean;
    readonly approvalDenied: boolean;
    readonly stepResults: readonly { readonly isError: boolean }[];
  },
): Promise<void> {
  const services = turn.ports.decisionGate;
  if (!decisionHookEnabled(services, "post_tool")) return;
  await runPostToolShadow({
    services,
    state: turn.state,
    store: turn.ports.store,
    conversation: turn.input.conversationMessages ?? [],
    contextWindow: turn.route.selected.contextWindow,
    signals: {
      toolSteps: turn.state.toolSteps,
      maxToolSteps: turn.state.stepBudget.softLimit,
      allRepeats: step.allRepeats,
      approvalDenied: step.approvalDenied,
      stepErrorCount: step.stepResults.filter(
        (summary) => summary.isError,
      ).length,
    },
    aborted: turn.input.abortSignal?.aborted === true,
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
  readonly aborted: boolean;
}): Promise<void> {
  if (input.aborted) return;
  await runShadowEvaluation({
    services: input.services,
    state: input.state,
    store: input.store,
    hookPoint: "post_tool",
    conversation: input.conversation,
    contextWindow: input.contextWindow,
    signals: input.signals,
  });
}