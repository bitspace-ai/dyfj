// Tests for command invocation and its tool_call event (`invoke.ts`).

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { EventInsert } from "../store/mod.ts";
import type {
  CommandCall,
  CommandDefinition,
  SessionGrants,
} from "./definition.ts";
import { createCommandRegistry } from "./registry.ts";
import {
  approvalDeniedReason,
  buildCommandToolCallEventPayload,
  EVENT_RESULT_MAX_BYTES,
  invokeCommand,
  invokeCommandWithEvent,
  truncateForEventColumn,
} from "./invoke.ts";
import { buildToolCatalog } from "./catalog.ts";
import { OPERATOR_REASON_MAX_BYTES } from "./failure-reason.ts";
import { RootAnchors } from "./builtin/root-anchors.ts";

function readCommand(
  overrides: Partial<CommandDefinition<string>> = {},
): CommandDefinition<string> {
  return {
    id: "memory.read",
    title: "Read Memory",
    description: "Load one Dolt-backed memory by slug.",
    inputSchema: {
      type: "object",
      required: ["slug"],
      properties: {
        slug: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]*$" },
      },
      additionalProperties: false,
    },
    permission: {
      effects: ["read.memory", "emit.event"],
      defaultDecision: "allow",
      resources: ["memory:*"],
      network: "local",
      filesystem: "none",
      cost: "none",
    },
    executor: (call) => Promise.resolve(`read ${call.arguments.slug}`),
    ...overrides,
  };
}

function call(
  args: Record<string, unknown> = { slug: "project_dyfj" },
  overrides: Partial<CommandCall> = {},
): CommandCall {
  return {
    commandId: "memory.read",
    callId: "call-123",
    caller: { principalId: "operator", principalType: "human" },
    arguments: args,
    ...overrides,
  };
}

describe("invokeCommand approval (ask) flow", () => {
  function writeFileCommand(
    executor: CommandDefinition<string>["executor"] = (c) =>
      `wrote ${c.arguments.path}`,
  ): CommandDefinition<string> {
    return readCommand({
      id: "write_file",
      title: "Write File",
      inputSchema: {
        type: "object",
        required: ["path"],
        properties: { path: { type: "string" } },
        additionalProperties: false,
      },
      permission: {
        effects: ["write.filesystem", "emit.event"],
        defaultDecision: "allow",
        resources: ["file:write"],
        network: "none",
        filesystem: "write",
        cost: "none",
      },
      executor,
    });
  }

  it("with no approver, a mutating tool is denied — fail-closed", async () => {
    let ran = false;
    const registry = createCommandRegistry([
      writeFileCommand(() => {
        ran = true;
        return "ran";
      }),
    ]);
    const result = await invokeCommand(
      registry,
      call({ path: "x" }, { commandId: "write_file" }),
    );
    assert.partialDeepStrictEqual(result, {
      decision: "deny",
      authzBasis: "policy:deny:approval-denied",
      isError: true,
    });
    assert.strictEqual(ran, false);
  });

  it("an approve verdict runs the tool with the operator-approved basis", async () => {
    const registry = createCommandRegistry([writeFileCommand()]);
    const result = await invokeCommand(
      registry,
      call({ path: "x" }, { commandId: "write_file" }),
      () => Promise.resolve({ decision: "approve" }),
    );
    assert.deepStrictEqual(result, {
      decision: "allow",
      authzBasis: "policy:allow:operator-approved",
      isError: false,
      result: "wrote x",
    });
  });

  it("does not start the executor while approval is pending", async () => {
    let approve!: (verdict: { decision: "approve" }) => void;
    const approval = new Promise<{ decision: "approve" }>((resolve) => {
      approve = resolve;
    });
    let ran = false;
    const registry = createCommandRegistry([
      writeFileCommand(() => {
        ran = true;
        return "ran";
      }),
    ]);
    const pending = invokeCommand(
      registry,
      call({ path: "x" }, { commandId: "write_file" }),
      () => approval,
    );

    await Promise.resolve();
    assert.strictEqual(ran, false);

    approve({ decision: "approve" });
    assert.partialDeepStrictEqual(await pending, { decision: "allow" });
    assert.strictEqual(ran, true);
  });

  it("a deny verdict does not run the tool and carries the reason", async () => {
    let ran = false;
    const registry = createCommandRegistry([
      writeFileCommand(() => {
        ran = true;
        return "ran";
      }),
    ]);
    const result = await invokeCommand(
      registry,
      call({ path: "x" }, { commandId: "write_file" }),
      () => Promise.resolve({ decision: "deny", reason: "operator said no" }),
    );
    assert.partialDeepStrictEqual(result, {
      decision: "deny",
      authzBasis: "policy:deny:approval-denied",
      reason: approvalDeniedReason("write_file", "operator said no"),
      isError: true,
      verdict: "approval_denied",
    });
    assert.strictEqual(ran, false);
  });

  it("a refusal reads as a refusal, names no path, and says the command did not run", () => {
    const text = approvalDeniedReason("bash", "operator declined");
    assert.strictEqual(
      text,
      "approval_denied: this bash call was not approved, so it did not run; " +
        "this is not its output. Do not retry it or a variant of it. Ask the " +
        "operator or take a different approach. Reason given: operator declined.",
    );
    assert.ok(!text.includes("/"));
  });

  it("a refused command that defines its own event content keeps that content; the refusal is in the result", async () => {
    const events: EventInsert[] = [];
    const registry = createCommandRegistry([{
      ...writeFileCommand(),
      eventContent: (isError) =>
        JSON.stringify({ outcome: isError ? "error" : "ok" }),
    }]);
    await invokeCommandWithEvent(
      registry,
      call({ path: "x" }, { commandId: "write_file" }),
      {
        sessionId: "01TESTSESSION00000000000000",
        traceId: "0123456789abcdef0123456789abcdef",
        writeEvent: (event) => {
          events.push(event);
        },
      },
      () => Promise.resolve({ decision: "deny", reason: "operator said no" }),
    );
    assert.deepStrictEqual(events.length, 1);
    assert.partialDeepStrictEqual(events[0], {
      action: "deny",
      authz_basis: "policy:deny:approval-denied",
      tool_is_error: true,
      tool_result: approvalDeniedReason("write_file", "operator said no"),
      content: JSON.stringify({ outcome: "error" }),
    });
  });

  // BIT-796: the event records why the policy asked, whatever the outcome.
  for (
    const [label, verdict, basis] of [
      ["approved", { decision: "approve" }, "policy:allow:operator-approved"],
      ["declined", { decision: "deny", reason: "operator said no" }, "policy:deny:approval-denied"],
    ] as const
  ) {
    it(`an ${label} ask records the policy's ask reason in the event content`, async () => {
      const events: EventInsert[] = [];
      await invokeCommandWithEvent(
        createCommandRegistry([writeFileCommand()]),
        call({ path: "x" }, { commandId: "write_file" }),
        {
          sessionId: "01TESTSESSION00000000000000",
          traceId: "0123456789abcdef0123456789abcdef",
          writeEvent: (event) => {
            events.push(event);
          },
        },
        () => Promise.resolve(verdict),
      );
      assert.strictEqual(events[0].authz_basis, basis);
      assert.ok(
        String(events[0].content).endsWith(
          " (asked: policy:ask:default: command requires operator approval)",
        ),
        String(events[0].content),
      );
    });
  }

  it("a call the policy allowed records no ask reason", async () => {
    const events: EventInsert[] = [];
    const result = await invokeCommandWithEvent(
      createCommandRegistry([{
        ...writeFileCommand(),
        permission: {
          effects: ["read.filesystem"],
          defaultDecision: "allow",
          resources: ["file:read"],
          network: "none",
          filesystem: "read",
          cost: "none",
        },
      }]),
      call({ path: "x" }, { commandId: "write_file" }),
      {
        sessionId: "01TESTSESSION00000000000000",
        traceId: "0123456789abcdef0123456789abcdef",
        writeEvent: (event) => {
          events.push(event);
        },
      },
    );
    assert.strictEqual(result.decision, "allow");
    assert.ok(!String(events[0].content).includes("asked:"));
  });

  it("an ask reason is scrubbed and capped before it is recorded", async () => {
    const registry = createCommandRegistry([{
      ...writeFileCommand(),
      containment: {
        route: "linux-isolated",
        attest: () =>
          Promise.resolve({
            status: "unattested",
            reason: `connect failed\n${"x".repeat(5_000)}`,
          }),
      },
    }]);
    const events: EventInsert[] = [];
    await invokeCommandWithEvent(
      registry,
      call({ path: "x" }, { commandId: "write_file" }),
      {
        sessionId: "01TESTSESSION00000000000000",
        traceId: "0123456789abcdef0123456789abcdef",
        writeEvent: (event) => {
          events.push(event);
        },
      },
      () => Promise.resolve({ decision: "approve" }),
    );
    const asked = /\(asked: (.*)\)$/s.exec(String(events[0].content))?.[1];
    assert.ok(asked !== undefined, String(events[0].content));
    assert.ok(!asked.includes("\n"));
    assert.ok(new TextEncoder().encode(asked).byteLength <= OPERATOR_REASON_MAX_BYTES);
  });

  it("a call that needed no approval carries no approval verdict", async () => {
    const registry = createCommandRegistry([
      writeFileCommand(() => "ran"),
    ]);
    const result = await invokeCommand(
      registry,
      call({ path: "x" }, { commandId: "write_file" }),
      () => Promise.resolve({ decision: "approve" }),
    );
    assert.ok(!("verdict" in result));
  });

  it("the approval request carries the tool identity and arguments", async () => {
    let seen: unknown;
    const registry = createCommandRegistry([writeFileCommand()]);
    await invokeCommand(
      registry,
      call({ path: "a.txt" }, { commandId: "write_file" }),
      (request) => {
        seen = request;
        return Promise.resolve({ decision: "approve" });
      },
    );
    assert.deepStrictEqual(seen, {
      commandId: "write_file",
      callId: "call-123",
      title: "Write File",
      arguments: { path: "a.txt" },
    });
  });

  it("a per-call approval title replaces the static title on the request", async () => {
    let seen: unknown;
    const registry = createCommandRegistry([{
      ...writeFileCommand(),
      approvalTitle: (c) => `Write File (${c.arguments.path})`,
    }]);
    await invokeCommand(
      registry,
      call({ path: "a.txt" }, { commandId: "write_file" }),
      (request) => {
        seen = request;
        return Promise.resolve({ decision: "approve" });
      },
    );
    assert.partialDeepStrictEqual(seen as Record<string, unknown>, {
      title: "Write File (a.txt)",
    });
  });

  it("an invalid-argument mutating call is denied before any approval", async () => {
    let asked = false;
    const registry = createCommandRegistry([writeFileCommand()]);
    const result = await invokeCommand(
      registry,
      call({ path: "x", extra: 1 }, { commandId: "write_file" }),
      () => {
        asked = true;
        return Promise.resolve({ decision: "approve" });
      },
    );
    assert.partialDeepStrictEqual(result, {
      decision: "deny",
      authzBasis: "policy:deny:invalid-arguments",
    });
    assert.strictEqual(asked, false);
  });
});

describe("invokeCommand pre-flight check (BIT-826)", () => {
  /** A mutation that asks: the shape a precheck exists to short-circuit. */
  function askable(overrides: Partial<CommandDefinition<string>> = {}) {
    return readCommand({
      id: "write_file",
      title: "Write File",
      inputSchema: {
        type: "object",
        required: ["path"],
        properties: { path: { type: "string" } },
        additionalProperties: false,
      },
      permission: {
        effects: ["write.filesystem", "emit.event"],
        defaultDecision: "ask",
        resources: ["file:write"],
        network: "none",
        filesystem: "write",
        cost: "none",
      },
      executor: () => "ran",
      ...overrides,
    });
  }

  const writeCall = () => call({ path: "x" }, { commandId: "write_file" });

  it("a refusal fails the call with its reason and raises no prompt", async () => {
    let asked = false;
    let ran = false;
    const registry = createCommandRegistry([
      askable({
        precheck: () => Promise.resolve("this run cannot start: no branch"),
        executor: () => {
          ran = true;
          return "ran";
        },
      }),
    ]);
    const result = await invokeCommand(registry, writeCall(), () => {
      asked = true;
      return Promise.resolve({ decision: "approve" });
    });
    assert.partialDeepStrictEqual(result, {
      decision: "deny",
      authzBasis: "policy:deny:precheck",
      reason: "this run cannot start: no branch",
      isError: true,
    });
    assert.strictEqual(asked, false, "the operator must not be prompted");
    assert.strictEqual(ran, false);
  });

  it("a passing precheck proceeds to the prompt as it would with none", async () => {
    let asked = false;
    const registry = createCommandRegistry([
      askable({ precheck: () => Promise.resolve(null) }),
    ]);
    const result = await invokeCommand(registry, writeCall(), () => {
      asked = true;
      return Promise.resolve({ decision: "approve" });
    });
    assert.deepStrictEqual(result, {
      decision: "allow",
      authzBasis: "policy:allow:operator-approved",
      isError: false,
      result: "ran",
    });
    assert.strictEqual(asked, true);
  });

  it("a precheck that throws is a refusal with a path-free reason", async () => {
    let asked = false;
    const registry = createCommandRegistry([
      askable({
        precheck: () =>
          Promise.reject(new Error("cannot read /srv/fixture/private/repo")),
      }),
    ]);
    const result = await invokeCommand(registry, writeCall(), () => {
      asked = true;
      return Promise.resolve({ decision: "approve" });
    });
    assert.strictEqual(result.decision, "deny");
    assert.strictEqual(result.isError, true);
    assert.strictEqual(result.authzBasis, "policy:deny:precheck");
    assert.match(result.reason, /the pre-flight check failed/);
    assert.ok(
      !result.reason.includes("/srv/fixture"),
      `the reason names a host path: ${result.reason}`,
    );
    assert.match(result.reason, /<path>/);
    assert.strictEqual(asked, false);
  });

  it("records a refused call the way any other deny is recorded", async () => {
    const events: EventInsert[] = [];
    const registry = createCommandRegistry([
      askable({ precheck: () => Promise.resolve("this run cannot start: no branch") }),
    ]);
    const result = await invokeCommandWithEvent(registry, writeCall(), {
      sessionId: "01TESTSESSION00000000000000",
      traceId: "0123456789abcdef0123456789abcdef",
      eventId: "01TESTEVENT0000000000000000",
      spanId: "0123456789abcdef",
      writeEvent: (event) => {
        events.push(event);
      },
    });
    assert.strictEqual(events.length, 1, "one event, as for any refusal");
    assert.partialDeepStrictEqual(events[0], {
      event_type: "tool_call",
      action: "deny",
      resource: "command:write_file",
      authz_basis: "policy:deny:precheck",
      tool_name: "write_file",
      tool_is_error: true,
      tool_result: "this run cannot start: no branch",
      content: "write_file denied: this run cannot start: no branch",
    });
    // The model's copy and the durable copy agree here: the reason is ours.
    assert.strictEqual(
      (result as { recordedReason?: string }).recordedReason,
      "this run cannot start: no branch",
    );
  });

  it("does not run the precheck for a call the policy already denied", async () => {
    let checked = false;
    const registry = createCommandRegistry([
      askable({
        precheck: () => {
          checked = true;
          return Promise.resolve(null);
        },
      }),
    ]);
    const result = await invokeCommand(
      registry,
      call({ path: "x", extra: 1 }, { commandId: "write_file" }),
      () => Promise.resolve({ decision: "approve" }),
    );
    assert.strictEqual(result.authzBasis, "policy:deny:invalid-arguments");
    assert.strictEqual(checked, false, "a denied call needs no precheck");
  });

  it("a command with no precheck behaves exactly as it did", async () => {
    let asked = false;
    const registry = createCommandRegistry([askable()]);
    const result = await invokeCommand(registry, writeCall(), () => {
      asked = true;
      return Promise.resolve({ decision: "approve" });
    });
    assert.deepStrictEqual(result, {
      decision: "allow",
      authzBasis: "policy:allow:operator-approved",
      isError: false,
      result: "ran",
    });
    assert.strictEqual(asked, true);
  });
});

describe("invokeCommand", () => {
  it("executes an allowed command and returns its authz basis", async () => {
    const registry = createCommandRegistry([readCommand()]);

    assert.deepStrictEqual(await invokeCommand(registry, call()), {
      decision: "allow",
      authzBasis: "policy:allow:read-only-local",
      isError: false,
      result: "read project_dyfj",
    });
  });

  it("does not execute denied commands", async () => {
    let executed = false;
    const registry = createCommandRegistry([
      readCommand({
        executor: () => {
          executed = true;
          return Promise.resolve("should not happen");
        },
      }),
    ]);

    const result = await invokeCommand(registry, call({ slug: "../secret" }));

    assert.partialDeepStrictEqual(result, {
      decision: "deny",
      isError: true,
      authzBasis: "policy:deny:invalid-arguments",
    });
    assert.strictEqual(executed, false);
  });

  it("a denied call carries a plan, and is still refused for the same reason", async () => {
    // The decision a later change records exists on the denied path too, so the
    // plan is attached there as well. Attaching it must add no read the inline
    // flow did not make: a deny stands on the policy's verdict, so the planner
    // reads no session registry and no scoping declaration for one (the
    // planner's own case pins that it reads no argument value either - the
    // durable failure reason below is the pre-existing redaction path, which
    // does read the call's arguments). The refusal, its basis and the fact that
    // the executor never runs are unchanged.
    let executed = false;
    const denied = readCommand({
      permission: { effects: [], defaultDecision: "deny", resources: [] },
      executor: () => {
        executed = true;
        return Promise.resolve("should not happen");
      },
    });
    Object.defineProperty(denied, "grantArguments", {
      enumerable: true,
      configurable: true,
      get: () => {
        throw new Error("the scoping declaration was read");
      },
    });
    const registry = createCommandRegistry([denied]);
    const consulted: string[] = [];
    const context: {
      readonly sessionGrants: SessionGrants;
    } = {
      get sessionGrants(): SessionGrants {
        consulted.push("registry");
        throw new Error("the session registry was read");
      },
    };

    const result = await invokeCommand(
      registry,
      call({ slug: "project_dyfj" }),
      () => Promise.resolve({ decision: "approve" }),
      context,
    );

    assert.partialDeepStrictEqual(result, {
      decision: "deny",
      authzBasis: "policy:deny:default",
      isError: true,
    });
    assert.equal(executed, false, "the executor never runs");
    assert.deepEqual(consulted, [], "the registry is never read");
  });
});

describe("buildCommandToolCallEventPayload", () => {
  it("builds a successful tool_call event from a command result", () => {
    const payload = buildCommandToolCallEventPayload(
      call(),
      {
        decision: "allow",
        authzBasis: "policy:allow:read-only-local",
        isError: false,
        result: "# Project DYFJ",
      },
      {
        eventId: "01TESTEVENT0000000000000000",
        sessionId: "01TESTSESSION00000000000000",
        traceId: "0123456789abcdef0123456789abcdef",
        spanId: "0123456789abcdef",
        parentSpanId: "fedcba9876543210",
        durationMs: 12,
      },
    );

    assert.partialDeepStrictEqual(payload, {
      event_id: "01TESTEVENT0000000000000000",
      session_id: "01TESTSESSION00000000000000",
      event_type: "tool_call",
      trace_id: "0123456789abcdef0123456789abcdef",
      span_id: "0123456789abcdef",
      parent_span_id: "fedcba9876543210",
      principal_id: "operator",
      principal_type: "human",
      action: "invoke",
      resource: "command:memory.read",
      authz_basis: "policy:allow:read-only-local",
      tool_name: "memory.read",
      tool_call_id: "call-123",
      tool_arguments: JSON.stringify({ slug: "project_dyfj" }),
      tool_result: "# Project DYFJ",
      tool_is_error: false,
      content: "memory.read allowed",
      duration_ms: 12,
    });
  });

  it("builds a denied tool_call event without command execution", () => {
    const payload = buildCommandToolCallEventPayload(
      call({ slug: "../secret" }),
      {
        decision: "deny",
        authzBasis: "policy:deny:invalid-arguments",
        isError: true,
        reason: "slug does not match required pattern",
      },
      {
        eventId: "01TESTEVENT0000000000000000",
        sessionId: "01TESTSESSION00000000000000",
        traceId: "0123456789abcdef0123456789abcdef",
        spanId: "0123456789abcdef",
      },
    );

    assert.partialDeepStrictEqual(payload, {
      action: "deny",
      authz_basis: "policy:deny:invalid-arguments",
      tool_is_error: true,
      tool_result: "slug does not match required pattern",
      content: "memory.read denied: slug does not match required pattern",
    });
  });
});

describe("invokeCommandWithEvent", () => {
  it("executes memory.read and writes one success event", async () => {
    const events: EventInsert[] = [];
    const registry = buildToolCatalog({
      readMemory: (slug) => Promise.resolve(`# ${slug}`),
    }, {});

    const result = await invokeCommandWithEvent(registry, call(), {
      sessionId: "01TESTSESSION00000000000000",
      traceId: "0123456789abcdef0123456789abcdef",
      eventId: "01TESTEVENT0000000000000000",
      spanId: "0123456789abcdef",
      writeEvent: (event) => {
        events.push(event);
      },
    });

    assert.partialDeepStrictEqual(result, {
      decision: "allow",
      isError: false,
      result: "# project_dyfj",
    });
    assert.deepStrictEqual(events.length, 1);
    assert.partialDeepStrictEqual(events[0], {
      event_type: "tool_call",
      action: "invoke",
      tool_name: "memory.read",
      tool_is_error: false,
    });
  });

  it("writes a denial event when memory.read arguments are invalid", async () => {
    let executed = false;
    const events: EventInsert[] = [];
    const registry = buildToolCatalog({
      readMemory: () => {
        executed = true;
        return Promise.resolve("should not happen");
      },
    }, {});

    const result = await invokeCommandWithEvent(
      registry,
      call({ slug: "../secret" }),
      {
        sessionId: "01TESTSESSION00000000000000",
        traceId: "0123456789abcdef0123456789abcdef",
        eventId: "01TESTEVENT0000000000000000",
        spanId: "0123456789abcdef",
        writeEvent: (event) => {
          events.push(event);
        },
      },
    );

    assert.partialDeepStrictEqual(result, {
      decision: "deny",
      isError: true,
    });
    assert.strictEqual(executed, false);
    assert.partialDeepStrictEqual(events[0], {
      event_type: "tool_call",
      action: "deny",
      tool_name: "memory.read",
      tool_is_error: true,
    });
  });
});

// ── Event-copy size cap (tool-result overflow containment) ─────────────────────────────────────────────
//
// events.tool_result is a Dolt/MySQL TEXT column: 65,535 bytes. A tool result
// can run right up to the model-facing 64KB cap (builtin/file-read.ts), which
// overflows the column once bytes (not chars) are counted. The event copy
// must be capped independently of, and well below, the model-facing value.
const DOLT_TEXT_COLUMN_MAX_BYTES = 65_535;

describe("truncateForEventColumn", () => {
  it("leaves a short string unchanged", () => {
    assert.strictEqual(truncateForEventColumn("hello", 100), "hello");
  });

  it("caps an over-limit string and appends a marker with the original byte size", () => {
    const original = "x".repeat(100_000);
    const truncated = truncateForEventColumn(original, 60_000);
    // The contract is output <= maxBytes INCLUDING the marker, not merely
    // under the (much larger) Dolt column limit — a marker appended after an
    // exact-maxBytes slice can itself push the total past maxBytes.
    assert.ok(
      (new TextEncoder().encode(truncated).byteLength) <= 60_000,
      `expected new TextEncoder().encode(truncated).byteLength <= 60_000`,
    );
    assert.ok(
      truncated.includes("event-truncated"),
      `expected ${JSON.stringify(truncated)} to include "event-truncated"`,
    );
    assert.ok(
      truncated.includes("100000 bytes"),
      `expected ${JSON.stringify(truncated)} to include "100000 bytes"`,
    );
  });

  // Each "é" is 2 UTF-8 bytes; an odd byte cap forces the cut to land mid
  // character. Asserting only "< the 65,535 Dolt column limit" would pass
  // even for a regressed CHARACTER-based `text.slice(0, maxBytes)` — 12,345
  // "é" chars is 24,690 bytes, still comfortably under 65,535. Pin the actual
  // contract instead: output <= the maxBytes argument itself, and a clean
  // decode (no U+FFFD replacement chars), which only a byte-safe boundary cut
  // guarantees.
  it("cuts on a byte boundary without crashing on multibyte characters", () => {
    const original = "é".repeat(50_000);
    const maxBytes = 12_345;
    // Must not throw on a mid-character cut.
    truncateForEventColumn(original, maxBytes);
    const truncated = truncateForEventColumn(original, maxBytes);
    assert.ok(
      (new TextEncoder().encode(truncated).byteLength) <= maxBytes,
      `expected new TextEncoder().encode(truncated).byteLength <= ${maxBytes}`,
    );
    assert.ok(!truncated.includes("�"));
  });

  it("a limit smaller than the marker still yields output within the limit", () => {
    // The <= maxBytes contract must hold for EVERY input, not just the
    // production column budget: when the marker alone exceeds maxBytes, the
    // function degrades to a byte-safe slice of the marker rather than
    // returning a marker larger than the promised cap.
    const truncated = truncateForEventColumn("x".repeat(1000), 10);
    assert.ok(
      (new TextEncoder().encode(truncated).byteLength) <= 10,
      `expected new TextEncoder().encode(truncated).byteLength <= 10`,
    );
    assert.ok(!truncated.includes("�"));
  });

  it("reserves room for the marker itself, even when that leaves a mid-character excerpt boundary", () => {
    // maxBytes (100) comfortably exceeds the marker's own size (~50 bytes)
    // but not by much, so the excerpt budget after reserving the marker is
    // small enough that an odd remainder still forces a mid-character cut.
    const truncated = truncateForEventColumn("é".repeat(200), 100);
    assert.ok(
      (new TextEncoder().encode(truncated).byteLength) <= 100,
      `expected new TextEncoder().encode(truncated).byteLength <= 100`,
    );
    assert.ok(!truncated.includes("�"));
    assert.ok(
      truncated.includes("event-truncated"),
      `expected ${JSON.stringify(truncated)} to include "event-truncated"`,
    );
  });
});

describe("buildCommandToolCallEventPayload — event copy size cap", () => {
  it("caps a maximally-truncated read_file-sized result below the TEXT column limit", () => {
    // Mirrors builtin/file-access.ts's DEFAULT_MAX_BYTES (64 * 1024 encoded bytes) plus its
    // own truncation suffix — the exact shape that overflowed the column in
    // the original tool-result overflow defect.
    const modelFacingResult = "a".repeat(64 * 1024) +
      "\n\n[truncated at 65536 bytes]";
    const payload = buildCommandToolCallEventPayload(
      call({ path: "workbench.ts" }, { commandId: "read_file" }),
      {
        decision: "allow",
        authzBasis: "policy:allow:read-only-local",
        isError: false,
        result: modelFacingResult,
      },
      {
        eventId: "01TESTEVENT0000000000000000",
        sessionId: "01TESTSESSION00000000000000",
        traceId: "0123456789abcdef0123456789abcdef",
        spanId: "0123456789abcdef",
        durationMs: 5,
      },
    );

    const toolResult = payload.tool_result as string;
    assert.ok(
      (new TextEncoder().encode(toolResult).byteLength) <=
        EVENT_RESULT_MAX_BYTES,
      `expected new TextEncoder().encode(toolResult).byteLength <= ${EVENT_RESULT_MAX_BYTES}`,
    );
    assert.ok(
      toolResult.includes("event-truncated"),
      `expected ${JSON.stringify(toolResult)} to include "event-truncated"`,
    );
    // The marker records the true (uncapped) size in UTF-8 BYTES — assert in
    // the same unit, not string .length (UTF-16 code units), which only
    // coincides for an all-ASCII fixture and would let a unit regression
    // slip through unnoticed.
    assert.ok(
      toolResult.includes(
        `${new TextEncoder().encode(modelFacingResult).byteLength} bytes`,
      ),
      `expected ${
        JSON.stringify(toolResult)
      } to include \`\${new TextEncoder().encode(modelFacingResult).byteLength} bytes\``,
    );
  });

  it("a result well under the cap is recorded verbatim (no marker, no data loss)", () => {
    const payload = buildCommandToolCallEventPayload(
      call({ path: "small.txt" }, { commandId: "read_file" }),
      {
        decision: "allow",
        authzBasis: "policy:allow:read-only-local",
        isError: false,
        result: "small file contents",
      },
      {
        eventId: "01TESTEVENT0000000000000000",
        sessionId: "01TESTSESSION00000000000000",
        traceId: "0123456789abcdef0123456789abcdef",
        spanId: "0123456789abcdef",
      },
    );
    assert.strictEqual(payload.tool_result, "small file contents");
  });
});

// ── read_file end-to-end containment (tool-result overflow acceptance test 1) ─────────────
//
// A real ≥64KB fixture through the real read_file executor and the real
// invokeCommandWithEvent: the call must resolve (not throw), the persisted
// event's tool_result must fit the Dolt TEXT column, and the model-facing
// result — what actually goes back on the transcript — must be untouched by
// this change (builtin/file-read.ts's own truncation behavior is a non-goal here).
describe("read_file → tool_call event containment", () => {
  let root: string;

  before(async () => {
    root = await mkdtemp(join(tmpdir(), "tmp-"));
    // One character over the model-facing 64KB cap so builtin/file-read.ts's own
    // truncation kicks in — the exact receipted trigger shape.
    await writeFile(`${root}/big.txt`, "a".repeat(64 * 1024 + 500));
  });

  after(async () => {
    if (root) await rm(root, { recursive: true });
  });

  it("completes without throwing and records a capped event with a full-size marker", async () => {
    const registry = buildToolCatalog({ rootAnchors: new RootAnchors() }, {
      workspaceRoot: root,
    });
    const events: EventInsert[] = [];

    const result = await invokeCommandWithEvent(
      registry,
      call({ path: "big.txt" }, { commandId: "read_file" }),
      {
        sessionId: "01TESTSESSION00000000000000",
        traceId: "0123456789abcdef0123456789abcdef",
        eventId: "01TESTEVENT0000000000000000",
        spanId: "0123456789abcdef",
        writeEvent: (event) => {
          events.push(event);
        },
      },
    );

    // The model-facing result keeps builtin/file-read.ts's own 64KB byte cap —
    // unchanged by this fix (non-goal).
    assert.strictEqual(result.isError, false);
    if (!("result" in result)) throw new Error("expected an allowed result");
    assert.ok(
      (result.result as string).includes("[truncated at 65536 bytes]"),
      `expected result.result as string to include "[truncated at 65536 bytes]"`,
    );
    const modelFacingBytes = new TextEncoder().encode(result.result as string)
      .byteLength;
    assert.ok(
      modelFacingBytes > DOLT_TEXT_COLUMN_MAX_BYTES,
      `expected ${modelFacingBytes} > ${DOLT_TEXT_COLUMN_MAX_BYTES}`,
    );

    // The event copy is capped well below the column limit, independently of
    // the model-facing value, with a marker recording the true size.
    assert.deepStrictEqual(events.length, 1);
    const toolResult = events[0].tool_result as string;
    assert.ok(
      (new TextEncoder().encode(toolResult).byteLength) <=
        EVENT_RESULT_MAX_BYTES,
      `expected new TextEncoder().encode(toolResult).byteLength <= ${EVENT_RESULT_MAX_BYTES}`,
    );
    assert.ok(
      toolResult.includes("event-truncated"),
      `expected ${JSON.stringify(toolResult)} to include "event-truncated"`,
    );
  });
});

describe("a failed call's event never carries a redacted argument or a credential", () => {
  const body = "a private document body";
  const token = `sk-${"q".repeat(32)}`;
  const command = {
    id: "write_note",
    inputSchema: {
      type: "object",
      properties: { content: { type: "string", redact: true } },
    },
  } as unknown as CommandDefinition;
  const call: CommandCall = {
    commandId: "write_note",
    callId: "c1",
    caller: { principalId: "workbench", principalType: "agent" },
    arguments: { content: body },
  };
  const context = { sessionId: "s1", traceId: "4bf92f3577b34da6a3ce929d0e0e4736" };
  for (
    const result of [
      {
        decision: "allow" as const,
        authzBasis: "test",
        isError: true as const,
        reason: `rejected: ${body} with ${token}`,
      },
      {
        decision: "deny" as const,
        authzBasis: "test",
        isError: true as const,
        reason: `refused: ${body} with ${token}`,
      },
    ]
  ) {
    it(`on the ${result.decision} branch, in every column`, () => {
      const event = buildCommandToolCallEventPayload(call, result, context, command);
      const columns = JSON.stringify(event);
      assert.ok(!columns.includes(body), columns);
      assert.ok(!columns.includes("qqqq"), columns);
      assert.match(String(event.content), /text withheld: it echoes argument content/);
    });
  }
});
