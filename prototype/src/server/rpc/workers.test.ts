import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkbenchSessionEvent } from "../../contract/mod.ts";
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

test("workers/list returns only the coordinator's children with bounded sanitized activity and no prompt text", async () => {
  const byCoordinator = new Map<string, ReturnType<WorkersHandlerDeps["listChildren"]>>([
    [
      "01COORD0000000000000000001",
      [
        {
          label: "alpha",
          sessionId: "01CHILD000000000000000000A",
          state: "awaiting_approval",
          model: "claude-sonnet-5-5",
          route: "native",
          effort: "medium",
          pendingApprovals: 1,
          released: false,
        },
        {
          label: "beta",
          sessionId: "01CHILD000000000000000000B",
          state: "running",
          model: "deepseek/deepseek-v4.1-flash-1017",
          route: "native",
          effort: "low",
          pendingApprovals: 0,
          released: false,
        },
      ],
    ],
  ]);
  const eventsByChild = new Map<string, WorkbenchSessionEvent[]>([
    [
      "01CHILD000000000000000000A",
      [
        event({
          eventId: "E1",
          eventType: "tool_call",
          toolName: "read_file",
          toolArguments: { path: "src/a.ts" },
          toolResult: "secret-file-body-must-not-appear",
          toolIsError: false,
        }),
        event({
          eventId: "E2",
          eventType: "tool_call",
          toolName: "bash",
          toolArguments: { command: "npm test\u001b[31m" },
          toolResult: "huge-output-must-not-appear",
          toolIsError: true,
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
    listChildren: (parentId) => byCoordinator.get(parentId) ?? [],
    fetchSessionEvents: ({ sessionId, order }) => {
      const list = eventsByChild.get(sessionId) ?? [];
      return Promise.resolve(order === "desc" ? [...list].reverse() : list);
    },
  });

  const own = await callRpc(handlers, "workers/list", {
    sessionId: "01COORD0000000000000000001",
  }) as { workers: Array<Record<string, unknown>> };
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
    recentActivity: ["✓ read_file src/a.ts", "✗ bash npm test"],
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
  assert.ok(!wire.includes("secret-file-body-must-not-appear"), "toolResult must never leak");

  // Strict lineage isolation: another session sees no workers.
  const other = await callRpc(handlers, "workers/list", {
    sessionId: "01COORD0000000000000000002",
  }) as { workers: unknown[] };
  assert.deepStrictEqual(other.workers, []);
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
