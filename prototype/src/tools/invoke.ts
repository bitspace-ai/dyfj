/**
 * Invoke a command: look it up, take the policy verdict, ask the approver when
 * the verdict is `ask`, run the executor, and (with `invokeCommandWithEvent`)
 * write exactly one `tool_call` event for the call, through the shared
 * redactor.
 */

import {
  generateSpanId,
  generateULID,
  pathFreeReason,
  utf8SafePrefix,
} from "../kernel/mod.ts";
import { type EventInsert, toolCallEvent } from "../store/mod.ts";
import {
  type CommandCall,
  type CommandDefinition,
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandInvocationResult,
  type ConfirmToolApproval,
  type ContainmentVerdict,
  type ToolApprovalVerdict,
} from "./definition.ts";
import { type CommandPolicyContext, evaluateCommandPolicy } from "./policy.ts";
import { planToolCallDecision, type ToolCallPlan } from "./decide-tool-call.ts";
import { toolCallDecisionRecord } from "./tool-call-decision-record.ts";
import {
  policyDecisionEvent,
} from "../store/mod.ts";
import {
  policyDecisionEventFields,
} from "./policy-decision.ts";
import {
  fixedOperatorReason,
  operatorFailureReason,
} from "./failure-reason.ts";
import { durableFailureReason, redactToolCall } from "./redaction.ts";
import type { CommandRegistry } from "./registry.ts";

export { sessionGrantKey } from "./decide-tool-call.ts";

export interface CommandEventContext {
  sessionId: string;
  traceId: string;
  eventId?: string;
  spanId?: string;
  parentSpanId?: string;
  durationMs?: number;
  /**
   * Where the decision was made, for the record: `"acp"` with the turn's
   * runner profile for a bridged tool call, absent for a native turn (which
   * records `"native"` and no profile).
   */
  decisionRoute?: {
    readonly route: "native" | "acp";
    readonly runnerProfile?: string;
  };
  /**
   * The operator principal the decision record files under when a person
   * answered. Absent, the record files an answered decision under the call's
   * own caller id, the way the `tool_call` event does.
   */
  operatorPrincipalId?: string;
  /** Persists the tool_call event (the caller commits it to the journal). */
  writeEvent: (event: EventInsert) => Promise<void> | void;
}

/**
 * What the model reads in place of a tool result when the call was not
 * approved. It leads with a class the model can recognise (`approval_denied`)
 * and says plainly that the command did not run, so the text cannot be taken
 * for the command's output, and it tells the model not to retry. `reason` is
 * what the approval path gave (an operator's answer, or that no terminal was
 * available); it names no path of its own. "Not approved" and not "the
 * operator declined", because with no terminal nobody declined anything.
 */
export function approvalDeniedReason(
  commandId: string,
  reason: string,
): string {
  return `approval_denied: this ${commandId} call was not approved, so it ` +
    "did not run; this is not its output. Do not retry it or a variant of " +
    `it. Ask the operator or take a different approach. Reason given: ${reason}.`;
}

const denyToolApproval: ConfirmToolApproval = () =>
  Promise.resolve({
    decision: "deny",
    reason: "tool approval is unavailable on this transport",
    // No approver answered: the transport's fail-closed default did.
    source: "policy",
  });

/**
 * Invoke a command. Every error result carries `recordedReason`, the one
 * durable form of its reason (`durableFailureReason`), so the event, the
 * runtime log and the stored receipt all record the same redacted text;
 * `reason` is for the model only.
 */
export async function invokeCommand<TResult = unknown>(
  registry: CommandRegistry,
  call: CommandCall,
  confirmApproval: ConfirmToolApproval = denyToolApproval,
  policyContext: CommandPolicyContext = {},
  executionContext: Omit<CommandExecutionContext, "authzBasis"> = {},
): Promise<CommandInvocationResult<TResult>> {
  return (await invokeRecordingAsk<TResult>(
    registry,
    call,
    confirmApproval,
    policyContext,
    executionContext,
  )).result;
}

/** One invocation's result, and why the policy asked when it did. */
interface RecordedInvocation<TResult> {
  result: CommandInvocationResult<TResult>;
  /**
   * The policy's ask basis and reason, scrubbed and capped
   * (`fixedOperatorReason`), whatever the approval's outcome. Only the
   * `tool_call` event records it (BIT-796).
   */
  askReason?: string;
  /**
   * The invocation's finished decision evidence: the plan that decided the
   * call, and the approver's answer when the plan said `ask`. The decision
   * record is built from this after the invocation returns, so the plan and
   * the answer are read from one place whatever the approval path did with
   * them. An empty stage marks a call decided before the planner ran (an
   * unknown command or a precheck refusal): neither has a plan, and the
   * record falls back to the invocation's own fixed form for those.
   */
  stage?: {
    readonly plan?: ToolCallPlan;
    readonly verdict?: ToolApprovalVerdict;
  };
}

async function invokeRecordingAsk<TResult>(
  registry: CommandRegistry,
  call: CommandCall,
  confirmApproval: ConfirmToolApproval,
  policyContext: CommandPolicyContext,
  executionContext: Omit<CommandExecutionContext, "authzBasis">,
): Promise<RecordedInvocation<TResult>> {
  const recorded = await runCommand<TResult>(
    registry,
    call,
    confirmApproval,
    policyContext,
    executionContext,
  );
  const result = recorded.result;
  if (!result.isError || ("recordedReason" in result && result.recordedReason !== undefined)) {
    return recorded;
  }
  return {
    ...recorded,
    result: {
      ...result,
      recordedReason: durableFailureReason(
        registry.lookup(call.commandId),
        call.arguments,
        result.reason,
      ),
    },
  };
}

async function runCommand<TResult>(
  registry: CommandRegistry,
  call: CommandCall,
  confirmApproval: ConfirmToolApproval,
  policyContext: CommandPolicyContext,
  executionContext: Omit<CommandExecutionContext, "authzBasis">,
): Promise<RecordedInvocation<TResult>> {
  const command = registry.lookup(call.commandId) as
    | CommandDefinition<TResult>
    | undefined;
  if (!command) {
    return {
      // A defined, empty stage: the call was decided before the planner ran,
      // so the record builder's fallback forms its evidence, not `undefined`.
      stage: {},
      result: {
        decision: "deny",
        authzBasis: "policy:deny:unknown-command",
        isError: true,
        reason: `unknown command: ${call.commandId}`,
      },
    };
  }

  // A contained command is attested before every call; the verdict decides
  // whether the envelope covers it (`tools/policy.ts`).
  const containment = command.containment === undefined
    ? undefined
    : await command.containment.attest();
  const policy = evaluateCommandPolicy(
    command,
    call,
    containment === undefined ? policyContext : { ...policyContext, containment },
  );
  if (policy.decision === "deny") {
    // A denial carries a plan too, for a call the policy decided and that
    // reached this point; planning it reads nothing past the verdict. A failed
    // pre-check and an unknown command return before the planner, so neither has
    // one. An invalid-arguments denial is the one exception: its plan is the
    // fixed form instead, because the validator read the call's argument
    // values to reject them and the record must not read them a second time -
    // a declared argument holding an accessor would otherwise run that
    // accessor during recording.
    const plan = policy.authzBasis === "policy:deny:invalid-arguments"
      ? undefined
      : planToolCallDecision(
        command,
        call,
        policy,
        containment,
        policyContext,
      );
    return {
      ...(plan === undefined ? {} : { stage: { plan } }),
      result: {
        decision: "deny",
        authzBasis: policy.authzBasis,
        reason: policy.reason ?? "command denied",
        isError: true,
      },
    };
  }

  // Pre-flight check: run before the approval prompt, so a refusal it detects
  // raises no prompt (BIT-826). A precheck that throws is a
  // refusal, not an escaped exception: its message can carry host detail, so
  // it is reduced the way a durable failure reason is.
  if (command.precheck !== undefined) {
    let refusal: string | null;
    try {
      refusal = await command.precheck(call);
    } catch (error) {
      refusal = `the pre-flight check failed: ${pathFreeReason(error)}`;
    }
    if (refusal !== null) {
      return {
        stage: {},
        result: {
          decision: "deny",
          authzBasis: "policy:deny:precheck",
          reason: refusal,
          isError: true,
        },
      };
    }
  }

  // The plan decides what the call's outcome is before anyone is asked: the
  // policy's own verdict, or an existing session grant turning its ask into an
  // allow. `runApproved` acts on the plan; nothing decides again.
  //
  // The context is passed through untouched: spreading it would copy own
  // properties only, so a `loopback` (or any other field) inherited from the
  // context object would vanish and change the verdict the policy just made.
  // The session's grant registry is read inside the planner, once, and only for
  // a call whose preliminary eligibility says it may be granted; the plan hands
  // that same value back, so an approval adds to the store the plan's lookup
  // read rather than to a second read after the approval await.
  const plan = planToolCallDecision(
    command,
    call,
    policy,
    containment,
    policyContext,
  );
  const planned = await runApproved(
    command,
    call,
    confirmApproval,
    executionContext,
    plan,
    containment,
    policyContext,
  );
  return policy.decision === "ask"
    ? {
      ...planned,
      askReason: fixedOperatorReason(
        `${policy.authzBasis}: ${policy.reason ?? "no reason given"}`,
      ),
    }
    : planned;
}

/**
 * Act on a plan: ask the approver when it says `ask`, record a grant the
 * operator makes for the session, and run the executor. Everything after the
 * decision — the prompt, the deny path, the grant add and the executor call —
 * is unchanged from the flow that computed the decision inline, and the plan is
 * what carries the decision into it.
 *
 * The plan carries the session registry it read (`grantRegistry`), and a grant
 * the operator makes is added to that same value across the approval await: one
 * read of the store, as the inline flow added to its own captured value.
 */
async function runApproved<TResult>(
  command: CommandDefinition<TResult>,
  call: CommandCall,
  confirmApproval: ConfirmToolApproval,
  executionContext: Omit<CommandExecutionContext, "authzBasis">,
  plan: ToolCallPlan,
  containment: ContainmentVerdict | undefined,
  policyContext: CommandPolicyContext,
): Promise<RecordedInvocation<TResult>> {
  let authzBasis = plan.basis;
  let verdict: ToolApprovalVerdict | undefined;
  if (plan.outcome === "ask") {
    // A mutation does not run until the operator approves it. The
    // verdict comes from the injected transport approver; the default denies, so
    // an unapproved or channel-less call never executes. The arguments have
    // been validated by now, so a per-call title sees only values the schema
    // allows.
    const approvalArgs = command.approvalArguments === undefined
      ? call.arguments
      : await command.approvalArguments(call);
    const grantDescription = plan.grantKey === undefined
      ? undefined
      : command.grantDescription?.(call, policyContext);
    const answered = await confirmApproval({
      commandId: call.commandId,
      callId: call.callId,
      title: command.approvalTitle?.(call) ?? command.title,
      arguments: approvalArgs,
      ...(plan.grantKey === undefined ? {} : { grantable: true }),
      ...(grantDescription === undefined ? {} : { grantDescription }),
    });
    verdict = answered;
    if (answered.decision !== "approve") {
      return {
        stage: { plan, verdict },
        result: {
          decision: "deny",
          authzBasis: "policy:deny:approval-denied",
          reason: approvalDeniedReason(
            call.commandId,
            answered.reason ?? "operator denied the tool call",
          ),
          isError: true,
          verdict: "approval_denied",
        },
      };
    }
    // When the prompt carried a custom `grantDescription` (wider than an
    // exact-command match), store the session grant only when the client
    // explicitly confirmed displaying it. An older client that ignored
    // `grantDescription` and showed exact-command wording authorizes only
    // this single invocation (BIT-1112).
    const sessionGrantConfirmed = answered.scope === "session" &&
      plan.grantKey !== undefined &&
      (grantDescription === undefined ||
        answered.grantDescriptionDisplayed === true);
    if (sessionGrantConfirmed) {
      // The plan's key was matched against, and is added to, the one registry
      // the plan read before anyone was asked.
      plan.grantRegistry?.add(plan.grantKey!);
      authzBasis = plan.optedIn
        ? "policy:allow:operator-approved-opt-in-session-grant"
        : "policy:allow:operator-approved-session-grant";
    } else {
      authzBasis = "policy:allow:operator-approved";
    }
  }

  let result: TResult;
  try {
    result = await command.executor(call, {
      authzBasis,
      ...executionContext,
      // A call the envelope allowed is bound to the instance that attested it.
      ...(authzBasis === "policy:allow:attested-envelope" &&
          containment?.status === "attested"
        ? { binding: containment.envelope.instance }
        : {}),
    });
  } catch (error) {
    if (error instanceof CommandExecutionError) {
      return {
        stage: {
          plan,
          ...(verdict === undefined ? {} : { verdict }),
        },
        result: {
          decision: "allow",
          authzBasis,
          isError: true,
          reason: error.publicReason,
          ...(error.operatorReason === undefined ? {} : {
            operatorReason: error.operatorReasonLabel === undefined
              ? fixedOperatorReason(error.operatorReason)
              : operatorFailureReason(error.operatorReason, call.arguments, {
                label: error.operatorReasonLabel,
                declared: Object.keys(command.inputSchema.properties ?? {}),
              }),
            // Durable surfaces keep the executor's recorded reason; a labelled
            // (upstream-quoting) reason without one records a fixed line. An
            // unlabelled operator reason is the executor's own text, kept.
            recordedReason: fixedOperatorReason(
              error.recordedReason ??
                (error.operatorReasonLabel === undefined
                  ? error.operatorReason
                  : `${error.operatorReasonLabel} (server text not recorded)`),
            ),
          }),
        },
      };
    }
    throw error;
  }
  return {
    stage: {
      plan,
      ...(verdict === undefined ? {} : { verdict }),
    },
    result: {
      decision: "allow",
      authzBasis,
      isError: false,
      result,
    },
  };
}

// events.tool_result is a Dolt/MySQL TEXT column: 65,535 BYTES, not
// characters. A tool result can run right up to the model-facing cap
// (builtin/file-access.ts's DEFAULT_MAX_BYTES, 64 KiB of encoded UTF-8), which
// already exceeds the 65,535-byte column, and truncation can append a suffix
// on top. The event row is a durable audit copy, not the model's
// working context, so it can be capped independently: keep a safe margin
// under the column limit here, and let the model-facing tool result (what
// actually goes back on the transcript) keep its own, separate limit.
export const EVENT_RESULT_MAX_BYTES = 60_000;

/**
 * Cap `text` to `maxBytes` UTF-8 bytes for a TEXT event column, appending a
 * marker with the untruncated size so the audit trail records that clipping
 * happened — and by how much — rather than silently losing the tail. The
 * excerpt is budgeted to leave room for the marker itself, so the total
 * output never exceeds `maxBytes`.
 */
export function truncateForEventColumn(
  text: string,
  maxBytes: number = EVENT_RESULT_MAX_BYTES,
): string {
  const encoded = new TextEncoder().encode(text);
  if (encoded.byteLength <= maxBytes) return text;
  const marker =
    `\n\n[event-truncated: full result was ${encoded.byteLength} bytes]`;
  const markerEncoded = new TextEncoder().encode(marker);
  // A limit smaller than the marker itself degrades to a byte-safe slice of
  // the marker — the <= maxBytes guarantee holds for every input, not just
  // the production column budget.
  if (markerEncoded.byteLength >= maxBytes) {
    return new TextDecoder("utf-8")
      .decode(utf8SafePrefix(markerEncoded, maxBytes));
  }
  const excerptBudget = maxBytes - markerEncoded.byteLength;
  const excerpt = new TextDecoder("utf-8")
    .decode(utf8SafePrefix(encoded, excerptBudget));
  return `${excerpt}${marker}`;
}

/**
 * The `tool_call` event for one invocation. Arguments and result pass through
 * the shared redactor, under `command`'s declarations; `command` is undefined
 * for an unknown command id.
 */
export function buildCommandToolCallEventPayload(
  call: CommandCall,
  result: CommandInvocationResult,
  context: Omit<CommandEventContext, "writeEvent">,
  command?: CommandDefinition,
  askReason?: string,
): EventInsert {
  const isError = result.isError;
  const redacted = redactToolCall(command, call, result);
  const spanKind = command?.spanKind;
  const event = toolCallEvent({
    event_id: context.eventId ?? generateULID(),
    session_id: context.sessionId,
    trace_id: context.traceId,
    span_id: context.spanId ?? generateSpanId(),
    parent_span_id: context.parentSpanId ?? null,
    ...(spanKind === undefined ? {} : {
      trace_flags: 0,
      span_kind: spanKind,
      parent_is_remote: false,
    }),
    principal_id: call.caller.principalId,
    principal_type: call.caller.principalType,
    action: result.decision === "allow" ? "invoke" : "deny",
    resource: `command:${call.commandId}`,
    authz_basis: result.authzBasis,
    tool_name: call.commandId,
    tool_call_id: call.callId,
    tool_arguments: JSON.stringify(redacted.arguments),
    tool_result: truncateForEventColumn(redacted.result),
    tool_is_error: isError,
    // Built from the same redacted text as tool_result, never from the
    // model-facing `reason`.
    content: isError
      ? result.decision === "allow"
        ? `${call.commandId} failed: ${redacted.result}`
        : `${call.commandId} denied: ${redacted.result}`
      : `${call.commandId} allowed`,
    duration_ms: context.durationMs ?? null,
  });
  if (command?.eventContent !== undefined) {
    event.content = command.eventContent(isError, result);
  } else if (askReason !== undefined) {
    // Why the policy asked, whatever the approval's outcome: authz_basis
    // keeps only the outcome (BIT-796). A command that defines its own event
    // content keeps that content as it is.
    event.content = `${event.content} (asked: ${askReason})`;
  }
  return event;
}

export async function invokeCommandWithEvent<TResult = unknown>(
  registry: CommandRegistry,
  call: CommandCall,
  context: CommandEventContext,
  confirmApproval: ConfirmToolApproval = denyToolApproval,
  policyContext: CommandPolicyContext = {},
): Promise<CommandInvocationResult<TResult>> {
  const startedAt = Date.now();
  const spanId = context.spanId ?? generateSpanId();
  const { result, askReason, stage } = await invokeRecordingAsk<TResult>(
    registry,
    call,
    confirmApproval,
    policyContext,
    { traceId: context.traceId, spanId, traceFlags: 0 },
  );
  // Every call writes its decision record beside the tool_call event, in this
  // order: the record says what was asked and what decided it, the event says
  // what ran. The record's own row files under the operator when a person
  // answered, and under the runtime otherwise.
  const command = registry.lookup(call.commandId);
  const requestId = generateULID();
  const decisionRecord = toolCallDecisionRecord({
    command,
    call,
    actor: {
      principalId: call.caller.principalId,
      principalType: call.caller.principalType,
      sessionId: context.sessionId,
      route: context.decisionRoute?.route ?? "native",
      ...(context.decisionRoute?.runnerProfile === undefined
        ? {}
        : { runnerProfile: context.decisionRoute.runnerProfile }),
      loopback: policyContext.loopback === true,
      posture: policyContext.permissionLevel === "operator"
        ? "operator"
        : "strict",
    },
    plan: stage?.plan,
    approval: stage?.verdict,
    result,
    requestId,
    durationMs: Date.now() - startedAt,
  });
  await context.writeEvent(policyDecisionEvent({
    ...policyDecisionEventFields(decisionRecord, {
      eventId: generateULID(),
      sessionId: context.sessionId,
      traceId: context.traceId,
      spanId: generateSpanId(),
      // The record hangs under the tool call's own span, so the pair reads as
      // one decision when the spans are walked.
      parentSpanId: spanId,
      operatorPrincipalId: context.operatorPrincipalId ??
        call.caller.principalId,
    }),
  }));
  // Payload-bearing arguments (e.g. write_file content) and redactResult
  // results are redacted before the event is persisted, so the durable log and
  // session replay never retain the raw value (CWE-532).
  const event = buildCommandToolCallEventPayload(
    call,
    result,
    { ...context, spanId },
    command,
    askReason,
  );
  await context.writeEvent(event);
  return result;
}
