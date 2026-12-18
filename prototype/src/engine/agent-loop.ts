/**
 * The `agentLoop` stage (specs/01-architecture.md §5.1): the turn's first
 * provider call, then model↔tools steps until the model stops requesting
 * tools, repeats itself, or reaches the step cap. Each call is an observed,
 * budget-gated call with length-stop recovery (`recovered-turn.ts`); each
 * tool call goes through `invokeCommandWithEvent`. Every call is fitted to
 * the model's context window before it is sent, and every tool result is
 * bounded against the window left for the turn (`fit-request.ts`).
 *
 * On the OpenAI-compatible path each gather step streams live (text deltas
 * and captured tool calls); elsewhere gather steps buffer and only the forced
 * conclusion streams. Tools are dropped to force a concluding answer when the
 * model thrashes (a whole step of calls it already made this turn) or a call
 * is not approved. At the cap the last call, also without tools, asks for a
 * handoff instead: what is done, what is next, and any uncommitted state. If
 * that call fails, the turn ends on a runtime notice of its last tool calls.
 * The transcript grows as the loop iterates: the model's own
 * assistant turns (with their tool-call intentions) and the matching tool
 * results are appended each step and replayed on the next call.
 */
import {
  modelStreamsToolCalls,
  ProviderContextExceededError,
  type WorkbenchMessage,
  type WorkbenchToolCall,
  type WorkbenchTurnParams,
} from "../providers/mod.ts";
import { sanitizeBoundaryText } from "../kernel/mod.ts";
import {
  type CommandDefinition,
  fixedOperatorReason,
  invokeCommandWithEvent,
  operatorFailureReason,
  resultStatusField,
  subjectField,
} from "../tools/mod.ts";
import { summarizeError } from "../contract/mod.ts";
import {
  BudgetCeilingDeclinedError,
  BudgetExceededError,
} from "../budget/mod.ts";
import { ContextWindowOverflowError } from "../context/mod.ts";
import {
  classifyErrorKind,
  StepLimitHandoffIncompleteError,
  ToolStepLimitConclusionError,
} from "./errors.ts";
import { decidePostToolShadow } from "./decision-gate.ts";
import { writeMaybe } from "./event-writes.ts";
import { writeStepBudgetEvent, stepBudgetRecord } from "./step-budget-events.ts";
import {
  forcedConclusionSystemPrompt,
  HANDOFF_NOTICE_CALLS,
  HANDOFF_OUTPUT_TOKENS,
  handoffRequest,
  hasHandoffLabels,
  stepLimitNotice,
} from "./step-limit-handoff.ts";
import { boundToolResult, estimateRequest, fitRequest } from "./fit-request.ts";
import type { LoopTurnResult } from "./observed-turn.ts";
import { recoveredTurn } from "./recovered-turn.ts";
import type { RoutedTurn } from "./routed-turn.ts";
import { emitRuntimeEvent } from "./runtime-events.ts";
import type { ToolResultSummary } from "./runtime-types.ts";
import {
  estimateRuntimeInputCount,
  toolStepToMessages,
  transcriptEstimateText,
} from "./transcript.ts";
export { toolStepToMessages } from "./transcript.ts";
import {
  commitEvent,
  type RecentToolCall,
  type TurnState,
} from "./turn-state.ts";

export interface AgentLoopOutcome {
  /** The last call's result; aborted when the turn was cancelled. */
  result: LoopTurnResult;
  /** Whether the last call's text reached the client as live deltas. */
  streamedText: boolean;
}

/** Live-delta plumbing: whether text has streamed since the last call. */
interface Streaming {
  streamedText: boolean;
  streamsToolCalls: boolean;
  liveDelta: ((delta: string) => void) | undefined;
  /** Narration of a buffered tool step has gone out as text frames. */
  shownProgress: boolean;
}

/** Run the stage over the seeded transcript, which it extends in place. */
export async function agentLoop(
  turn: RoutedTurn,
  messages: WorkbenchMessage[],
): Promise<AgentLoopOutcome> {
  const { state, input, route } = turn;
  const { session } = state;
  const streaming: Streaming = {
    streamedText: false,
    // The OpenAI-compatible wire path streams text AND captures tool calls
    // from the same SSE stream, so tool-offering calls can stream live there;
    // the Anthropic/Google readers cannot, so tool-offering calls stay
    // buffered for them.
    streamsToolCalls: modelStreamsToolCalls(route.selected),
    liveDelta: undefined,
    shownProgress: false,
  };
  if (input.frames?.onTextDelta !== undefined) {
    streaming.liveDelta = (delta) => {
      streaming.streamedText = true;
      input.frames?.onTextDelta?.(delta);
    };
  }
  await fitRequest(turn, {
    systemPrompt: state.systemPrompt,
    messages,
    tools: state.commandTools,
  }, "before_send");
  let result = await recoveredTurn(turn, {
    ...callParams(turn, state.systemPrompt, messages),
    jsonObject: session.isNextWork,
    tools: state.commandTools,
    // Stream when not producing JSON and either no tools are offered or the
    // provider can stream tool calls — this also keeps live token streaming
    // for ordinary companion replies (tools registered, none used).
    onTextDelta: session.isNextWork
      ? undefined
      : (state.commandTools.length === 0 || streaming.streamsToolCalls)
      ? streaming.liveDelta
      : undefined,
  }, {
    modelSlug: route.selected.slug,
    // The budget gate's estimate: the transcript as the cost preflight
    // measured it, so the per-call gate agrees with the preflight. The fit
    // above measures the request as sent, tool definitions included.
    estimatedInputCount: estimateRuntimeInputCount(
      transcriptEstimateText(state.systemPrompt, messages),
    ),
  }, "initial");
  captureTurnState(state, result);
  result = abortedIfCancelled(turn, result);
  const seenToolCalls = new Set<string>();
  const progressSeen = new Set<string>();
  while (
    !session.isNextWork &&
    !input.abortSignal?.aborted &&
    result.toolCalls &&
    result.toolCalls.length > 0 &&
    state.stepBudget.allowsAnotherStep(state.toolSteps)
  ) {
    showProgress(turn, result, streaming);
    const step = await runToolStep(turn, result, messages, seenToolCalls);
    if (step === "aborted") {
      result = { ...result, stopReason: "aborted", toolCalls: undefined };
      break;
    }
    const progressed = noteToolProgress(state, step, progressSeen, seenToolCalls);
    await decideStepBudget(turn, messages, step, progressed);
    result = await followUp(turn, result, messages, step, streaming);
    captureTurnState(state, result);
    result = abortedIfCancelled(turn, result);
  }
  result = abortedIfCancelled(turn, result);
  // A client that saw text frames takes the reply from them, not from the
  // result, so a buffered reply after shown narration goes out as frames too.
  // A step cancelled before its tools ran ends on a reply whose narration
  // (its text included) has already gone out.
  if (
    streaming.shownProgress && !streaming.streamedText &&
    result.progressText === undefined && result.text.length > 0
  ) {
    streaming.liveDelta?.(result.text);
  }
  return { result, streamedText: streaming.streamedText };
}

/**
 * The result with its tool calls dropped, and how many were, logged. The turn
 * ends here, so its stop reason is the ordinary `stop`, not the provider's
 * `tool_use` for calls that will never run.
 */
function withoutToolCalls(
  session: TurnState["session"],
  result: LoopTurnResult,
  when = "after a tool call was not approved",
): LoopTurnResult {
  const dropped = result.toolCalls?.length ?? 0;
  if (dropped === 0) return result;
  session.log(`Dropped ${dropped} tool call(s) requested ${when}.`);
  return { ...result, toolCalls: undefined, stopReason: "stop" };
}

/**
 * Hand the operator what a buffered tool-calling reply narrated before its
 * tool calls run (progress updates the provider returns apart from streamed
 * text). It goes out as text frames but is not the step's reply, so it does
 * not mark the next call's text as streamed; the loop sends the turn's reply
 * as frames at the end instead, when this has run.
 */
function showProgress(
  turn: RoutedTurn,
  result: LoopTurnResult,
  streaming: Streaming,
): void {
  const onTextDelta = turn.input.frames?.onTextDelta;
  if (result.progressText === undefined || onTextDelta === undefined) return;
  onTextDelta(`${result.progressText}\n\n`);
  streaming.shownProgress = true;
}

/** The call parameters every loop call shares. */
function callParams(
  turn: RoutedTurn,
  systemPrompt: string,
  messages: WorkbenchMessage[],
): WorkbenchTurnParams {
  const { state, input, route } = turn;
  return {
    systemPrompt,
    prompt: state.modelPrompt,
    messages,
    routing: input.routingOptions,
    defaultModelId: input.defaultCompanionModel,
    models: route.models,
    abortSignal: input.abortSignal,
    ...(input.openRouterConfig === undefined
      ? {}
      : { openRouterConfig: input.openRouterConfig }),
    ...turn.ports.providerIo,
  };
}

/** Keep the last call's text, stop reason and timings for the receipt. */
function captureTurnState(state: TurnState, result: LoopTurnResult): void {
  state.finalText = result.text;
  state.finalStopReason = result.stopReason;
  state.callTimings = result.timings;
}

/** A cancelled turn ends aborted, unless the provider already failed it. */
function abortedIfCancelled(
  turn: RoutedTurn,
  result: LoopTurnResult,
): LoopTurnResult {
  if (turn.input.abortSignal?.aborted && result.stopReason !== "error") {
    return { ...result, stopReason: "aborted", toolCalls: undefined };
  }
  return result;
}

/**
 * Whether a tool result reports a failure to the model. `isError` covers a
 * refused or thrown call; the read-only file tools report a missing or
 * out-of-root path as model-facing `error:` text instead. A step whose every
 * call failed learned nothing the next step can build on, whatever the
 * runaway guard counts, so the step budget does not call it progress.
 */
function failedToolResult(summary: ToolResultSummary): boolean {
  return summary.isError || /^error\b/.test(summary.result);
}

/** Tools whose success changes the workspace, so a repeated call is new work. */
const WRITE_TOOLS = new Set(["write_file", "edit_file"]);
/** Tools whose success starts a child turn, making prior waits/reads stale. */
const DISPATCH_TURN_TOOLS = new Set(["dispatch/start", "dispatch/send"]);

/**
 * Mark the step on the tracker when it made tool progress, so the runaway
 * limit measures spend since then. A step makes progress when one of its
 * calls is new this turn (by tool name and arguments) and the tool did not
 * report it as an error. A write or edit that succeeded always counts, and
 * clears the calls seen so far: re-running the tests after an edit is new
 * work. Starting or messaging a child session also clears this turn's seen
 * calls so waiting on or reading that child again is not treated as a repeat,
 * and a `dispatch/wait` that timed out with children still running may be
 * called again for the next wait window.
 */
function noteToolProgress(
  state: TurnState,
  step: ToolStep,
  progressSeen: Set<string>,
  seenToolCalls: Set<string>,
): boolean {
  let progress = false;
  for (const [index, call] of step.requestedToolCalls.entries()) {
    const summary = step.stepResults[index];
    if (summary === undefined || summary.isError) continue;
    if (DISPATCH_TURN_TOOLS.has(call.name)) {
      progressSeen.clear();
      seenToolCalls.clear();
      progress = true;
      continue;
    }
    if (WRITE_TOOLS.has(call.name)) {
      progressSeen.clear();
      progress = true;
      continue;
    }
    const signature = `${call.name}:${JSON.stringify(call.arguments)}`;
    if (
      call.name === "dispatch/wait" &&
      summary.result.includes('"timedOut":true')
    ) {
      seenToolCalls.delete(signature);
      progress = true;
      continue;
    }
    if (!progressSeen.has(signature)) {
      progressSeen.add(signature);
      progress = true;
    }
  }
  if (progress) state.session.budget.noteToolProgress();
  return progress;
}

/**
 * Ask the step budget what the step just completed means, record the answer
 * durably and as a runtime event, and narrate an extension or a stop. The
 * budget's own state is the only thing that decides whether the loop continues:
 * this function writes the evidence, it does not choose.
 */
async function decideStepBudget(
  turn: RoutedTurn,
  messages: readonly WorkbenchMessage[],
  step: ToolStep,
  progressed: boolean,
): Promise<void> {
  const { state, input } = turn;
  const { session, stepBudget: budget } = state;
  const stepErrorCount = step.stepResults.filter(failedToolResult).length;
  await decidePostToolShadow(turn, messages, step, stepErrorCount);
  const productive = progressed && stepErrorCount < step.stepResults.length;
  const decision = budget.decide({
    step: state.toolSteps,
    productive,
    turnSpentUsd: session.budget.totalCost,
    stallSpentUsd: session.budget.stallSpentUsd,
    turnLimitUsd: session.budget.config.turnLimitUsd,
    runawayStallUsd: session.budget.config.runawayStallUsd,
  });
  // A step inside the soft budget decides nothing, so it records nothing: the
  // log carries the decisions that changed the turn's bound (an extension) or
  // ended tool use, not one row per step of every turn.
  if (decision.kind === "continue") return;
  await writeStepBudgetEvent(
    state,
    stepBudgetRecord(decision, {
      softLimit: budget.softLimit,
      ceiling: budget.ceiling,
      effectiveLimit: budget.effectiveLimit,
      step: state.toolSteps,
      productive,
      stalledSteps: budget.stalledSteps,
    }),
    turn.ports.store,
  );
  if (decision.kind === "extended") {
    session.log(
      `Step budget extended ${decision.from} → ${decision.to} ` +
        `(soft ${budget.softLimit}, ceiling ${budget.ceiling}): the step made progress.`,
    );
    await emitRuntimeEvent(input.frames?.onRuntimeEvent, {
      type: "stepBudgetExtended",
      sessionId: session.sessionId,
      from: decision.from,
      to: decision.to,
      softLimit: budget.softLimit,
      ceiling: budget.ceiling,
      step: state.toolSteps,
    });
    return;
  }
  if (decision.kind === "stop") {
    session.log(
      `Tool-step budget stopped at ${state.toolSteps} ` +
        `(${decision.reason}; soft ${budget.softLimit}, ceiling ${budget.ceiling}).`,
    );
    await emitRuntimeEvent(input.frames?.onRuntimeEvent, {
      type: "stepBudgetStopped",
      sessionId: session.sessionId,
      reason: decision.reason,
      effectiveLimit: decision.effectiveLimit,
      softLimit: budget.softLimit,
      ceiling: budget.ceiling,
      step: state.toolSteps,
    });
  }
}

interface ToolStep {
  requestedToolCalls: WorkbenchToolCall[];
  stepResults: ToolResultSummary[];
  /** Every call in the step repeats one already made this turn. */
  allRepeats: boolean;
  /** At least one call in the step was not approved. */
  approvalDenied: boolean;
}

/**
 * Run one step's tool calls, in order; "aborted" when the turn is cancelled.
 * Each result is bounded against the window left for the turn as it is
 * produced: the request so far (the transcript, the assistant turn that
 * requested the tools, the results already in) is what the step has used.
 */
async function runToolStep(
  turn: RoutedTurn,
  result: LoopTurnResult,
  messages: WorkbenchMessage[],
  seenToolCalls: Set<string>,
): Promise<ToolStep | "aborted"> {
  const { state, input } = turn;
  const requestedToolCalls = result.toolCalls ?? [];
  state.toolSteps++;
  state.lastStepFailure = undefined;
  state.session.log(
    `Step ${state.toolSteps}: running ${requestedToolCalls.length} tool call(s)...`,
  );
  await emitRuntimeEvent(input.frames?.onRuntimeEvent, {
    type: "toolStepStarted",
    sessionId: state.session.sessionId,
    step: state.toolSteps,
    toolCallCount: requestedToolCalls.length,
  });
  const stepSignatures = requestedToolCalls.map(
    (toolCall) => `${toolCall.name}:${JSON.stringify(toolCall.arguments)}`,
  );
  const allRepeats = stepSignatures.every((sig) => seenToolCalls.has(sig));
  for (const sig of stepSignatures) seenToolCalls.add(sig);
  const stepResults: ToolResultSummary[] = [];
  const cancelled = () =>
    input.abortSignal?.aborted === true && result.stopReason !== "error";
  // Sized against the request the follow-up will actually send: a step
  // that ends tool use is followed by the forced conclusion, which carries
  // the longer instruction and no tool definitions. A refusal is only known
  // once its call has run, so the shape is read afresh each time.
  let approvalDenied = false;
  const requestSoFar = () => {
    const next = nextRequestShape(state, allRepeats, approvalDenied);
    const sent = [
      ...messages,
      ...toolStepToMessages(
        result.text,
        requestedToolCalls,
        stepResults,
        result.replay,
      ),
    ];
    const sized = next.forceConclude ? withoutReplay(sent) : sent;
    return estimateRequest(turn, {
      systemPrompt: next.systemPrompt,
      messages: next.atCap
        ? [
          ...sized,
          handoffRequest(state.stepBudget.stopFacts(state.toolSteps)),
        ]
        : sized,
      tools: next.tools,
    });
  };
  for (const [index, toolCall] of requestedToolCalls.entries()) {
    if (cancelled()) return "aborted";
    const summary = await invokeTool(turn, result, toolCall);
    if (summary === "aborted") return "aborted";
    if (summary.approvalDenied === true) approvalDenied = true;
    stepResults.push(
      await boundToolResult(
        turn,
        summary,
        requestSoFar(),
        requestedToolCalls.length - index,
      ),
    );
    if (cancelled()) return "aborted";
  }
  return { requestedToolCalls, stepResults, allRepeats, approvalDenied };
}

/**
 * Invoke one tool call through the command registry, framed by its
 * `toolCallStarted` / `toolCallCompleted` frames. "aborted" when the call
 * ended because the turn was cancelled (an approval interrupted by cancel).
 */
async function invokeTool(
  turn: RoutedTurn,
  result: LoopTurnResult,
  toolCall: WorkbenchToolCall,
): Promise<ToolResultSummary | "aborted"> {
  const { state, input, ports } = turn;
  const { session } = state;
  const toolStartedAt = ports.clock.now();
  const command = state.commandRegistry.lookup(toolCall.name);
  const subject = subjectField(command, toolCall.arguments);
  const completed = {
    type: "toolCallCompleted" as const,
    sessionId: session.sessionId,
    commandId: toolCall.name,
    callId: toolCall.id,
    ...subject,
  };
  const startedEvent = emitRuntimeEvent(input.frames?.onRuntimeEvent, {
    ...completed,
    type: "toolCallStarted",
  });
  try {
    // Starting event emission and invoking the command happen in the same
    // event-loop turn, so an external signal delivered on a later turn cannot
    // land between them. The emitter invocation itself is the boundary; a
    // synchronously mutating observer does not undo it.
    const commandOutcome = startCommand(turn, result, toolCall).then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error }),
    );
    // emitRuntimeEvent contains observer rejection, so this await cannot
    // bypass the already-started command's settlement.
    await startedEvent;
    const outcome = await commandOutcome;
    if (!outcome.ok) throw outcome.error;
    const commandResult = outcome.value;
    if (commandResult.authzBasis === "policy:allow:bash-allowlist") {
      state.autoApprovals.allowlist++;
    } else if (commandResult.authzBasis === "policy:allow:session-grant") {
      state.autoApprovals.sessionGrant++;
    }
    const approvalDenied = "verdict" in commandResult &&
      commandResult.verdict === "approval_denied";
    const durationMs = ports.clock.now() - toolStartedAt;
    const failureReason = commandResult.isError && !approvalDenied
      ? ("operatorReason" in commandResult
        ? commandResult.operatorReason
        : undefined) ??
        operatorFailureReason(commandResult.reason, toolCall.arguments, {
          declared: Object.keys(command?.inputSchema.properties ?? {}),
        })
      : undefined;
    // The frame is live; the log and the notice (which the stored receipt
    // carries) take the recorded reason: the one durable, redacted form
    // `invokeCommand` puts on every error result.
    // One line, capped, of that same durable text.
    const recordedReason = commandResult.isError &&
        commandResult.recordedReason !== undefined
      ? fixedOperatorReason(commandResult.recordedReason)
      : undefined;
    noteRecentToolCall(state, {
      step: state.toolSteps,
      commandId: toolCall.name,
      outcome: !commandResult.isError
        ? "ok"
        : commandResult.decision !== "allow"
        ? "refused"
        : "failed",
    });
    if (commandResult.isError) {
      state.lastStepFailure ??= {
        commandId: toolCall.name,
        reason: recordedReason ?? "not approved",
        refused: commandResult.decision !== "allow",
      };
    }
    if (recordedReason !== undefined) {
      logToolFailure(toolCall.name, durationMs, recordedReason);
    }
    await emitRuntimeEvent(input.frames?.onRuntimeEvent, {
      ...completed,
      isError: commandResult.isError,
      durationMs,
      ...(failureReason === undefined ? {} : { failureReason }),
      ...resultStatusField(command, toolCall.arguments, commandResult),
      ...(approvalDenied ? { verdict: "approval_denied" as const } : {}),
    });
    return {
      commandId: toolCall.name,
      callId: toolCall.id,
      isError: commandResult.isError,
      result: commandResultText(command, commandResult),
      ...(approvalDenied ? { approvalDenied: true } : {}),
    };
  } catch (err) {
    if (input.abortSignal?.aborted && err === input.abortSignal.reason) {
      return "aborted";
    }
    // errorMessage crosses the wire like turnFailed does — sanitized the same
    // way. Tool RESULTS (the model-facing text on a completed call) are a
    // separate, untouched product surface; this is only the runtime-event
    // error field for a call that threw outright (invokeCommandWithEvent's
    // own executors don't throw — see tools/invoke.ts — so anything reaching
    // here is already unexpected).
    await emitRuntimeEvent(input.frames?.onRuntimeEvent, {
      ...completed,
      isError: true,
      durationMs: ports.clock.now() - toolStartedAt,
      // Fixed literal from the class table — `.name` is a writable property
      // a foreign error can shadow with a payload.
      errorName: classifyErrorKind(err),
      errorMessage: summarizeError(err),
    });
    throw err;
  }
}

/**
 * Keep the model's copy of the evidence its durable events will hold only the
 * redaction sentinel for, as this step adds it to the model's transcript, so
 * the session's later turns can replay it: the result of a `redactResult`
 * command (BIT-812), and the arguments of a call the command declares
 * `redactArguments` for (BIT-818). Both are decided by the command's own
 * declaration, never by its id. Memory only: see `tool-history.ts`.
 */
function recordRedactedEvidence(
  turn: RoutedTurn,
  toolCalls: readonly WorkbenchToolCall[],
  stepResults: readonly ToolResultSummary[],
): void {
  const { state, ports } = turn;
  if (ports.toolHistory === undefined) return;
  const history = ports.toolHistory.toolHistory(
    state.session.sessionId,
    state.session.authContext,
  );
  for (const summary of stepResults) {
    const command = state.commandRegistry.lookup(summary.commandId);
    if (command?.redactArguments === true) {
      // A refused or failed call is replayed too: its persisted arguments are
      // redacted the same way, and the model reads the call it made.
      const call = toolCalls.find((each) => each.id === summary.callId);
      if (call !== undefined) {
        history.recordArguments(
          state.session.traceId,
          summary.callId,
          call.arguments,
        );
      }
    }
    if (summary.isError) continue;
    if (command?.redactResult !== true) continue;
    history.record(state.session.traceId, summary.callId, summary.result);
  }
}

/**
 * One runtime-log line per failed tool call: the command, how long it took
 * and the operator reason, which is already echo-checked, scrubbed and capped. No
 * arguments and no result.
 */
function logToolFailure(
  commandId: string,
  durationMs: number,
  reason: string,
): void {
  console.error(
    `[tool-failed] ${sanitizeBoundaryText(commandId, 128)} (${
      Math.max(0, Math.round(durationMs))
    } ms): ${reason}`,
  );
}

/** Start the command; its approval comes through the `Approver` port. */
function startCommand(
  turn: RoutedTurn,
  result: LoopTurnResult,
  toolCall: WorkbenchToolCall,
): ReturnType<typeof invokeCommandWithEvent> {
  const { state, input, ports } = turn;
  const { session } = state;
  const loopback = session.authContext.transport === "loopback";
  return invokeCommandWithEvent(
    state.commandRegistry,
    {
      commandId: toolCall.name,
      callId: toolCall.id,
      caller: { principalId: "workbench", principalType: "agent" },
      arguments: toolCall.arguments,
    },
    {
      sessionId: session.sessionId,
      traceId: session.traceId,
      parentSpanId: result.providerSpanId ?? session.turnRootSpanId,
      // Agent-loop tool calls (call + result) are audit-relevant, but
      // BEST_EFFORT rather than integrity-required, unlike session_start and
      // model_response: a tool result's size is bounded only by the
      // model-facing tool cap (tools/builtin/file-access.ts), not by anything this
      // loop controls, so the event copy can fail for reasons unrelated to
      // whether the tool call itself succeeded. A per-tool-call event-write
      // failure must not fail an otherwise-successful tool step or turn — the
      // model already has the real result on the transcript either way.
      writeEvent: (event) =>
        writeMaybe(
          () => commitEvent(ports.store, event),
          true,
          state.audit.noteSkippedEventWrite,
        ),
    },
    input.approver?.confirmToolApproval,
    {
      // Operator permission profile: on a loopback turn with permissionLevel
      // "operator", contained mutating tools auto-approve instead of
      // prompting, and so do read-only bash calls.
      permissionLevel: input.permissionLevel ?? "strict",
      loopback,
      // "Allow for the rest of the session" grants, offered on loopback only.
      ...(loopback && ports.sessionGrants !== undefined
        ? { sessionGrants: ports.sessionGrants.sessionGrants(session.sessionId) }
        : {}),
    },
  );
}

/**
 * Append the step to the transcript and make the next call: a normal
 * follow-up; at the step cap, the handoff; or, when the model repeated
 * itself or a call in the step was not approved, a forced conclusion with
 * tools dropped.
 */
async function followUp(
  turn: RoutedTurn,
  result: LoopTurnResult,
  messages: WorkbenchMessage[],
  step: ToolStep,
  streaming: Streaming,
): Promise<LoopTurnResult> {
  const { state, input } = turn;
  const { session } = state;
  const { atCap, forceConclude, systemPrompt, tools } = nextRequestShape(
    state,
    step.allRepeats,
    step.approvalDenied,
  );
  if (forceConclude) {
    session.log(
      atCap
        ? `Reached the ${state.stepBudget.effectiveLimit}-step tool limit; asking for a handoff.`
        : step.approvalDenied
        ? "A tool call was not approved; forcing a concluding answer."
        : "Model repeated prior tool calls; forcing a concluding answer.",
    );
    if (atCap) {
      await emitRuntimeEvent(input.frames?.onRuntimeEvent, {
        type: "toolStepLimitReached",
        sessionId: session.sessionId,
        maxSteps: state.stepBudget.effectiveLimit,
        softLimit: state.stepBudget.softLimit,
        ...(state.stepBudget.stopReason === undefined
          ? {}
          : { reason: state.stepBudget.stopReason }),
      });
    }
  }
  recordRedactedEvidence(turn, step.requestedToolCalls, step.stepResults);
  messages.push(
    ...toolStepToMessages(
      result.text,
      step.requestedToolCalls,
      step.stepResults,
      result.replay,
    ),
  );
  if (forceConclude) messages.splice(0, messages.length, ...withoutReplay(messages));
  if (atCap) {
    state.toolStepLimitReached = true;
    return await stepLimitHandoff(turn, result, messages, systemPrompt, streaming);
  }
  await fitRequest(turn, { systemPrompt, messages, tools }, "before_send");
  const estimatedInputCount = estimateRuntimeInputCount(
    transcriptEstimateText(systemPrompt, messages),
  );
  streaming.streamedText = false;
  const followUpResult = await recoveredTurn(
    turn,
    {
      ...callParams(turn, systemPrompt, messages),
      tools,
      historyTools: forceConclude ? state.commandTools : undefined,
      // Stream the gather step when the provider streams tool calls, and
      // always stream the forced no-tools conclusion.
      onTextDelta: streaming.streamsToolCalls || forceConclude
        ? streaming.liveDelta
        : undefined,
    },
    { modelSlug: turn.route.selected.slug, estimatedInputCount },
    forceConclude ? "forced_conclusion" : "tool_followup",
  );
  // A forced conclusion is the last word of the turn, even when the model
  // still requests tools. Drop those calls before the loop can run them.
  return forceConclude
    ? withoutToolCalls(
      session,
      followUpResult,
      step.approvalDenied
        ? "after a tool call was not approved"
        : "in a forced conclusion",
    )
    : followUpResult;
}

/**
 * The turn's last call at the step cap: no tools offered, a handoff asked
 * for. The call passes the same per-call budget gates as every other call of
 * the turn, on the same model. A call those gates stop, or one that fails,
 * leaves the runtime's notice of the turn's last tool calls as the turn's
 * text, and the failure for the turn's `error` event. A cancelled turn
 * propagates as before.
 */
async function stepLimitHandoff(
  turn: RoutedTurn,
  lastStep: LoopTurnResult,
  messages: WorkbenchMessage[],
  systemPrompt: string,
  streaming: Streaming,
): Promise<LoopTurnResult> {
  const { state, input } = turn;
  const { session } = state;
  let handoff: LoopTurnResult | undefined;
  let failure: unknown;
  // The request itself is the last thing the model reads, after the last
  // tool result; the system prompt carries it too, for the adapter that sends
  // no transcript.
  messages.push(
    handoffRequest(state.stepBudget.stopFacts(state.toolSteps)),
  );
  try {
    await fitRequest(turn, { systemPrompt, messages, tools: undefined }, "before_send");
    const estimatedInputCount = estimateRuntimeInputCount(
      transcriptEstimateText(systemPrompt, messages),
    );
    streaming.streamedText = false;
    handoff = await recoveredTurn(
      turn,
      {
        ...callParams(turn, systemPrompt, messages),
        tools: undefined,
        historyTools: state.commandTools,
        maxOutputTokens: HANDOFF_OUTPUT_TOKENS,
        onTextDelta: streaming.liveDelta,
      },
      { modelSlug: turn.route.selected.slug, estimatedInputCount },
      "step_limit_handoff",
      // A context-size rejection keeps its class so the loop can refit and
      // retry; any other provider failure is the handoff's.
      (err) =>
        err instanceof ProviderContextExceededError
          ? err
          : new ToolStepLimitConclusionError(),
    );
    if (handoff.stopReason === "error") {
      failure = new ToolStepLimitConclusionError();
    } else if (
      handoff.stopReason !== "aborted" && !hasHandoffLabels(handoff.text)
    ) {
      // A reply that carries on with the task instead is not a handoff.
      failure = new StepLimitHandoffIncompleteError();
    }
  } catch (err) {
    if (input.abortSignal?.aborted || !isHandoffFailure(err)) throw err;
    failure = err;
  }
  if (failure === undefined && handoff !== undefined) {
    if (handoff.stopReason === "aborted") return handoff;
    state.stepLimitHandoff = { source: "model" };
    await emitHandoff(turn, "model");
    // Nothing runs after the handoff; a tool call it carries is dropped.
    return withoutToolCalls(session, handoff, "in the step-limit handoff");
  }
  state.stepLimitHandoff = { source: "notice", failure };
  state.turnEndNotice =
    `tool-step limit reached and the handoff call failed (${
      classifyErrorKind(failure)
    }); the turn's text lists its last tool calls`;
  session.log(
    `The step-limit handoff failed (${classifyErrorKind(failure)}); writing a notice of the last tool calls.`,
  );
  await emitHandoff(turn, "notice");
  // Text streamed before the failure is not the turn's reply; the notice is,
  // so the client takes it from the result.
  streaming.streamedText = false;
  return {
    ...(handoff ?? lastStep),
    text: stepLimitNotice(
      state.stepBudget.stopFacts(state.toolSteps),
      failure,
      state.recentToolCalls,
    ),
    stopReason: "stop",
    toolCalls: undefined,
  };
}

/**
 * The failures the handoff call ends on with a notice: the provider's, a
 * request that cannot fit the window, and a per-call budget gate that stops
 * the call (a declined spend check, or one with no approver to ask). Anything else fails the turn as before.
 */
function isHandoffFailure(err: unknown): boolean {
  return err instanceof ToolStepLimitConclusionError ||
    err instanceof ProviderContextExceededError ||
    err instanceof ContextWindowOverflowError ||
    err instanceof BudgetCeilingDeclinedError ||
    err instanceof BudgetExceededError;
}

async function emitHandoff(
  turn: RoutedTurn,
  source: "model" | "notice",
): Promise<void> {
  const { session } = turn.state;
  await emitRuntimeEvent(turn.input.frames?.onRuntimeEvent, {
    type: "toolStepLimitHandoff",
    sessionId: session.sessionId,
    maxSteps: turn.state.stepBudget.effectiveLimit,
    source,
  });
}

/** Keep the turn's latest tool calls for the fallback notice. */
function noteRecentToolCall(state: TurnState, call: RecentToolCall): void {
  state.recentToolCalls.push(call);
  if (state.recentToolCalls.length > HANDOFF_NOTICE_CALLS) {
    state.recentToolCalls.splice(
      0,
      state.recentToolCalls.length - HANDOFF_NOTICE_CALLS,
    );
  }
}

/**
 * The transcript with every kept reply dropped. A forced conclusion changes
 * the system prompt and offers no tools, so no reply produced under the old
 * prefix may be replayed and the adapter would send none; sizing the
 * conclusion by those blocks (thinking signatures can be large) would trim or
 * refuse a request that fits. The conclusion ends the turn, so nothing later
 * needs them.
 */
function withoutReplay(messages: WorkbenchMessage[]): WorkbenchMessage[] {
  return messages.map((m) =>
    m.role === "assistant" && m.replay !== undefined
      ? { role: "assistant", content: m.content, toolCalls: m.toolCalls }
      : m
  );
}

/**
 * The request that follows a tool step: a forced conclusion (the longer
 * instruction, no tool definitions) at the step cap, when the whole step
 * repeated earlier calls, or when a call in the step was not approved
 * (the operator is handed control back), else the ordinary gather call. One decision, read
 * both where the step's results are bounded and where the follow-up is sent,
 * so the results are sized against the request that actually goes out.
 */
function nextRequestShape(
  state: TurnState,
  allRepeats: boolean,
  approvalDenied: boolean,
): {
  atCap: boolean;
  forceConclude: boolean;
  systemPrompt: string;
  tools: TurnState["commandTools"] | undefined;
} {
  // The budget decides the cap: it is the effective limit (soft, extended) or
  // a stop the budget already reached, never the configured soft limit alone.
  // A stop the budget made names itself, so the handoff instruction does not
  // tell the model a limit was reached when a stall ended the turn.
  const atCap = state.stepBudget.atLimit(state.toolSteps);
  const forceConclude = atCap || allRepeats || approvalDenied;
  return {
    atCap,
    forceConclude,
    systemPrompt: forceConclude
      ? forcedConclusionSystemPrompt(
        state.systemPrompt,
        atCap
          ? state.stepBudget.stopReason ?? "limit"
          : approvalDenied
          ? "approval_denied"
          : "repeated_tool_calls",
        // The step the turn stopped at, not the limit it ran under: a stall
        // ends the turn short of its limit, and the model must not be told
        // it reached a step it never took.
        state.stepBudget.stopFacts(state.toolSteps),
      )
      : state.systemPrompt,
    tools: forceConclude ? undefined : state.commandTools,
  };
}

function commandResultText(
  command: CommandDefinition | undefined,
  result: { isError: boolean; reason?: string; result?: unknown },
): string {
  if (result.isError) return result.reason ?? "command failed";
  if (command?.modelResult !== undefined) {
    return command.modelResult(result.result);
  }
  return typeof result.result === "string"
    ? result.result
    : JSON.stringify(result.result);
}
