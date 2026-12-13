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
import { type EventInsert, MemoryStore } from "../../store/mod.ts";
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

/** One writer, the batches it committed, and those batches' events in order. */
function harness(
  approverPresent = true,
  lineage: { parentSessionId?: string } = {},
) {
  const batches: EventInsert[][] = [];
  const write = createPermissionVerdictWriter({
    ...RUN,
    approverPresent,
    ...lineage,
    writeEvents: async (events) => {
      batches.push([...events]);
    },
    eventExists: async () => false,
  });
  return {
    batches,
    get events() {
      return batches.flat();
    },
    write,
  };
}

/** A verdict as the client records one, with the facts it collected. */
function verdict(
  overrides: Partial<AcpPermissionVerdict> = {},
): AcpPermissionVerdict {
  return {
    toolCallId: "acp-permission-1",
    decision: "approve",
    source: "operator",
    origin: "selection",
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

  for (const decision of ["deny", "cancel"] as const) {
    it(`records no answer when the no-approver rule produces ACP ${decision}`, async () => {
      const h = harness(false);
      await h.write(verdict({ decision, source: "policy" }), SIGNAL);

      const [legacy, event] = h.events;
      assert.equal(legacy?.permission_verdict, decision === "deny" ? "denied" : "cancelled");
      assert.equal(legacy?.principal_id, "dyfj-workbench");
      assert.equal(legacy?.principal_type, "service");
      assert.equal(legacy?.action, "enforce");

      const record = content(event);
      assert.equal(record.result.outcome, "deny");
      assert.equal(record.result.basis, AGENT_PERMISSION_NO_APPROVER_BASIS);
      assert.equal(record.result.reason, AGENT_PERMISSION_NO_APPROVER_REASON);
      assert.deepEqual(record.resolution, { kind: "none" });
      assert.equal(record.finalOutcome, "deny");
      assert.equal(record.finalBasis, AGENT_PERMISSION_NO_APPROVER_BASIS);
      assert.equal(event?.permission_verdict, null);
      assert.equal(event?.principal_id, "dyfj-workbench");
      assert.equal(event?.principal_type, "service");
      assert.equal(event?.action, "enforce");
    });

    it(`records a policy answer when denial after an ask produces ACP ${decision}`, async () => {
      const h = harness();
      await h.write(verdict({ decision, source: "policy" }), SIGNAL);

      const [legacy, event] = h.events;
      assert.equal(legacy?.permission_verdict, decision === "deny" ? "denied" : "cancelled");
      const record = content(event);
      assert.equal(record.result.outcome, "ask");
      assert.deepEqual(record.resolution, { kind: "answered", verdict: "denied", answeredBy: "policy" });
      assert.equal(record.finalOutcome, "deny");
      assert.equal(record.finalBasis, "policy:deny:approval-denied");
      assert.equal(event?.permission_verdict, "denied");
      assert.equal(event?.principal_type, "service");
    });
  }

  it("records a cancellation while asking", async () => {
    const h = harness();
    await h.write(verdict({ decision: "cancel", source: "policy", origin: "cancellation" }), SIGNAL);

    const [legacy, event] = h.events;
    const record = content(event);
    assert.equal(legacy?.permission_verdict, "cancelled");
    assert.deepEqual(record.resolution, { kind: "cancelled" });
    assert.equal(record.finalOutcome, "deny");
    assert.equal(record.result.outcome, "ask");
    assert.equal(record.finalBasis, AGENT_PERMISSION_ASK_BASIS);
    assert.equal(event?.permission_verdict, "cancelled");
  });

  it("submits the verdict and decision in one ordered batch", async () => {
    const h = harness();
    await h.write(verdict(), SIGNAL);

    assert.deepEqual(
      h.batches.map((batch) => batch.map((event) => event.event_type)),
      [["agent_permission", "policy_decision"]],
    );
  });

  it("propagates rejection of the ordered batch", async () => {
    const batches: EventInsert[][] = [];
    const failure = new Error("event write failed");
    const write = createPermissionVerdictWriter({
      ...RUN,
      approverPresent: true,
      writeEvents: async (events, { signal }) => {
        assert.equal(signal, SIGNAL);
        batches.push([...events]);
        throw failure;
      },
      eventExists: async () => false,
    });
    await assert.rejects(write(verdict(), SIGNAL), (error) => error === failure);
    // The batch reached the port intact; the store's transaction is what keeps
    // a failure from leaving only its first event.
    assert.deepEqual(
      batches.map((batch) => batch.map((event) => event.event_type)),
      [["agent_permission", "policy_decision"]],
    );
  });

  it("does not append a second pair when a committed write rejects and the client retries", async () => {
    // Simulate a lost acknowledgement followed by a conflicting verdict.
    const store = new MemoryStore();
    let acknowledged = false;
    const write = createPermissionVerdictWriter({
      ...RUN,
      approverPresent: true,
      writeEvents: async (events, options) => {
        const receipt = await store.journal.commit({ events }, options);
        if (!acknowledged) {
          acknowledged = true;
          // Committed, then the caller's promise is lost the way a dropped
          // acknowledgement loses it.
          void receipt;
          throw new Error("commit acknowledged, promise rejected");
        }
      },
      eventExists: (eventId) => store.events.exists(eventId),
    });

    await assert.rejects(write(verdict(), SIGNAL), /commit acknowledged/);
    // Even a conflicting second verdict must leave the stored answer intact.
    await write(
      verdict({ decision: "cancel", source: "policy", origin: "cancellation" }),
      SIGNAL,
    );

    const types: string[] = [];
    const records: DecisionRecord[] = [];
    for (const row of await store.events.bySession({
      sessionId: RUN.sessionId,
      limit: 10,
      order: "asc",
    })) {
      types.push(row.event_type);
      if (row.event_type === "policy_decision") {
        records.push(JSON.parse(row.content) as DecisionRecord);
      }
    }
    assert.deepEqual(types, ["agent_permission", "policy_decision"]);
    assert.deepEqual(records[0]?.resolution, {
      kind: "answered",
      verdict: "approved",
      answeredBy: "operator",
    });
  });

  it("reconciles a first attempt that commits between the retry's read and its insert", async () => {
    // Reusing the IDs generated on the first attempt makes the retry hit
    // the primary key if the original commit lands after the lookup.
    const store = new MemoryStore();
    let first: EventInsert[] | undefined;
    let attempts = 0;
    const write = createPermissionVerdictWriter({
      ...RUN,
      approverPresent: true,
      writeEvents: async (events, options) => {
        attempts += 1;
        if (attempts === 1) {
          first = [...events];
          // The first attempt's COMMIT is still in flight when it rejects.
          throw new Error("commit outcome unknown");
        }
        // It lands now: after the retry's negative read, before its insert.
        await store.journal.commit({ events: first! });
        await store.journal.commit({ events }, options);
      },
      eventExists: (eventId, signal) => store.events.exists(eventId, signal),
    });

    await assert.rejects(write(verdict(), SIGNAL), /commit outcome unknown/);
    // The cancelled turn retries the answer it recorded; the pair is there.
    await write(verdict(), SIGNAL);

    const types: string[] = [];
    for (const row of await store.events.bySession({
      sessionId: RUN.sessionId,
      limit: 10,
      order: "asc",
    })) {
      types.push(row.event_type);
    }
    assert.deepEqual(types, ["agent_permission", "policy_decision"]);
  });

  it("records the cancellation when the earlier attempt wrote nothing", async () => {
    const store = new MemoryStore();
    let attempts = 0;
    const write = createPermissionVerdictWriter({
      ...RUN,
      approverPresent: true,
      writeEvents: async (events, options) => {
        attempts += 1;
        if (attempts === 1) throw new Error("write aborted before commit");
        await store.journal.commit({ events }, options);
      },
      eventExists: (eventId) => store.events.exists(eventId),
    });

    await assert.rejects(write(verdict(), SIGNAL), /aborted before commit/);
    await write(
      verdict({ decision: "cancel", source: "policy", origin: "cancellation" }),
      SIGNAL,
    );

    const records: DecisionRecord[] = [];
    for (const row of await store.events.bySession({
      sessionId: RUN.sessionId,
      limit: 10,
      order: "asc",
    })) {
      if (row.event_type === "policy_decision") {
        records.push(JSON.parse(row.content) as DecisionRecord);
      }
    }
    assert.equal(records.length, 1);
    assert.deepEqual(records[0]?.resolution, { kind: "cancelled" });
  });

  it("propagates a duplicate-key failure on a request's first attempt", async () => {
    // An identity collision that is not this request's own earlier commit is
    // an error: only a retry of a pair this writer already attempted is
    // reconciled against the store.
    const duplicate = Object.assign(new Error("duplicate primary key"), {
      code: "ER_DUP_ENTRY",
    });
    const write = createPermissionVerdictWriter({
      ...RUN,
      approverPresent: true,
      writeEvents: async () => {
        throw duplicate;
      },
      eventExists: async () => false,
    });
    await assert.rejects(write(verdict(), SIGNAL), (error) => error === duplicate);
  });

  it("stops reconciliation when a retry expires during its write", async () => {
    const retry = new AbortController();
    const reads: AbortSignal[] = [];
    const write = createPermissionVerdictWriter({
      ...RUN,
      approverPresent: true,
      writeEvents: async (_, { signal }) => {
        if (signal === retry.signal) retry.abort();
        throw new Error("lost acknowledgement");
      },
      eventExists: async (_, signal) => {
        reads.push(signal);
        return false;
      },
    });
    await assert.rejects(write(verdict(), SIGNAL), /lost acknowledgement/);
    await assert.rejects(write(verdict(), retry.signal), /lost acknowledgement/);
    assert.equal(reads.length, 1);
    assert.equal(reads[0], retry.signal);
  });

  it("propagates a retry failure when the pair is still absent", async () => {
    const failure = new Error("connection lost");
    const reads: AbortSignal[] = [];
    const retry = new AbortController().signal;
    let attempts = 0;
    const write = createPermissionVerdictWriter({
      ...RUN,
      approverPresent: true,
      writeEvents: async () => {
        attempts += 1;
        throw attempts === 1 ? new Error("first failure") : failure;
      },
      eventExists: async (_, signal) => {
        reads.push(signal);
        return false;
      },
    });
    await assert.rejects(write(verdict(), SIGNAL), /first failure/);
    await assert.rejects(
      write(verdict(), retry),
      (error) => error === failure,
    );
    // The writer catches a rejected closing lookup, including a failed
    // assertion inside the mock. Check both signals after it returns.
    assert.equal(reads.length, 2);
    assert.equal(reads[0], retry);
    assert.equal(reads[1], retry);
  });

  it("propagates the initial lookup failure without a second write", async () => {
    const lookupFailure = new Error("lookup failed");
    const order: string[] = [];
    const write = createPermissionVerdictWriter({
      ...RUN,
      approverPresent: true,
      writeEvents: async () => {
        order.push("write");
        throw new Error("first failure");
      },
      eventExists: async () => {
        order.push("lookup");
        throw lookupFailure;
      },
    });
    await assert.rejects(write(verdict(), SIGNAL), /first failure/);
    await assert.rejects(
      write(verdict(), SIGNAL),
      (error) => error === lookupFailure,
    );
    // Persistence unknown after the failed retry lookup, so no second write ran.
    assert.deepEqual(order, ["write", "lookup"]);
  });

  it("propagates the write error when the retry's closing lookup also fails", async () => {
    const writeFailure = new Error("write failed after an absent read");
    const lookupFailure = new Error("closing lookup failed");
    const order: string[] = [];
    let attempts = 0;
    const write = createPermissionVerdictWriter({
      ...RUN,
      approverPresent: true,
      writeEvents: async () => {
        attempts += 1;
        order.push(`write${attempts}`);
        if (attempts === 1) throw new Error("first failure");
        throw writeFailure;
      },
      eventExists: async () => {
        order.push("lookup");
        if (attempts >= 2) throw lookupFailure;
        return false;
      },
    });
    await assert.rejects(write(verdict(), SIGNAL), /first failure/);
    await assert.rejects(
      write(verdict(), SIGNAL),
      (error) => error === writeFailure,
    );
    assert.deepEqual(order, [
      "write1",
      "lookup",
      "write2",
      "lookup",
    ]);
  });

  it("records the dispatched child's parent session on the actor", async () => {
    const h = harness(true, { parentSessionId: "01PARENT000000000000000001" });
    await h.write(verdict(), SIGNAL);

    assert.equal(
      content(h.events[1]).request.actor.parentSessionId,
      "01PARENT000000000000000001",
    );
  });

  it("omits the parent session for a root session", async () => {
    const h = harness();
    await h.write(verdict(), SIGNAL);

    assert.equal(
      "parentSessionId" in content(h.events[1]).request.actor,
      false,
    );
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
