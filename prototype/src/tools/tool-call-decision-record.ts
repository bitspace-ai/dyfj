/**
 * One tool call's `policy_decision` record: the plan that decided the call,
 * what the approver answered, and what actually happened, projected onto the
 * decision contract (`contract/policy-decision.ts`, "Resolution and final
 * basis"). This is the tool-call producer of the contract; the ACP runner's
 * producer lives in `runners/acp/permission-record.ts`.
 *
 * Building a record reads no configuration, asks no one and writes nothing.
 * Every input is a value the invocation already produced: the plan from
 * `planToolCallDecision`, the approver's verdict, and the invocation's own
 * result. Raw arguments never enter the record; the contract's digest and the
 * declared scoping values carry what the arguments were.
 */

import type {
  DecisionAuthority,
  DecisionRecord,
  DecisionResult,
  DecisionResolution,
  GrantScope,
  OperationActor,
  OperationRequest,
  OperationTarget,
} from "../contract/policy-decision.ts";
import { POLICY_DECISION_VERSION as VERSION } from "../contract/policy-decision.ts";
import type {
  CommandCall,
  CommandDefinition,
  CommandInvocationResult,
  ToolApprovalVerdict,
} from "./definition.ts";
import type { ToolCallPlan } from "./decide-tool-call.ts";
import {
  argumentsDigest,
  operationEffects,
  scopeValues,
} from "./policy-decision.ts";
import { hasAccessorArgumentValue } from "./validate.ts";

/** The fixed reason a call with no command record is denied. */
export const UNKNOWN_COMMAND_DENY_BASIS = "policy:deny:unknown-command";
/** The fixed reason for a call whose pre-flight check refused it. */
export const PRECHECK_DENY_BASIS = "policy:deny:precheck";
/** The fixed text an unknown command's record denies with. */
const UNKNOWN_COMMAND_REASON = "no command is registered under this id";
/** The fixed text a precheck refusal's record denies with. */
const PRECHECK_REASON = "the command's pre-flight check refused this call";

/** What the record builder needs of the call's stage, and of its outcome. */
export interface ToolCallDecisionRecordInput {
  /** The command's declaration, absent for an unknown command id. */
  readonly command: CommandDefinition | undefined;
  readonly call: CommandCall;
  readonly actor: OperationActor;
  /**
   * The decision the planner made, absent for a precheck refusal and an
   * unknown command: both are decided before the planner runs.
   */
  readonly plan: ToolCallPlan | undefined;
  /** The approver's answer, when the plan said `ask` and one answered. */
  readonly approval: ToolApprovalVerdict | undefined;
  /** The invocation's own result: what ran, what was refused, and its basis. */
  readonly result: CommandInvocationResult;
  /** The request's ULID, matching `DecisionResult.requestId`. */
  readonly requestId: string;
  readonly durationMs: number;
}

/**
 * One tool call's decision record.
 *
 * The initial result is the plan's own verdict converted to the contract, or
 * the fixed form of an unknown-command or precheck denial. The resolution and
 * the final outcome come from what happened after the plan: an approval the
 * operator gave, a denial, or nobody asked. `finalBasis` is the result's own
 * `authzBasis`, so the record and the `tool_call` event it precedes keep the
 * same string on every path the invocation produces.
 */
export function toolCallDecisionRecord(
  input: ToolCallDecisionRecordInput,
): DecisionRecord {
  const { command, call, actor, plan, approval, result, requestId, durationMs } =
    input;
  const known = command !== undefined;
  const target: OperationTarget = targetFor(command, call);
  // The record reads the call's argument values twice (to digest them, and to
  // pick out the declared scoping values), so it reads them exactly once here
  // when no value is an accessor: an accessor read twice would run its getter
  // twice. Plain data answers both helpers without running anything the
  // validator would not have run, and a call whose arguments carry an accessor
  // falls back to the contract's "no digest stated" and empty-scope forms
  // rather than reading the value a second time.
  const safeArguments = known &&
    !hasAccessorArgumentValue(call.arguments);
  const request: OperationRequest = {
    version: VERSION,
    requestId,
    point: "tool_call",
    callId: call.callId,
    actor,
    // The effects projection reads the command's declaration and the
    // containment's optional `escapesSandbox` predicate, never an argument
    // value out of the call, so it is not part of the safe-argument gate.
    effects: known
      ? operationEffects(command, call)
      : ["unknown"],
    effectsSource: "command_declared",
    target,
    argsDigest: safeArguments ? argumentsDigest(call.arguments) : "",
    scope: safeArguments
      ? scopeValues(call.arguments, command.grantArguments)
      : {},
  };
  const initial = initialResult(request, input);
  const resolution = resolutionFor(plan, approval);
  return {
    version: VERSION,
    request,
    result: initial,
    resolution,
    finalOutcome: result.decision === "allow" ? "allow" : "deny",
    finalBasis: result.authzBasis,
    durationMs,
  };
}

/**
 * The record's target: the resource string the event's `resource` column gets,
 * plus the command id, and for an `mcp.<server>.<tool>` command the server and
 * tool the id names. An unknown command has the resource and the id only.
 */
function targetFor(
  command: CommandDefinition | undefined,
  call: CommandCall,
): OperationTarget {
  const resource = `command:${call.commandId}`;
  if (command === undefined) return { resource };
  const parts = command.id.split(".");
  if (parts[0] === "mcp" && parts.length >= 3) {
    return {
      resource,
      commandId: command.id,
      server: parts[1],
      tool: parts.slice(2).join("."),
    };
  }
  return { resource, commandId: command.id };
}

/**
 * The plan's verdict as the contract's `DecisionResult`, or the fixed form of
 * a denial that had no plan: an unknown command or a precheck refusal.
 *
 * A plan whose basis the authority mapping does not classify (it never does
 * today; the mapping is exhaustive over the policy's bases) files as a rule,
 * because every tool-call decision starts from the rulebook or a grant.
 */
function initialResult(
  request: OperationRequest,
  input: ToolCallDecisionRecordInput,
): DecisionResult {
  const { plan, approval } = input;
  if (plan === undefined) {
    const basis = input.result.authzBasis === PRECHECK_DENY_BASIS
      ? PRECHECK_DENY_BASIS
      : UNKNOWN_COMMAND_DENY_BASIS;
    return {
      requestId: request.requestId,
      outcome: "deny",
      authority: "rule",
      basis,
      reason: basis === PRECHECK_DENY_BASIS
        ? PRECHECK_REASON
        : UNKNOWN_COMMAND_REASON,
    };
  }
  const authority: DecisionAuthority = plan.authority ?? "rule";
  switch (plan.outcome) {
    case "allow":
      return {
        requestId: request.requestId,
        outcome: "allow",
        authority,
        basis: plan.basis,
      };
    case "deny":
      return {
        requestId: request.requestId,
        outcome: "deny",
        authority,
        basis: plan.basis,
        reason: plan.reason ?? "command denied",
      };
    case "ask":
      return {
        requestId: request.requestId,
        outcome: "ask",
        authority,
        basis: plan.basis,
        // The reason is the policy's own fixed text, never an argument value.
        ...(plan.reason === undefined ? {} : { reason: plan.reason }),
        ...(plan.grantOffer === undefined
          ? {}
          : { grantOffer: plan.grantOffer as GrantScope }),
      };
  }
}

/**
 * What the approver did, from the verdict the invocation captured. A verdict
 * means the plan said `ask` and someone answered; absent means nobody was
 * asked (or the call never reached the ask), so the resolution is `none`.
 *
 * `answeredBy` is the verdict's own `source`, which the approver paths set:
 * a person's answer carries `"operator"`, and the fail-closed default's and
 * the unavailable-approver denial carry `"policy"`. An absent `source` on an
 * approval means a person answered; an absent `source` on a denial means the
 * policy did.
 */
function resolutionFor(
  plan: ToolCallPlan | undefined,
  approval: ToolApprovalVerdict | undefined,
): DecisionResolution {
  if (approval === undefined || plan?.outcome !== "ask") {
    return { kind: "none" };
  }
  if (approval.decision === "approve") {
    return approval.scope === "session" &&
        plan.grantKey !== undefined && plan.grantOffer !== undefined
      ? {
        kind: "answered",
        verdict: "approved",
        answeredBy: approval.source ?? "operator",
        grantCreated: plan.grantOffer as GrantScope,
      }
      : {
        kind: "answered",
        verdict: "approved",
        answeredBy: approval.source ?? "operator",
      };
  }
  return {
    kind: "answered",
    verdict: "denied",
    answeredBy: approval.source ?? "policy",
  };
}