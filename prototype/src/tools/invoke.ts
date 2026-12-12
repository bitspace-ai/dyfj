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
  /** The decision this call was planned on, before anyone was asked. */
  plan?: ToolCallPlan;
  /** The approver's answer, when `confirmApproval` was called. */
  verdict?: ToolApprovalVerdict;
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
  if (!result.isError || result.recordedReason !== undefined) return recorded;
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
    // The plan is attached to a denial too, so the decision a later change
    // records exists on every path the policy decided. Planning a denial reads
    // nothing past the verdict - no argument value, no registry, no containment
    // scope, no scoping declaration - so attaching it adds no read the inline
    // flow did not make, and the refusal and its basis are the ones it always
    // returned.
    return {
      plan: planToolCallDecision(
        command,
        call,
        policy,
        containment,
        policyContext,
      ),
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
  // The session's grant registry is read inside the planner, once, and only
  // when the call is eligible to be granted; the plan hands that same value
  // back, so an approval adds to the store the plan's lookup read rather than
  // to whatever a second read after the approval await would return.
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
 * The plan carries the session registry its lookup read (`grantRegistry`), and
 * a grant the operator makes is added to that same value across the approval
 * await: one read of the store, exactly as the inline flow added to its own
 * captured value. An ineligible call's plan carries no registry and never
 * touches one.
 */
async function runApproved<TResult>(
  command: CommandDefinition<TResult>,
  call: CommandCall,
  confirmApproval: ConfirmToolApproval,
  executionContext: Omit<CommandExecutionContext, "authzBasis">,
  plan: ToolCallPlan,
  containment: ContainmentVerdict | undefined,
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
    const answered = await confirmApproval({
      commandId: call.commandId,
      callId: call.callId,
      title: command.approvalTitle?.(call) ?? command.title,
      arguments: approvalArgs,
      ...(plan.grantKey === undefined ? {} : { grantable: true }),
    });
    verdict = answered;
    if (answered.decision !== "approve") {
      return {
        plan,
        verdict,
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
    if (answered.scope === "session" && plan.grantKey !== undefined) {
      // The plan's key was matched against, and is added to, the one registry
      // the plan read before anyone was asked.
      plan.grantRegistry?.add(plan.grantKey);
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
        plan,
        ...(verdict === undefined ? {} : { verdict }),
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
    plan,
    ...(verdict === undefined ? {} : { verdict }),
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
  const spanId = context.spanId ?? generateSpanId();
  const { result, askReason } = await invokeRecordingAsk<TResult>(
    registry,
    call,
    confirmApproval,
    policyContext,
    { traceId: context.traceId, spanId, traceFlags: 0 },
  );
  // Payload-bearing arguments (e.g. write_file content) and redactResult
  // results are redacted before the event is persisted, so the durable log and
  // session replay never retain the raw value (CWE-532).
  const event = buildCommandToolCallEventPayload(
    call,
    result,
    { ...context, spanId },
    registry.lookup(call.commandId),
    askReason,
  );
  await context.writeEvent(event);
  return result;
}
