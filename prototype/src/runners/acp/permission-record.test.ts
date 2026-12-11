// An ACP permission decision, recorded: the `agent_permission` event the
// runtime already writes, followed by the `policy_decision` record of what was
// asked and how it was answered. Nothing here decides a permission: the client
// still selects the option, and the writer records that answer.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AcpPermissionVerdict } from "../../acp-client.ts";
import {
  type DecisionRecord,
  POLICY_DECISION_VERSION,
} from "../../contract/policy-decision.ts";
import type { EventInsert } from "../../store/mod.ts";
import { argumentsDigest } from "../../tools/policy-decision.ts";
import {
  AGENT_PERMISSION_ASK_BASIS,
  AGENT_PERMISSION_NO_APPROVER_BASIS,
  AGENT_PERMISSION_NO_APPROVER_REASON,
  createPermissionVerdictWriter,
} from "./permission-record.ts";

const SIGNAL = new AbortController().signal;

const RUN = {
  sessionId: "01ACPSESSION000000000000001",
  traceId: "0123456789abcdef0123456789abcdef",
  rootSpanId: "0123456789abcdef",
  principalId: "operator-1",
  authzBasis: "user_consent",
  authnFields: {
    authn_status: "authenticated",
    authn_mechanism: "local_user",
    authn_issuer_ref: "local_os",
  },
  profileSlug: "fixture",
  posture: "operator",
} as const;

/** One writer and the events it wrote, in the order it wrote them. */
function harness(approverPresent = true) {
  const events: EventInsert[] = [];
  const write = createPermissionVerdictWriter({
    ...RUN,
    approverPresent,
    writeEvent: async (event) => {
      events.push(event);
    },
  });
  return { events, write };
}

/** A verdict as the client records one, with the facts it collected. */
function verdict(
  overrides: Partial<AcpPermissionVerdict> = {},
): AcpPermissionVerdict {
  return {
    toolCallId: "acp-permission-1",
    decision: "approve",
    source: "operator",
    kind: "execute",
    inputDigest: argumentsDigest({ command: "npm test" }),
    ...overrides,
  };
}

/** The record a `policy_decision` event carries. */
function content(event: EventInsert | undefined): DecisionRecord {
  assert.ok(event !== undefined, "the policy_decision event was not written");
  assert.equal(typeof event.content, "string");
  return JSON.parse(event.content as string) as DecisionRecord;
}

describe("createPermissionVerdictWriter: the two events of one ACP decision", () => {
  it("writes today's agent_permission event, then the decision record", async () => {
    const h = harness();
    await h.write(verdict(), SIGNAL);

    assert.deepEqual(
      h.events.map((event) => event.event_type),
      ["agent_permission", "policy_decision"],
    );

    // The legacy event, unchanged: same columns, same value for each.
    const legacy = h.events[0]!;
    assert.deepEqual(
      {
        session_id: legacy.session_id,
        trace_id: legacy.trace_id,
        parent_span_id: legacy.parent_span_id,
        principal_id: legacy.principal_id,
        principal_type: legacy.principal_type,
        action: legacy.action,
        resource: legacy.resource,
        authz_basis: legacy.authz_basis,
        authn_status: legacy.authn_status,
        authn_mechanism: legacy.authn_mechanism,
        authn_issuer_ref: legacy.authn_issuer_ref,
        permission_verdict: legacy.permission_verdict,
        runner_kind: legacy.runner_kind,
        runner_profile: legacy.runner_profile,
        runner_protocol: legacy.runner_protocol,
      },
      {
        session_id: RUN.sessionId,
        trace_id: RUN.traceId,
        parent_span_id: RUN.rootSpanId,
        principal_id: RUN.principalId,
        principal_type: "human",
        action: "decide",
        resource: "acp-permission-1",
        authz_basis: RUN.authzBasis,
        authn_status: RUN.authnFields.authn_status,
        authn_mechanism: RUN.authnFields.authn_mechanism,
        authn_issuer_ref: RUN.authnFields.authn_issuer_ref,
        permission_verdict: "approved",
        runner_kind: "external_agent",
        runner_profile: RUN.profileSlug,
        runner_protocol: "acp",
      },
    );

    const decision = h.events[1]!;
    assert.equal(decision.session_id, RUN.sessionId);
    assert.equal(decision.trace_id, RUN.traceId);
    assert.equal(decision.parent_span_id, RUN.rootSpanId);
    assert.notEqual(decision.span_id, legacy.span_id);
    assert.equal(decision.principal_id, RUN.principalId);
    assert.equal(decision.principal_type, "human");
    assert.equal(decision.action, "decide");
    assert.equal(decision.resource, "acp:execute");
    assert.equal(decision.authz_basis, "policy:allow:operator-approved");
    assert.equal(decision.permission_verdict, "approved");
    assert.equal(decision.tool_name, null);
    assert.equal(decision.tool_call_id, "acp-permission-1");
    assert.equal(decision.runner_kind, "external_agent");
    assert.equal(decision.runner_profile, RUN.profileSlug);
    assert.equal(decision.runner_protocol, "acp");
    assert.equal(decision.authn_status, "authenticated");
    assert.equal(typeof decision.duration_ms, "number");
  });

  it("records an approved execute request: run.unsandboxed, asked, answered", async () => {
    const h = harness();
    const rawInput = { command: "npm test" };
    const inputDigest = argumentsDigest(rawInput);
    await h.write(verdict({ kind: "execute", inputDigest }), SIGNAL);

    const record = content(h.events[1]);
    assert.equal(record.version, POLICY_DECISION_VERSION);
    assert.equal(record.request.version, POLICY_DECISION_VERSION);
    assert.equal(record.request.point, "agent_permission");
    assert.equal(record.request.callId, "acp-permission-1");
    assert.deepEqual(record.request.effects, ["run.unsandboxed"]);
    assert.equal(record.request.effectsSource, "agent_declared");
    assert.deepEqual(record.request.target, {
      resource: "acp:execute",
      acpKind: "execute",
    });
    assert.equal(record.request.argsDigest, inputDigest);
    assert.deepEqual(record.request.scope, {});
    assert.deepEqual(record.request.actor, {
      principalId: RUN.profileSlug,
      principalType: "agent",
      sessionId: RUN.sessionId,
      route: "acp",
      runnerProfile: RUN.profileSlug,
      loopback: true,
      posture: "operator",
    });
    // No argument value reaches the record: only its digest did.
    assert.ok(!JSON.stringify(record).includes("npm test"));

    assert.equal(record.result.outcome, "ask");
    assert.equal(record.result.authority, "rule");
    assert.equal(record.result.basis, AGENT_PERMISSION_ASK_BASIS);
    assert.deepEqual(record.resolution, {
      kind: "answered",
      verdict: "approved",
      answeredBy: "operator",
    });
    assert.equal(record.finalOutcome, "allow");
    assert.equal(record.finalBasis, "policy:allow:operator-approved");
    assert.equal(typeof record.durationMs, "number");
    assert.ok(record.durationMs >= 0);
  });

  it("denies with no approver attached, and gives the fixed reason", async () => {
    const h = harness(false);
    await h.write(
      verdict({ decision: "deny", source: "policy", kind: "execute" }),
      SIGNAL,
    );

    const [legacy, decision] = h.events;
    // The legacy event keeps recording the policy's own rejection.
    assert.equal(legacy?.permission_verdict, "denied");
    assert.equal(legacy?.principal_id, "dyfj-workbench");
    assert.equal(legacy?.principal_type, "service");
    assert.equal(legacy?.action, "enforce");

    const record = content(decision);
    assert.equal(record.result.outcome, "deny");
    assert.equal(record.result.outcome === "deny" ? record.result.basis : "", AGENT_PERMISSION_NO_APPROVER_BASIS);
    assert.equal(
      record.result.outcome === "deny" ? record.result.reason : undefined,
      AGENT_PERMISSION_NO_APPROVER_REASON,
    );
    assert.deepEqual(record.resolution, {
      kind: "answered",
      verdict: "denied",
      answeredBy: "policy",
    });
    assert.equal(record.finalOutcome, "deny");
    assert.equal(record.finalBasis, AGENT_PERMISSION_NO_APPROVER_BASIS);
    assert.equal(decision?.permission_verdict, "denied");
    assert.equal(decision?.principal_id, "dyfj-workbench");
    assert.equal(decision?.principal_type, "service");
    assert.equal(decision?.action, "enforce");
  });

  it("records a cancelled turn as cancelled, with no verdict recorded", async () => {
    const h = harness();
    await h.write(
      verdict({ decision: "cancel", source: "policy", kind: "execute" }),
      SIGNAL,
    );

    const record = content(h.events[1]);
    assert.deepEqual(record.resolution, { kind: "cancelled" });
    assert.equal(record.finalOutcome, "deny");
    assert.equal(record.result.outcome, "ask");
    assert.equal(record.finalBasis, AGENT_PERMISSION_ASK_BASIS);
    assert.equal(h.events[1]?.permission_verdict, "cancelled");
  });

  it("records an operator's refusal under the operator", async () => {
    const h = harness();
    await h.write(
      verdict({ decision: "deny", source: "operator", kind: "edit" }),
      SIGNAL,
    );

    const record = content(h.events[1]);
    assert.deepEqual(record.request.effects, ["write.local"]);
    assert.equal(record.request.target.resource, "acp:edit");
    assert.deepEqual(record.resolution, {
      kind: "answered",
      verdict: "denied",
      answeredBy: "operator",
    });
    assert.equal(record.finalOutcome, "deny");
    assert.equal(record.finalBasis, "policy:deny:approval-denied");
    assert.equal(h.events[1]?.principal_type, "human");
    assert.equal(h.events[1]?.action, "decide");
  });

  it("records an unknown kind as an unknown effect, not a guess", async () => {
    const h = harness();
    await h.write(verdict({ kind: "(not supplied)" }), SIGNAL);

    const record = content(h.events[1]);
    assert.deepEqual(record.request.effects, ["unknown"]);
    assert.equal(record.request.target.resource, "acp:(not supplied)");
  });

  it("says nothing about arguments it never saw", async () => {
    const h = harness();
    await h.write(verdict({ inputDigest: "" }), SIGNAL);

    assert.equal(content(h.events[1]).request.argsDigest, "");
  });
});
