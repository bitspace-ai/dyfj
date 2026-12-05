import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkbenchSessionEvent } from "../../contract/mod.ts";
import { REDACTED } from "../../tools/mod.ts";
import { RpcErrorCode } from "../../transport/mod.ts";
import { callRpc, rpcFailure } from "../../../testing/builders/rpc.ts";
import { buildWorkersHandlers, type WorkersHandlerDeps } from "./workers.ts";

function event(
  overrides: Partial<WorkbenchSessionEvent>,
): WorkbenchSessionEvent {
  return {
    eventId: "01TESTEVENT000000000000000",
    eventType: "tool_call",
    traceId: "trace-1",
    spanId: "span-1",
    parentSpanId: null,
    traceFlags: null,
    traceState: null,
    spanKind: null,
    parentIsRemote: null,
    principalId: "workbench",
    modelId: null,
    provider: null,
    api: null,
    content: null,
    stopReason: null,
    tokensInput: null,
    tokensOutput: null,
    tokensCacheRead: null,
    tokensCacheWrite: null,
    costTotal: null,
    costBasis: null,
    durationMs: null,
    providerCallOrder: null,
    providerCallPurpose: null,
    providerErrorClass: null,
    unparsedToolCallCount: null,
    unparsedToolCallCountIsLowerBound: null,
    runnerKind: null,
    runnerProfile: null,
    runnerProtocol: null,
    runnerProtocolVersion: null,
    runnerStopReason: null,
    runnerExternalSessionId: null,
    runnerAgentName: null,
    runnerAgentVersion: null,
    runnerTransport: null,
    runnerAccessRoute: null,
    runnerCostBasis: null,
    runnerWorkspace: null,
    runnerCapabilities: null,
    runnerEvidenceScope: null,
    runnerRouteSource: null,
    runnerAuthType: null,
    permissionVerdict: null,
    toolName: null,
    toolCallId: null,
    toolArguments: null,
    toolResult: null,
    toolIsError: null,
    createdAt: "2026-12-05T00:00:00.000Z",
    ...overrides,
  };
}

function makeHandlers(deps: Partial<WorkersHandlerDeps> = {}) {
  return buildWorkersHandlers({
    listChildren: () => [],
    fetchSessionEvents: () => Promise.resolve([]),
    ...deps,
  });
}

test("workers/list rejects missing or oversized sessionId", async () => {
  const handlers = makeHandlers();
  for (const params of [{}, { sessionId: "" }, { sessionId: "x".repeat(129) }, { sessionId: 42 }]) {
    const err = await rpcFailure(handlers, "workers/list", params);
    assert.strictEqual(err.code, RpcErrorCode.invalidParams);
  }
});

test("workers/list projects bounded sanitized activity using only allowlisted locator keys", async () => {
  const seenParentIds: string[] = [];
  const children = [
    {
      label: "alpha",
      sessionId: "01CHILD000000000000000000A",
      state: "awaiting_approval" as const,
      model: "claude-sonnet-5-5",
      route: "native" as const,
      effort: "medium",
      pendingApprovals: 1,
      released: false,
    },
    {
      label: "beta",
      sessionId: "01CHILD000000000000000000B",
      state: "running" as const,
      model: "deepseek/deepseek-v4.1-flash-1017",
      route: "native" as const,
      effort: "low",
      pendingApprovals: 0,
      released: false,
    },
  ];
  const eventsByChild = new Map<string, WorkbenchSessionEvent[]>([
    [
      "01CHILD000000000000000000A",
      [
        event({
          eventId: "E1",
          eventType: "tool_call",
          toolName: "write_file",
          // Key order puts content before path; content must never appear.
          toolArguments: { content: "TOP_SECRET_FILE_BODY", path: "src/a.ts\u001b[31m" },
          toolResult: "secret-file-body-must-not-appear",
          toolIsError: false,
        }),
        event({
          eventId: "E2",
          eventType: "tool_call",
          toolName: "bash",
          // Command bodies are not in the locator allowlist, so only tool name appears.
          toolArguments: { command: "echo SECRET_CMD_ARG" },
          toolResult: "huge-output-must-not-appear",
          toolIsError: true,
        }),
        event({
          eventId: "E2b",
          eventType: "tool_call",
          toolName: "read_file",
          toolArguments: { path: REDACTED },
          toolIsError: false,
        }),
        event({
          eventId: "E3",
          eventType: "approval_parked",
          content: '{"commandId":"write_file","arguments":{"content":"TOP-SECRET-PROMPT-CONTENT"}}',
        }),
      ],
    ],
    [
      "01CHILD000000000000000000B",
      [
        event({ eventId: "E4", eventType: "tool_call", toolName: "read_file", toolArguments: { path: "1.ts" }, toolIsError: false }),
        event({ eventId: "E5", eventType: "tool_call", toolName: "read_file", toolArguments: { path: "2.ts" }, toolIsError: false }),
        event({ eventId: "E6", eventType: "tool_call", toolName: "read_file", toolArguments: { path: "3.ts" }, toolIsError: false }),
        event({ eventId: "E7", eventType: "tool_call", toolName: "edit_file", toolArguments: { path: "4.ts" }, toolIsError: false }),
      ],
    ],
  ]);

  const handlers = makeHandlers({
    listChildren: (parentId) => {
      seenParentIds.push(parentId);
      return parentId === "01COORD0000000000000000001" ? children : [];
    },
    fetchSessionEvents: ({ sessionId, order }) => {
      const list = eventsByChild.get(sessionId) ?? [];
      return Promise.resolve(order === "desc" ? [...list].reverse() : list);
    },
  });

  const own = await callRpc(handlers, "workers/list", {
    sessionId: "01COORD0000000000000000001",
  }) as { workers: Array<Record<string, unknown>> };
  assert.deepStrictEqual(seenParentIds, ["01COORD0000000000000000001"]);
  assert.strictEqual(own.workers.length, 2);
  assert.deepStrictEqual(own.workers[0], {
    label: "alpha",
    sessionId: "01CHILD000000000000000000A",
    state: "awaiting_approval",
    model: "claude-sonnet-5-5",
    route: "native",
    effort: "medium",
    pendingApprovals: 1,
    released: false,
    recentActivity: ["✓ write_file src/a.ts", "✗ bash", "✓ read_file"],
  });
  assert.deepStrictEqual(own.workers[1], {
    label: "beta",
    sessionId: "01CHILD000000000000000000B",
    state: "running",
    model: "deepseek/deepseek-v4.1-flash-1017",
    route: "native",
    effort: "low",
    pendingApprovals: 0,
    released: false,
    recentActivity: ["✓ read_file 2.ts", "✓ read_file 3.ts", "✓ edit_file 4.ts"],
  });
  const wire = JSON.stringify(own);
  assert.ok(!wire.includes("TOP-SECRET-PROMPT-CONTENT"), "approval_parked must never leak");
  assert.ok(!wire.includes("TOP_SECRET_FILE_BODY"), "write_file content must never leak");
  assert.ok(!wire.includes("SECRET_CMD_ARG"), "bash command must never leak");
  assert.ok(!wire.includes("secret-file-body-must-not-appear"), "toolResult must never leak");
  assert.ok(!wire.includes(REDACTED), "redacted sentinel must be skipped");
});

test("workers/list bounds concurrent and total event queries for sessions with many children", async () => {
  let inFlight = 0;
  let peakInFlight = 0;
  let totalFetches = 0;
  const many = Array.from({ length: 24 }, (_, i) => ({
    label: `w-${i}`,
    sessionId: `01CHILD0000000000000000${String(i).padStart(2, "0")}`,
    state: i === 0 ? ("awaiting_approval" as const) : ("idle" as const),
    model: "local-x",
    route: "native" as const,
    effort: null,
    pendingApprovals: i === 0 ? 1 : 0,
    released: i !== 0,
  }));
  const handlers = makeHandlers({
    listChildren: () => many,
    fetchSessionEvents: async () => {
      totalFetches += 1;
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return [event({ eventType: "model_response" })];
    },
  });
  const result = await callRpc(handlers, "workers/list", {
    sessionId: "01COORD0000000000000000001",
  }) as { workers: Array<{ label: string; recentActivity: string[] }> };
  assert.strictEqual(result.workers.length, 24);
  assert.ok(peakInFlight <= 4, `expected concurrency <= 4, got ${peakInFlight}`);
  assert.strictEqual(totalFetches, 16, "total event queries must be capped");
  assert.deepStrictEqual(result.workers[0]!.recentActivity, ["responded"]);
});

test("workers/list degrades gracefully when event lookup fails for one child", async () => {
  const handlers = makeHandlers({
    listChildren: () => [{
      label: "alpha",
      sessionId: "01CHILD000000000000000000A",
      state: "idle",
      model: "local-x",
      route: "native",
      effort: null,
      pendingApprovals: 0,
      released: false,
    }],
    fetchSessionEvents: () => Promise.reject(new Error("store busy")),
  });
  const result = await callRpc(handlers, "workers/list", {
    sessionId: "01COORD0000000000000000001",
  }) as { workers: Array<{ recentActivity: string[] }> };
  assert.strictEqual(result.workers.length, 1);
  assert.deepStrictEqual(result.workers[0]!.recentActivity, []);
});
