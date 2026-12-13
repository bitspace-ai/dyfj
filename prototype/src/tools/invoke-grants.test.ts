// The "allow this exact command for the rest of the session" answer
// (BIT-707): how invokeCommand asks, records and reuses a session grant.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  CommandCall,
  CommandDefinition,
  SessionGrants,
  ToolApprovalRequest,
  ToolApprovalVerdict,
} from "./definition.ts";
import { invokeCommand } from "./invoke.ts";
import { createCommandRegistry } from "./registry.ts";

function shell(overrides: Partial<CommandDefinition<string>> = {}): CommandDefinition<string> {
  return {
    id: "bash",
    title: "Run",
    description: "run",
    inputSchema: {
      type: "object",
      required: ["command"],
      properties: { command: { type: "string" }, cwd: { type: "string" } },
      additionalProperties: false,
    },
    permission: {
      effects: ["run.process"],
      defaultDecision: "allow",
      resources: ["process:run"],
      network: "external",
      filesystem: "write",
      cost: "none",
    },
    grantable: true,
    executor: () => Promise.resolve("ran"),
    ...overrides,
  };
}

const call = (args: Record<string, unknown>): CommandCall => ({
  commandId: "bash",
  callId: "c",
  caller: { principalId: "workbench", principalType: "agent" },
  arguments: args,
});

function memoryGrants(): SessionGrants & { keys: Set<string> } {
  const keys = new Set<string>();
  return { keys, has: (k) => keys.has(k), add: (k) => void keys.add(k) };
}

function approver(verdict: ToolApprovalVerdict, asked: ToolApprovalRequest[]) {
  return (request: ToolApprovalRequest) => {
    asked.push(request);
    return Promise.resolve(verdict);
  };
}

describe("session grants", () => {
  it("offers the grant on a grantable call and records it when chosen", async () => {
    const registry = createCommandRegistry([shell()]);
    const grants = memoryGrants();
    const asked: ToolApprovalRequest[] = [];
    const first = await invokeCommand(
      registry,
      call({ command: "npm test" }),
      approver({ decision: "approve", scope: "session" }, asked),
      { sessionGrants: grants },
    );
    assert.equal(asked.length, 1);
    assert.equal(asked[0].grantable, true);
    assert.equal(first.authzBasis, "policy:allow:operator-approved-session-grant");
    assert.equal(grants.keys.size, 1);

    const again = await invokeCommand(
      registry,
      call({ command: "npm test" }),
      approver({ decision: "deny" }, asked),
      { sessionGrants: grants },
    );
    assert.equal(asked.length, 1, "a granted call is not asked again");
    assert.equal(again.isError, false);
    assert.equal(again.authzBasis, "policy:allow:session-grant");
  });

  it("matches the exact arguments only", async () => {
    const registry = createCommandRegistry([shell()]);
    const grants = memoryGrants();
    const asked: ToolApprovalRequest[] = [];
    await invokeCommand(registry, call({ command: "npm test" }), approver({ decision: "approve", scope: "session" }, asked), { sessionGrants: grants });
    for (const args of [{ command: "npm test " }, { command: "npm test; rm x" }, { command: "npm test", cwd: "sub" }]) {
      await invokeCommand(registry, call(args), approver({ decision: "deny" }, asked), { sessionGrants: grants });
    }
    assert.equal(asked.length, 4);
  });

  it("an approve-once answer records no grant", async () => {
    const registry = createCommandRegistry([shell()]);
    const grants = memoryGrants();
    const result = await invokeCommand(registry, call({ command: "x" }), approver({ decision: "approve" }, []), { sessionGrants: grants });
    assert.equal(result.authzBasis, "policy:allow:operator-approved");
    assert.equal(grants.keys.size, 0);
  });

  it("a denial records no grant", async () => {
    const registry = createCommandRegistry([shell()]);
    const grants = memoryGrants();
    await invokeCommand(registry, call({ command: "x" }), approver({ decision: "deny", scope: "session" } as ToolApprovalVerdict, []), { sessionGrants: grants });
    assert.equal(grants.keys.size, 0);
  });

  it("a command that is not grantable is never offered or granted", async () => {
    const registry = createCommandRegistry([shell({ grantable: undefined })]);
    const grants = memoryGrants();
    const asked: ToolApprovalRequest[] = [];
    const result = await invokeCommand(registry, call({ command: "x" }), approver({ decision: "approve", scope: "session" }, asked), { sessionGrants: grants });
    assert.equal(asked[0].grantable, undefined);
    assert.equal(result.authzBasis, "policy:allow:operator-approved");
    assert.equal(grants.keys.size, 0);
  });

  it("adds a grant to the registry the decision was planned against", async () => {
    // The grant lookup and the grant add must name the same store even though
    // the operator's answer arrives after an await: a context that hands back a
    // different registry on a second read would otherwise record the grant
    // somewhere the next call never looks.
    const registry = createCommandRegistry([shell()]);
    const checked = memoryGrants();
    const later = memoryGrants();
    let reads = 0;
    const context = {
      get sessionGrants(): SessionGrants {
        reads += 1;
        return reads === 1 ? checked : later;
      },
    };
    const result = await invokeCommand(
      registry,
      call({ command: "npm test" }),
      approver({ decision: "approve", scope: "session" }, []),
      context,
    );
    assert.equal(reads, 1, "the registry is read once, before the plan");
    assert.equal(result.authzBasis, "policy:allow:operator-approved-session-grant");
    assert.equal(checked.keys.size, 1, "the grant lands where the plan looked");
    assert.equal(later.keys.size, 0, "no later read is recorded");
  });

  it("without a grant store nothing is offered or granted", async () => {
    const registry = createCommandRegistry([shell()]);
    const asked: ToolApprovalRequest[] = [];
    const result = await invokeCommand(registry, call({ command: "x" }), approver({ decision: "approve", scope: "session" }, asked), {});
    assert.equal(asked[0].grantable, undefined);
    assert.equal(result.authzBasis, "policy:allow:operator-approved");
  });
});

describe("session grants: key serialization and audit digests", () => {
  const withPayload = () =>
    shell({
      inputSchema: {
        type: "object",
        required: ["command"],
        properties: {
          command: { type: "string" },
          cwd: { type: "string" },
          payload: { type: "object" },
        },
        additionalProperties: false,
      },
    });
  const undigestable = () => ({
    command: "npm test",
    // `JSON.stringify` renders `toJSON`'s result; the canonical serializer
    // walks own properties and meets the BigInt instead.
    payload: { toJSON: () => "ok", count: 10n },
  });

  it("propagates grant-key failures before approval only when building a key", async () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const failure = new Error("payload read failed");
    const registry = createCommandRegistry([withPayload()]);
    for (const [payload, expected] of [
      [{ count: 10n }, TypeError],
      [cycle, TypeError],
      [{ get value(): never { throw failure; } }, failure],
    ] as const) {
      const request = call({ command: "npm test", payload });
      const grants = memoryGrants();
      const asked: ToolApprovalRequest[] = [];
      const confirm = approver({ decision: "approve", scope: "session" }, asked);
      await assert.rejects(
        invokeCommand(registry, request, confirm, { sessionGrants: grants }),
        expected,
      );
      assert.equal(asked.length, 0);
      assert.equal(grants.keys.size, 0);

      const result = await invokeCommand(registry, request, confirm, {});
      assert.equal(asked.length, 1);
      assert.equal(asked[0].grantable, undefined);
      assert.equal(result.authzBasis, "policy:allow:operator-approved");
    }
  });

  it("offers a grant when toJSON renders a payload containing a BigInt", async () => {
    const registry = createCommandRegistry([withPayload()]);
    const grants = memoryGrants();
    const asked: ToolApprovalRequest[] = [];
    const result = await invokeCommand(
      registry,
      call(undigestable()),
      approver({ decision: "approve", scope: "session" }, asked),
      { sessionGrants: grants },
    );
    assert.equal(asked.length, 1, "the operator is asked");
    assert.equal(asked[0].grantable, true);
    assert.equal(result.isError, false);
    assert.equal(result.authzBasis, "policy:allow:operator-approved-session-grant");
    assert.equal(grants.keys.size, 1);
  });

  it("reaches the operator when the compared arguments are past the canonical budget", async () => {
    // The digest is `""` here for the reason the contract names - the compared
    // values are past the canonical serializer's budget - and the call still
    // asks and still records a grant. This is the case a regression that
    // aborted approval specifically on an empty digest would be caught by: the
    // payload above converts to a digestible string, so it cannot stand in for
    // this one.
    const registry = createCommandRegistry([withPayload()]);
    const grants = memoryGrants();
    const asked: ToolApprovalRequest[] = [];
    const result = await invokeCommand(
      registry,
      call({ command: "npm test", payload: { body: "x".repeat(70_000) } }),
      approver({ decision: "approve", scope: "session" }, asked),
      { sessionGrants: grants },
    );
    assert.equal(asked.length, 1, "the operator is asked");
    assert.equal(asked[0].grantable, true);
    assert.equal(result.isError, false);
    assert.equal(result.authzBasis, "policy:allow:operator-approved-session-grant");
    assert.equal(grants.keys.size, 1);
  });

  it("the recorded grant covers the next identical call", async () => {
    const registry = createCommandRegistry([withPayload()]);
    const grants = memoryGrants();
    const asked: ToolApprovalRequest[] = [];
    await invokeCommand(
      registry,
      call(undigestable()),
      approver({ decision: "approve", scope: "session" }, asked),
      { sessionGrants: grants },
    );
    const again = await invokeCommand(
      registry,
      call(undigestable()),
      approver({ decision: "deny" }, asked),
      { sessionGrants: grants },
    );
    assert.equal(asked.length, 1, "the granted call is not asked again");
    assert.equal(again.authzBasis, "policy:allow:session-grant");
  });
});

describe("session grants: a policy context whose fields are inherited", () => {
  // The approval path reads the context's own value of `loopback` for the
  // opt-in check. A context built from a prototype (a frozen defaults record it
  // delegates to, say) answers through the chain, and spreading that context
  // would copy own properties only, dropping `loopback` and turning an opted-in
  // call into an unopted one. The context must reach the planner as it arrived.
  const gateStart = (): CommandDefinition<string> =>
    shell({
      id: "gate/start",
      title: "Run gate",
      sessionGrantModes: ["full"],
      sessionGrantable: ["gate/start:full"],
      inputSchema: {
        type: "object",
        required: ["mode"],
        properties: { mode: { type: "string" }, reason: { type: "string" } },
        additionalProperties: false,
      },
    });
  const gateCall = (reason: string): CommandCall => ({
    commandId: "gate/start",
    callId: reason,
    caller: { principalId: "workbench", principalType: "agent" },
    arguments: { mode: "full", reason },
  });

  it("an inherited loopback still opts the call in", async () => {
    const registry = createCommandRegistry([gateStart()]);
    const grants = memoryGrants();
    const asked: ToolApprovalRequest[] = [];
    const inherited = { permissionLevel: "operator" as const, loopback: true };
    const context = Object.assign(Object.create(inherited), { sessionGrants: grants });
    const result = await invokeCommand(
      registry,
      gateCall("first"),
      approver({ decision: "approve", scope: "session" }, asked),
      context,
    );
    assert.equal(asked.length, 1, "the operator is asked");
    assert.equal(asked[0].grantable, true, "the opt-in offers a session grant");
    assert.equal(
      result.authzBasis,
      "policy:allow:operator-approved-opt-in-session-grant",
    );
    assert.equal(grants.keys.size, 1);
  });

  it("the inherited field reaches the policy exactly as before", async () => {
    // Not a grant assertion: a `loopback` the policy reads through the chain
    // must still make the operator-posture auto-allow. Spreading the context
    // would drop it here too, turning an allow into an ask.
    const registry = createCommandRegistry([
      shell({
        permission: {
          effects: ["read.memory"],
          defaultDecision: "allow",
          resources: [],
          network: "none",
          filesystem: "write",
          cost: "none",
        },
        inputSchema: { type: "object", properties: { command: { type: "string" } } },
      }),
    ]);
    const inherited = { permissionLevel: "operator" as const, loopback: true };
    const result = await invokeCommand(
      registry,
      call({ command: "x" }),
      approver({ decision: "deny" }, []),
      Object.create(inherited) as Record<string, never>,
    );
    assert.equal(result.isError, false, "the call runs without a prompt");
    assert.match(result.authzBasis, /^policy:allow:/);
  });
});

describe("session grants: ineligible calls never touch the registry", () => {
  // The registry is observed two ways, because the defect had two faces: a
  // lookup on a call that may not be granted (`has`), and an eager read of the
  // context's `sessionGrants` property itself, which a copy of the context made
  // on every call. The getter counts property reads, so a read on an ineligible
  // call cannot hide behind an empty key set.
  //
  // The getter is inherited, not an own property, and that is deliberate: the
  // approval path has always spread the context when the command declares
  // containment (`{ ...policyContext, containment }`, so the policy sees the
  // verdict `invokeCommand` just attested), and a spread copies own properties
  // only. An inherited getter therefore observes the planner's own direct read
  // and nothing else, which is the access this test is about.
  function watched() {
    const lookups: string[] = [];
    const adds: string[] = [];
    const registryReads: string[] = [];
    const grants: SessionGrants = {
      has: (key: string) => {
        lookups.push(key);
        return false;
      },
      add: (key: string) => void adds.push(key),
    };
    const contextFor = (fields: Record<string, unknown>) =>
      Object.create(
        Object.defineProperty({}, "sessionGrants", {
          get() {
            registryReads.push("read");
            return grants;
          },
          enumerable: true,
          configurable: true,
        }),
        Object.getOwnPropertyDescriptors(fields),
      );
    return { lookups, adds, registryReads, contextFor };
  }

  it("a command that is not grantable reads nothing", async () => {
    const registry = createCommandRegistry([shell({ grantable: undefined })]);
    const watch = watched();
    const result = await invokeCommand(
      registry,
      call({ command: "x" }),
      approver({ decision: "approve", scope: "session" }, []),
      watch.contextFor({ loopback: true }),
    );
    assert.equal(result.authzBasis, "policy:allow:operator-approved");
    assert.deepEqual(watch.lookups, [], "the registry is never queried");
    assert.deepEqual(watch.adds, [], "and nothing is recorded");
    assert.deepEqual(
      watch.registryReads,
      [],
      "the context's registry is not even read for a call that may not be granted",
    );
  });

  it("an ask on the unsandboxed basis reads nothing", async () => {
    const registry = createCommandRegistry([
      shell({
        inputSchema: {
          type: "object",
          required: ["command", "reason"],
          properties: {
            command: { type: "string" },
            cwd: { type: "string" },
            reason: { type: "string" },
          },
          additionalProperties: false,
        },
        containment: {
          route: "srt",
          attest: () => Promise.resolve({ status: "sandboxed", backend: "off" }),
          escapesSandbox: () => true,
        },
      }),
    ]);
    const watch = watched();
    const asked: ToolApprovalRequest[] = [];
    const result = await invokeCommand(
      registry,
      call({ command: "x", reason: "cannot run sandboxed" }),
      approver({ decision: "approve", scope: "session" }, asked),
      watch.contextFor({ permissionLevel: "strict", loopback: true }),
    );
    assert.equal(asked.length, 1, "the operator is still asked");
    assert.deepEqual(watch.lookups, [], "the registry is never queried");
    assert.deepEqual(watch.adds, []);
    assert.deepEqual(watch.registryReads, [], "and its property is never read");
    assert.equal(result.authzBasis, "policy:allow:operator-approved");
  });
});
