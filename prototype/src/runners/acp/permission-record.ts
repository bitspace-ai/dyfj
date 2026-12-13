/**
 * One ACP permission decision, recorded twice over: the `agent_permission`
 * event the runtime has always written, then the `policy_decision` record of
 * what was asked and how it was answered (`contract/policy-decision.ts`).
 *
 * Recording is all this module does. Which option an answer selects is still
 * the client's (`acp-client.ts`), and the rule below is today's behaviour with
 * a name: an attached approver means ask, no approver means refuse. Nothing
 * here offers a session grant: an ACP permission request gains none until the
 * records show repeated identical asks.
 */

import type { AcpPermissionVerdict } from "../../acp-client.ts";
import {
  type DecisionRecord,
  type DecisionResolution,
  type DecisionResult,
  type OperationRequest,
  POLICY_DECISION_VERSION,
} from "../../contract/policy-decision.ts";
import { generateSpanId, generateULID } from "../../kernel/mod.ts";
import {
  agentPermissionEvent,
  type EventInsert,
  policyDecisionEvent,
} from "../../store/mod.ts";
import {
  agentPermissionEffects,
  policyDecisionEventFields,
} from "../../tools/policy-decision.ts";

/** The basis an attached approver makes this decision ask on. */
export const AGENT_PERMISSION_ASK_BASIS = "policy:ask:agent-permission";
/** The basis that refuses the request when nobody is attached to answer it. */
export const AGENT_PERMISSION_NO_APPROVER_BASIS =
  "policy:deny:agent-permission-no-approver";
/** What the record says when the rule refused because no approver exists. */
export const AGENT_PERMISSION_NO_APPROVER_REASON =
  "no operator is attached to answer this request";
/** The basis an approval of the prompt ends on, as on a tool call. */
const OPERATOR_APPROVED_BASIS = "policy:allow:operator-approved";
/** The basis a refusal of the prompt ends on, as on a tool call. */
const APPROVAL_DENIED_BASIS = "policy:deny:approval-denied";
/** The label `terminalAcpToolKind` gives an absent or unrecognised kind. */
const NO_TOOL_KIND = "(not supplied)";

/**
 * Today's agent-permission rule, named: an approver present means the operator
 * is asked, and no approver means the request is refused without one.
 *
 * `authority` is `"rule"` on both outcomes, and it is classified here rather
 * than by `authorityForBasis`: these two bases are this rulebook's own, and the
 * mapping classifies only the bases it lists, so a builder that gets nothing
 * back classifies the basis itself, as the contract requires.
 */
export function decideAgentPermission(
  request: OperationRequest,
  approverPresent: boolean,
): DecisionResult {
  return approverPresent
    ? {
      requestId: request.requestId,
      outcome: "ask",
      authority: "rule",
      basis: AGENT_PERMISSION_ASK_BASIS,
    }
    : {
      requestId: request.requestId,
      outcome: "deny",
      authority: "rule",
      basis: AGENT_PERMISSION_NO_APPROVER_BASIS,
      reason: AGENT_PERMISSION_NO_APPROVER_REASON,
    };
}

/** Who was asked, and what they answered, from the verdict the client recorded. */
function agentPermissionResolution(
  result: DecisionResult,
  verdict: AcpPermissionVerdict,
): DecisionResolution {
  if (result.outcome !== "ask") return { kind: "none" };
  if (verdict.origin === "cancellation") return { kind: "cancelled" };
  return {
    kind: "answered",
    verdict: verdict.decision === "approve" ? "approved" : "denied",
    answeredBy: verdict.source,
  };
}

/**
 * The basis the decision ended on: what happened, not what was asked.
 *
 * A refusal the rule made stands as itself, because no approval was denied. An
 * answer to the prompt ends on the same bases a tool call's approval does. A
 * cancelled turn carries the result's basis, as the contract's table says for
 * a cancelled ask.
 */
function finalBasisFor(
  result: DecisionResult,
  resolution: DecisionResolution,
): string {
  // A rule that refused, a turn that was cancelled and a decision nobody was
  // asked about all end on the basis they started from.
  if (resolution.kind !== "answered") return result.basis;
  return resolution.verdict === "approved"
    ? OPERATOR_APPROVED_BASIS
    : APPROVAL_DENIED_BASIS;
}

/** What a permission record's writer needs to know about the run it serves. */
export interface AcpPermissionRecordWriterInput {
  readonly sessionId: string;
  readonly traceId: string;
  readonly rootSpanId: string;
  /** The operator principal: the row's principal when a person answered. */
  readonly principalId: string;
  readonly authzBasis: string;
  /** The authn_status, authn_mechanism and authn_issuer_ref fields agent_permission already carries. */
  readonly authnFields: Pick<
    EventInsert,
    "authn_status" | "authn_mechanism" | "authn_issuer_ref"
  >;
  readonly profileSlug: string;
  /**
   * The coordinator session that dispatched this one, for a dispatched child.
   * Absent on a root session. It is recorded on the actor and read by nothing:
   * a grant lives in one session and never reaches a child
   * (`OperationActor.parentSessionId`), and this writer creates no grant.
   */
  readonly parentSessionId?: string;
  /** The operator permission posture the turn ran under (config). */
  readonly posture: "strict" | "operator";
  /** Whether an approver is attached: `input.confirmPermission !== undefined`. */
  readonly approverPresent: boolean;
  /**
   * Appends the request's two events in one journalled batch, atomically: an
   * abort before its commit leaves neither, and a lost acknowledgement after
   * COMMIT may leave both even though this call rejected. A row that says a
   * decision was asked and nothing about how it ended is the half-record this
   * pairing exists to prevent.
   */
  readonly writeEvents: (
    events: readonly EventInsert[],
    options: { signal: AbortSignal },
  ) => Promise<void>;
  /**
   * Whether a row is stored (`EventReader.exists`). Read only when a request's
   * pair is attempted again, to learn which side of a lost acknowledgement the
   * store is on: a COMMIT can be acknowledged after the caller's promise is
   * already rejected, or can fail before writing anything.
   */
  readonly eventExists: (eventId: string, signal: AbortSignal) => Promise<boolean>;
}

/**
 * A writer for every permission verdict one run makes.
 *
 * Each call writes the `agent_permission` event exactly as the runtime wrote it
 * before this module existed, then the `policy_decision` event describing the
 * decision behind it, in that order and in one batch: a reader that sees the
 * record also sees the verdict it explains, and never one without the other.
 *
 * A request's two event identities are generated once, on this writer's first
 * attempt at that request, and reused by later attempts; a second attempt asks
 * the store whether the first one's rows are there before writing, which is
 * what `CommitOptions.signal` prescribes for an ambiguous commit: a promise can
 * reject after its COMMIT was acknowledged, and a write can fail before
 * committing anything, and only the store can say which. A stored pair ends the
 * attempt, so a caller's cancellation cannot append a verdict contradicting the
 * one already recorded for the same request; an absent pair records this
 * attempt's events under the same ids, which the primary key still protects
 * against a second copy of. Any other failure propagates unchanged: this
 * reconciles one request's own retry, not a collision with someone else's rows.
 *
 * The record's `durationMs` measures the recording, from this call to the
 * record's build. The operator's ask window is not visible here - the client
 * owns it, and the verdict carries no timestamp - so nothing in this module
 * pretends to time it.
 */
export function createPermissionVerdictWriter(
  input: AcpPermissionRecordWriterInput,
): (verdict: AcpPermissionVerdict, signal: AbortSignal) => Promise<void> {
  // A request's two event identities, fixed the first time this writer sees the
  // request and reused by every later attempt, so a second attempt writes the
  // rows the first one may already have committed instead of new ones beside
  // them. Scoped to this writer: one writer serves one turn, and an ACP
  // permission reference is unique only within a prompt.
  const issued = new Map<
    string,
    { verdictEventId: string; decisionEventId: string }
  >();
  return async (verdict, signal) => {
    const startedAt = Date.now();
    const known = issued.get(verdict.toolCallId);
    if (
      known !== undefined &&
      await input.eventExists(known.verdictEventId, signal)
    ) {
      // The pair is stored: an earlier attempt committed it and its caller saw
      // the promise reject anyway. Appending this verdict would contradict the
      // one already recorded for the same request.
      return;
    }
    const ids = known ?? {
      verdictEventId: generateULID(),
      decisionEventId: generateULID(),
    };
    issued.set(verdict.toolCallId, ids);
    const verdictEvent = agentPermissionEvent({
      event_id: ids.verdictEventId,
      session_id: input.sessionId,
      trace_id: input.traceId,
      span_id: generateSpanId(),
      parent_span_id: input.rootSpanId,
      principal_id: verdict.source === "operator"
        ? input.principalId
        : "dyfj-workbench",
      principal_type: verdict.source === "operator" ? "human" : "service",
      action: verdict.source === "operator" ? "decide" : "enforce",
      resource: verdict.toolCallId,
      authz_basis: input.authzBasis,
      ...input.authnFields,
      permission_verdict: verdict.decision === "approve"
        ? "approved"
        : verdict.decision === "deny"
        ? "denied"
        : "cancelled",
      runner_kind: "external_agent",
      runner_profile: input.profileSlug,
      runner_protocol: "acp",
    });

    // The agent's own label, from the kind it declared: a hint, so a kind this
    // runtime does not know is an unknown effect rather than a guess. The
    // arguments themselves never leave the digest.
    const kind = verdict.kind ?? NO_TOOL_KIND;
    const request: OperationRequest = {
      version: POLICY_DECISION_VERSION,
      requestId: generateULID(),
      point: "agent_permission",
      callId: verdict.toolCallId,
      actor: {
        // The external agent is the caller here; the operator, when a person
        // answered, is the row's principal rather than the actor.
        principalId: input.profileSlug,
        principalType: "agent",
        sessionId: input.sessionId,
        // Only a dispatched child has one. Recording it says where the session
        // sits, never that the child may use the parent's authority.
        ...(input.parentSessionId === undefined
          ? {}
          : { parentSessionId: input.parentSessionId }),
        route: "acp",
        runnerProfile: input.profileSlug,
        // The external-agent route serves loopback callers only: a run on any
        // other transport is refused before it starts.
        loopback: true,
        posture: input.posture,
      },
      effects: agentPermissionEffects(kind),
      effectsSource: "agent_declared",
      target: { resource: `acp:${kind}`, acpKind: kind },
      // No digest means the arguments were not comparable, so the record says
      // nothing about them rather than carrying a digest of something else.
      argsDigest: verdict.inputDigest ?? "",
      scope: {},
    };
    const result = decideAgentPermission(request, input.approverPresent);
    const resolution = agentPermissionResolution(result, verdict);
    const record: DecisionRecord = {
      version: POLICY_DECISION_VERSION,
      request,
      result,
      resolution,
      finalOutcome: resolution.kind === "answered" &&
          resolution.verdict === "approved"
        ? "allow"
        : "deny",
      finalBasis: finalBasisFor(result, resolution),
      durationMs: Date.now() - startedAt,
    };
    const decisionEvent = policyDecisionEvent({
      ...policyDecisionEventFields(record, {
        eventId: ids.decisionEventId,
        sessionId: input.sessionId,
        traceId: input.traceId,
        spanId: generateSpanId(),
        parentSpanId: input.rootSpanId,
        operatorPrincipalId: input.principalId,
        runner: { profile: input.profileSlug },
      }),
      // The same caller evidence the verdict's own row carries.
      ...input.authnFields,
    });
    // One batch: the verdict and the record explaining it land together or not
    // at all, so no failure leaves a bare `agent_permission` behind.
    try {
      await input.writeEvents([verdictEvent, decisionEvent], { signal });
    } catch (error) {
      // A retry's insert can lose a race with the first attempt's COMMIT: the
      // store may have written the pair between this attempt's read and its
      // insert. The ids are the request's, so look again before blaming the
      // write; anything else is the failure it appears to be.
      if (
        known !== undefined &&
        !signal.aborted &&
        await input.eventExists(ids.verdictEventId, signal).catch(() => false)
      ) return;
      throw error;
    }
  };
}
