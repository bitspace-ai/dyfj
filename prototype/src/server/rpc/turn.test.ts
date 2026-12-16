import assert from "node:assert/strict";
import { test } from "node:test";
import type { AcpExecutionProfile } from "../../acp-client.ts";
import { AcpSessionHandleMap } from "../../acp-session-map.ts";
import { DomainError, type TurnStreamFrame } from "../../contract/mod.ts";
import {
  SessionOwners,
  type TurnRuntime,
  type WorkbenchRuntimeInput,
  type WorkbenchRuntimeResult,
} from "../../engine/mod.ts";
import type { CommandDefinition } from "../../tools/mod.ts";
import { type RpcContext, RpcErrorCode } from "../../transport/mod.ts";
import { callRpc, rpcFailure } from "../../../testing/builders/rpc.ts";
import { MapEnv } from "../../../testing/fakes/map-env.ts";
import {
  buildTurnHandlers,
  createSessionEventHub,
  type TurnHandlerDeps,
} from "./turn.ts";

// The runtime fakes return receipt-shaped stubs, not full results.
const result = (value: unknown) => value as WorkbenchRuntimeResult;

function handlers(
  runRuntime: TurnRuntime,
  overrides: Partial<TurnHandlerDeps> = {},
) {
  return buildTurnHandlers({
    owners: new SessionOwners(),
    runRuntime,
    fetchSessionEvents: () => Promise.resolve([]),
    env: new MapEnv(),
    ...overrides,
  });
}

/**
 * A connected client: records `stream` notifications in order and answers
 * `approval` requests with `approval`. Without it, an approval request fails
 * as it does for a client that registered no approval handler.
 */
function client(
  approval?: (request: unknown) => unknown,
): RpcContext & { streamed: unknown[]; asked: unknown[] } {
  const streamed: unknown[] = [];
  const asked: unknown[] = [];
  return {
    streamed,
    asked,
    notify: (method, params) => {
      assert.deepStrictEqual(method, "stream");
      streamed.push(params);
      return Promise.resolve();
    },
    request: (method, params) => {
      assert.deepStrictEqual(method, "approval");
      asked.push(params);
      return approval === undefined
        ? Promise.reject(new Error("method not found: approval"))
        : Promise.resolve(approval(params));
    },
  };
}

const noApprover = (): RpcContext => ({
  notify: () => Promise.resolve(),
  request: () => Promise.reject(new Error("no peer approver")),
});

const externalReadCommand: CommandDefinition<string> = {
  id: "mcp.linear.get_issue",
  title: "External MCP: linear/get_issue",
  description: "Configured external MCP read.",
  inputSchema: { type: "object", additionalProperties: true },
  permission: {
    effects: ["read.external", "emit.event"],
    defaultDecision: "allow",
    resources: ["mcp:linear/get_issue"],
    network: "configured-external",
    filesystem: "none",
    cost: "none",
  },
  minimumClearance: "loopback",
  executor: () => "result",
};

// --- turn ---

test("turn streams deltas + events and returns the receipt", async () => {
  const runRuntime: TurnRuntime = (input) => {
    input.frames?.onTextDelta?.("hello ");
    input.frames?.onTextDelta?.("world");
    input.frames?.onRuntimeEvent?.(
      { kind: "tool-call", name: "noop" } as never,
    );
    return Promise.resolve(result({ receiptId: "r1" }));
  };
  const ctx = client();
  assert.deepStrictEqual(
    await callRpc(handlers(runRuntime), "turn", { prompt: "hi" }, ctx),
    {
      receiptId: "r1",
    },
  );
  // Stream frames carry the shared TurnStreamFrame union.
  assert.deepStrictEqual(ctx.streamed, [
    { t: "delta", text: "hello " },
    { t: "delta", text: "world" },
    { t: "event", event: { kind: "tool-call", name: "noop" } },
  ]);
});

test("turn threads the configured agent-step limit and returns the receipt field", async () => {
  let seenMaxToolSteps: number | undefined;
  const rpc = handlers((input) => {
    seenMaxToolSteps = input.maxToolSteps;
    return Promise.resolve(result({
      agent: { toolStepsUsed: 3, maxToolSteps: 7, limitReached: false },
    }));
  }, {
    engineConfig: {
      defaultCompanionModel: null,
      permissionLevel: "strict",
      approvePaidDefault: false,
      trustWorkspaceInstructions: false,
      defaultSessionBudgetUsd: 1,
      defaultPerCallBudgetUsd: 0.1,
      defaultDailyBudgetUsd: 25,
      defaultTurnBudgetUsd: 4,
      defaultRunawayStallUsd: 0.5,
      maxToolSteps: 7,
      maxToolStepsCeiling: 64,
    },
  });
  assert.deepStrictEqual(
    await callRpc(rpc, "turn", { prompt: "hi" }, client()),
    {
      agent: { toolStepsUsed: 3, maxToolSteps: 7, limitReached: false },
    },
  );
  assert.deepStrictEqual(seenMaxToolSteps, 7);
});

test("a turn's own tool-step limit overrides the configured one, up to the ceiling", async () => {
  const seen: (number | undefined)[] = [];
  const rpc = handlers((input) => {
    seen.push(input.maxToolSteps);
    return Promise.resolve(result({}));
  }, {
    engineConfig: {
      defaultCompanionModel: null,
      permissionLevel: "strict",
      approvePaidDefault: false,
      trustWorkspaceInstructions: false,
      defaultSessionBudgetUsd: 1,
      defaultPerCallBudgetUsd: 0.1,
      defaultDailyBudgetUsd: 25,
      defaultTurnBudgetUsd: 4,
      defaultRunawayStallUsd: 0.5,
      maxToolSteps: 7,
      maxToolStepsCeiling: 12,
    },
  });
  await callRpc(rpc, "turn", { prompt: "hi", maxToolSteps: 12 }, client());
  await assert.rejects(
    () => callRpc(rpc, "turn", { prompt: "hi", maxToolSteps: 13 }, client()),
    /maxToolSteps 13 is above the tool-step ceiling of 12/,
  );
  // The refused turn never reached the runtime.
  assert.deepStrictEqual(seen, [12]);
});

test("turn threads boot-discovered external MCP commands into the runtime", async () => {
  let received: unknown;
  const rpc = handlers((input) => {
    received = input.externalMcpCommands;
    return Promise.resolve(result({ receiptId: "r1" }));
  }, { externalMcpCommands: [externalReadCommand] });
  await rpc.turn({ prompt: "inspect issue" }, {
    notify: () => Promise.resolve(),
    request: () => Promise.reject(new Error("no approval expected")),
  });
  assert.deepStrictEqual(received, [externalReadCommand]);
});

test("a turn without a prompt -> invalidParams", async () => {
  const error = await rpcFailure(
    handlers(() => Promise.resolve(result({}))),
    "turn",
    {},
    client(),
  );
  assert.deepStrictEqual(error.code, RpcErrorCode.invalidParams);
});

test("a turn that fails on an error Workbench did not write says so, gives a next step, and logs the class and code", async () => {
  // The driver's own message never crosses the wire; the client used to get
  // `[Error, 29 bytes]` and nothing else, and the console the class alone.
  const foreign = Object.assign(new Error("Access denied for user 'root'"), {
    code: "ER_ACCESS_DENIED_ERROR",
    errno: 1045,
  });
  const logged: string[] = [];
  const restore = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  let error;
  try {
    error = await rpcFailure(
      handlers(() => Promise.reject(foreign)),
      "turn",
      { prompt: "hi" },
      client(),
    );
  } finally {
    console.error = restore;
  }
  assert.deepStrictEqual(error.code, RpcErrorCode.internalError);
  for (
    const expected of [
      "unclassified",
      "(Error, 29 bytes)",
      "runtime log",
      "dyfj status",
    ]
  ) {
    assert.ok(
      error.message.includes(expected),
      `expected ${JSON.stringify(error.message)} to include ${
        JSON.stringify(expected)
      }`,
    );
  }
  assert.ok(!error.message.includes("Access denied"), error.message);
  const line = logged.find((entry) => entry.startsWith("[turn-error]"));
  assert.ok(line !== undefined, logged.join("\n"));
  assert.ok(line.includes("code=ER_ACCESS_DENIED_ERROR"), line);
  assert.ok(line.includes("errno=1045"), line);
  // The log keeps the class-and-code discipline: no foreign message text.
  assert.ok(!line.includes("Access denied"), line);
});

test("a turn that fails on a DomainError passes its message through unchanged", async () => {
  const error = await rpcFailure(
    handlers(() =>
      Promise.reject(new DomainError("Budget exceeded: turn limit $4.00"))
    ),
    "turn",
    { prompt: "hi" },
    client(),
  );
  assert.deepStrictEqual(error.code, RpcErrorCode.internalError);
  assert.deepStrictEqual(error.message, "Budget exceeded: turn limit $4.00");
});

test("turn keeps the superseding-retry signal ordered between stale and replacement deltas", async () => {
  // The reset contract only works if the seam preserves emission order: a
  // consumer resets exactly at the signal, keeping everything after it.
  const supersede = {
    type: "supersedingRetryStarted",
    sessionId: "01UDSSESSION0000000000000000",
    modelSlug: "gemma4:e2b",
    reason: "context_overflow_recovery",
  };
  const runRuntime: TurnRuntime = async (input) => {
    input.frames?.onTextDelta?.("stale partial");
    await input.frames?.onRuntimeEvent?.(supersede as never);
    input.frames?.onTextDelta?.("replacement answer");
    return result({ receiptId: "r1" });
  };
  const ctx = client();
  await callRpc(handlers(runRuntime), "turn", { prompt: "hi" }, ctx);
  assert.deepStrictEqual(ctx.streamed, [
    { t: "delta", text: "stale partial" },
    { t: "event", event: supersede },
    { t: "delta", text: "replacement answer" },
  ]);
});

test("a rejected supersede notification prevents the replacement provider call", async () => {
  // The seam must not merely await a handler that discards the notification:
  // if the signal never reaches the client, the replacement text would be
  // glued onto the stale text the client still has rendered. The runtime here
  // mirrors the real one's fail-closed shape — await the signal, and only then
  // run the replacement call.
  const supersede = {
    type: "supersedingRetryStarted",
    sessionId: "01UDSSESSION0000000000000000",
    modelSlug: "gemma4:e2b",
    reason: "context_overflow_recovery",
  };
  let replacementProviderCalled = false;
  const runRuntime: TurnRuntime = async (input) => {
    input.frames?.onTextDelta?.("stale partial");
    await input.frames?.onRuntimeEvent?.(supersede as never);
    replacementProviderCalled = true;
    input.frames?.onTextDelta?.("replacement answer");
    return result({ receiptId: "r1" });
  };

  const sent: unknown[] = [];
  const ctx: RpcContext = {
    notify: (_method, params) => {
      const frame = params as TurnStreamFrame;
      if (frame.t === "event") {
        // The client's stream channel died between the stale and replacement
        // deltas — exactly when the reset signal must land.
        return Promise.reject(new Error("stream channel lost"));
      }
      sent.push(params);
      return Promise.resolve();
    },
    request: () => Promise.reject(new Error("no peer approver")),
  };

  await assert.rejects(
    async () => await handlers(runRuntime).turn({ prompt: "hi" }, ctx),
    (error: unknown) =>
      error instanceof Error && error.message.includes("unclassified") &&
      error.cause instanceof Error &&
      error.cause.message.includes("stream channel lost"),
  );
  assert.deepStrictEqual(replacementProviderCalled, false);
  assert.deepStrictEqual(sent, [{ t: "delta", text: "stale partial" }]);
});

test("a rejected unparsed-markup notification fails the turn", async () => {
  const warning = {
    type: "unparsedToolCallMarkupDetected",
    sessionId: "01UDSSESSION0000000000000000",
    count: 2,
    countIsLowerBound: false,
  };
  let completed = false;
  const runRuntime: TurnRuntime = async (input) => {
    await input.frames?.onRuntimeEvent?.(warning as never);
    completed = true;
    return result({ receiptId: "r1" });
  };
  const ctx: RpcContext = {
    notify: (_method, params) =>
      (params as TurnStreamFrame).t === "event"
        ? Promise.reject(new Error("stream channel lost"))
        : Promise.resolve(),
    request: () => Promise.reject(new Error("no peer approver")),
  };
  await assert.rejects(
    async () => await handlers(runRuntime).turn({ prompt: "hi" }, ctx),
    (error: unknown) =>
      error instanceof Error && error.message.includes("unclassified") &&
      error.cause instanceof Error &&
      error.cause.message.includes("stream channel lost"),
  );
  assert.deepStrictEqual(completed, false);
});

test("a rejected plain status notification does not abort the turn", async () => {
  // The asymmetry: safety signals are fail-closed. This plain status event's
  // failed send (client gone) must stay best-effort — swallowed, not
  // surfaced — so the turn runs to completion instead of failing on a dropped
  // notification, and no per-event rejection floods back to the runtime.
  let afterEventReached = false;
  const runRuntime: TurnRuntime = async (input) => {
    // A plain status event, not either fail-closed safety signal.
    await input.frames?.onRuntimeEvent?.({ type: "toolCallStarted" } as never);
    afterEventReached = true;
    return result({ receiptId: "r1" });
  };
  const ctx: RpcContext = {
    notify: (_method, params) =>
      (params as TurnStreamFrame).t === "event"
        ? Promise.reject(new Error("client gone"))
        : Promise.resolve(),
    request: () => Promise.reject(new Error("no peer approver")),
  };
  const warn = console.warn;
  const warnings: unknown[] = [];
  console.warn = (...args: unknown[]) => warnings.push(args);
  try {
    // Resolves (does not reject), and execution continued past the failed send.
    assert.deepStrictEqual(
      await handlers(runRuntime).turn({ prompt: "hi" }, ctx),
      {
        receiptId: "r1",
      },
    );
  } finally {
    console.warn = warn;
  }
  assert.ok(afterEventReached);
  assert.deepStrictEqual(warnings.length, 1);
});

// The security-critical property: UDS is the canonical loopback transport, so
// paid inference is available — but only with the explicit per-turn opt-in,
// decided by the shared turn core. Same gate as the HTTP loopback path.
const paidProbe: TurnRuntime = async (input) =>
  result({ verdict: await input.approver?.confirmPaidEscalation?.("test") });

test("loopback clearance: paid approved with the per-turn opt-in", async () => {
  assert.deepStrictEqual(
    await callRpc(handlers(paidProbe), "turn", {
      prompt: "hi",
      approvePaidInference: true,
    }, client()),
    { verdict: { decision: "approve" } },
  );
});

test("paid denied without the per-turn opt-in", async () => {
  const { verdict } = await callRpc(handlers(paidProbe), "turn", {
    prompt: "hi",
  }, client()) as { verdict: { decision: string } };
  assert.deepStrictEqual(verdict.decision, "deny");
});

test("loopback inherits approvePaidDefault when the request omits opt-in", async () => {
  const rpc = handlers(paidProbe, {
    engineConfig: {
      defaultCompanionModel: null,
      permissionLevel: "strict",
      approvePaidDefault: true,
      trustWorkspaceInstructions: false,
      defaultSessionBudgetUsd: 1,
      defaultPerCallBudgetUsd: 0.1,
      defaultDailyBudgetUsd: 25,
      defaultTurnBudgetUsd: 4,
      defaultRunawayStallUsd: 0.5,
      maxToolSteps: 32,
      maxToolStepsCeiling: 64,
    },
  });
  assert.deepStrictEqual(
    await callRpc(rpc, "turn", { prompt: "hi" }, client()),
    {
      verdict: { decision: "approve" },
    },
  );
});

test("turn applies a loopback budget override", async () => {
  const rpc = handlers((input) =>
    Promise.resolve(result({ sessionLimitUsd: input.sessionLimitUsd ?? null }))
  );
  assert.deepStrictEqual(
    await callRpc(rpc, "turn", {
      prompt: "hi",
      budget: { sessionLimitUsd: 5 },
    }, client()),
    { sessionLimitUsd: 5 },
  );
});

// --- turn/cancel and per-connection turns ---

test("turn/cancel aborts the matching active turn and is otherwise a no-op", async () => {
  const turnId = "123e4567-e89b-42d3-a456-426614174000";
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const runRuntime: TurnRuntime = (input) =>
    new Promise((resolve) => {
      markStarted();
      input.abortSignal?.addEventListener("abort", () => {
        resolve(result({ stopReason: "aborted", text: "partial" }));
      }, { once: true });
    });
  const ctx = noApprover();
  const rpc = handlers(runRuntime);
  const turn = rpc.turn({ prompt: "hi", turnId }, ctx);

  await started;
  assert.deepStrictEqual(await rpc["turn/cancel"]({ turnId }, noApprover()), {
    cancelled: false,
    reason: "no_active_turn",
  });
  assert.deepStrictEqual(await rpc["turn/cancel"]({ turnId }, ctx), {
    cancelled: true,
  });
  assert.partialDeepStrictEqual(await turn as Record<string, unknown>, {
    stopReason: "aborted",
    text: "partial",
  });
  assert.deepStrictEqual(await rpc["turn/cancel"]({ turnId }, ctx), {
    cancelled: false,
    reason: "no_active_turn",
  });
});

test("turn/cancel requires a UUID turn id", async () => {
  const error = await rpcFailure(
    handlers(() => Promise.resolve(result({}))),
    "turn/cancel",
    { turnId: "not-a-uuid" },
    client(),
  );
  assert.deepStrictEqual(error, {
    code: RpcErrorCode.invalidParams,
    message: "turnId must be a UUID",
  });
});

test("an approval arriving after acknowledged cancellation cannot start work", async () => {
  const turnId = "123e4567-e89b-42d3-a456-426614174000";
  let markApprovalRequested!: () => void;
  const approvalRequested = new Promise<void>((resolve) => {
    markApprovalRequested = resolve;
  });
  let resolveApproval!: (value: unknown) => void;
  const approvalResponse = new Promise<unknown>((resolve) => {
    resolveApproval = resolve;
  });
  let executorStarted = false;
  let runtimeCalls = 0;
  const runRuntime: TurnRuntime = async (input) => {
    runtimeCalls++;
    if (runtimeCalls > 1) return result({ text: "next turn" });
    let matchedSignalReason = false;
    try {
      const verdict = await input.approver?.confirmToolApproval?.({
        commandId: "write_file",
        callId: "c1",
        title: "Write File",
        arguments: { path: "notes.md" },
      });
      executorStarted = verdict?.decision === "approve";
    } catch (error) {
      matchedSignalReason = error === input.abortSignal?.reason;
    }
    return result({
      aborted: input.abortSignal?.aborted,
      matchedSignalReason,
    });
  };
  const ctx: RpcContext = {
    notify: () => Promise.resolve(),
    request: (_method, _params, signal) => {
      markApprovalRequested();
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(signal?.reason);
        signal?.addEventListener("abort", onAbort, { once: true });
        approvalResponse.then(resolve, reject).finally(() => {
          signal?.removeEventListener("abort", onAbort);
        });
      });
    },
  };
  const rpc = handlers(runRuntime);
  const turn = rpc.turn({ prompt: "edit notes", turnId }, ctx);

  await approvalRequested;
  assert.deepStrictEqual(await rpc["turn/cancel"]({ turnId }, ctx), {
    cancelled: true,
  });
  assert.partialDeepStrictEqual(await turn as Record<string, unknown>, {
    aborted: true,
    matchedSignalReason: true,
  });
  assert.deepStrictEqual(executorStarted, false);
  assert.partialDeepStrictEqual(
    await rpc.turn({ prompt: "next" }, ctx) as Record<string, unknown>,
    { text: "next turn" },
  );
  resolveApproval({ decision: "approve" });
});

test("turn/cancel declines after the runtime closes its cancellation window", async () => {
  const turnId = "123e4567-e89b-42d3-a456-426614174000";
  let markFinalizing!: () => void;
  const finalizing = new Promise<void>((resolve) => {
    markFinalizing = resolve;
  });
  let finish!: () => void;
  const finalized = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const runRuntime: TurnRuntime = async (input) => {
    input.cancellationWindow?.closeCancellation();
    markFinalizing();
    await finalized;
    return result({ stopReason: "stop", text: "done" });
  };
  const ctx = noApprover();
  const rpc = handlers(runRuntime);
  const turn = rpc.turn({ prompt: "hi", turnId }, ctx);

  await finalizing;
  assert.deepStrictEqual(await rpc["turn/cancel"]({ turnId }, ctx), {
    cancelled: false,
    reason: "no_active_turn",
  });
  finish();
  assert.partialDeepStrictEqual(await turn as Record<string, unknown>, {
    stopReason: "stop",
    text: "done",
  });
});

test("different connections may use the same active turn id", async () => {
  const turnId = "123e4567-e89b-42d3-a456-426614174000";
  let startedCount = 0;
  let markBothStarted!: () => void;
  const bothStarted = new Promise<void>((resolve) => {
    markBothStarted = resolve;
  });
  const runRuntime: TurnRuntime = (input) =>
    new Promise((resolve) => {
      startedCount++;
      if (startedCount === 2) markBothStarted();
      input.abortSignal?.addEventListener("abort", () => {
        resolve(result({ stopReason: "aborted", text: "" }));
      }, { once: true });
    });
  const firstContext = noApprover();
  const secondContext = noApprover();
  const rpc = handlers(runRuntime);
  const first = rpc.turn({ prompt: "first", turnId }, firstContext);
  const second = rpc.turn({ prompt: "second", turnId }, secondContext);

  await bothStarted;
  assert.deepStrictEqual(await rpc["turn/cancel"]({ turnId }, firstContext), {
    cancelled: true,
  });
  assert.deepStrictEqual(await rpc["turn/cancel"]({ turnId }, secondContext), {
    cancelled: true,
  });
  assert.partialDeepStrictEqual(await first as Record<string, unknown>, {
    stopReason: "aborted",
  });
  assert.partialDeepStrictEqual(await second as Record<string, unknown>, {
    stopReason: "aborted",
  });
});

test("one connection cannot accumulate concurrent active turns", async () => {
  const firstTurnId = "123e4567-e89b-42d3-a456-426614174000";
  const secondTurnId = "123e4567-e89b-42d3-a456-426614174001";
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const runRuntime: TurnRuntime = (input) =>
    new Promise((resolve) => {
      markStarted();
      input.abortSignal?.addEventListener("abort", () => {
        resolve(result({ stopReason: "aborted", text: "" }));
      }, { once: true });
    });
  const ctx = noApprover();
  const rpc = handlers(runRuntime);
  const first = rpc.turn({ prompt: "first", turnId: firstTurnId }, ctx);

  await started;
  assert.deepStrictEqual(
    await rpcFailure(
      rpc,
      "turn",
      { prompt: "second", turnId: secondTurnId },
      ctx,
    ),
    {
      code: RpcErrorCode.invalidParams,
      message: "connection already has an active turn",
    },
  );
  assert.deepStrictEqual(
    await rpc["turn/cancel"]({ turnId: firstTurnId }, ctx),
    {
      cancelled: true,
    },
  );
  assert.partialDeepStrictEqual(await first as Record<string, unknown>, {
    stopReason: "aborted",
  });
});

// --- the approval round trip ---

// A runtime that asks to approve one mutating tool and reports the verdict.
const toolApprovalProbe: TurnRuntime = async (input) =>
  result({
    verdict: await input.approver?.confirmToolApproval?.({
      commandId: "write_file",
      callId: "c1",
      title: "Write File",
      arguments: { path: "notes.md" },
    }),
  });

const acpPermissionProbe: TurnRuntime = async (input) =>
  result({
    selection: await input.approver?.confirmExternalAgentPermission?.({
      sessionId: "external-session",
      toolCallId: "permission-1",
      toolCall: {
        title: "Run shell command?",
        name: "terminal",
        kind: "execute\u001b[31mforged",
        inputSummary: "git status",
      },
      options: [{
        optionId: "allow-once-id",
        name: "Allow Once",
        kind: "allow_once",
      }, {
        optionId: "remember-command-id",
        name: "Always allow `git status`",
        kind: "allow_always",
      }, {
        optionId: "reject-id",
        name: "Reject",
        kind: "reject_once",
      }],
    }, input.abortSignal ?? new AbortController().signal),
  });

const emptyAllowOnlyPermissionProbe: TurnRuntime = async (input) =>
  result({
    selection: await input.approver?.confirmExternalAgentPermission?.({
      sessionId: "external-session",
      toolCallId: "permission-1",
      toolCall: {
        title: "Run shell command?",
        inputSummary: "git status",
      },
      options: [{
        optionId: "",
        name: "Allow Once",
        kind: "allow_once",
      }],
    }, input.abortSignal ?? new AbortController().signal),
  });

test("preserves the exact selected ACP option id across the duplex seam", async () => {
  const ctx = client(() => ({
    decision: "select",
    optionId: "remember-command-id",
  }));
  assert.partialDeepStrictEqual(
    await callRpc(handlers(acpPermissionProbe), "turn", {
      prompt: "run it",
    }, ctx) as Record<string, unknown>,
    { selection: { optionId: "remember-command-id", source: "operator" } },
  );
  assert.deepStrictEqual(ctx.asked.length, 1);
  const asked = ctx.asked[0] as {
    kind: string;
    arguments: Record<string, unknown>;
    options: Array<{ optionId: string; name: string }>;
  };
  assert.deepStrictEqual(asked.kind, "external_agent_permission");
  assert.deepStrictEqual(asked.arguments["ACP kind"], "(not supplied)");
  assert.ok(
    asked.options.some((option) =>
      option.optionId === "remember-command-id" &&
      option.name === "Always allow `git status`"
    ),
  );
});

test("a client policy denial selects the request rejection as policy", async () => {
  const ctx = client(() => ({
    decision: "deny",
    reason: "ACP permission selection unavailable",
  }));
  assert.partialDeepStrictEqual(
    await callRpc(handlers(acpPermissionProbe), "turn", {
      prompt: "run it",
    }, ctx) as Record<string, unknown>,
    { selection: { optionId: "reject-id", source: "policy" } },
  );
});

test("a missing ACP approver selects the request rejection", async () => {
  assert.partialDeepStrictEqual(
    await callRpc(handlers(acpPermissionProbe), "turn", {
      prompt: "run it",
    }, client()) as Record<string, unknown>,
    { selection: { optionId: "reject-id", source: "policy" } },
  );
});

test("a missing approver cannot select an empty allow id when rejection is absent", async () => {
  assert.partialDeepStrictEqual(
    await callRpc(handlers(emptyAllowOnlyPermissionProbe), "turn", {
      prompt: "run it",
    }, client()) as Record<string, unknown>,
    { selection: { optionId: null, source: "policy" } },
  );
});

test("server asks the client to approve a mutating tool mid-turn; approve flows back", async () => {
  const ctx = client(() => ({ decision: "approve" }));
  const { verdict } = await callRpc(handlers(toolApprovalProbe), "turn", {
    prompt: "edit notes",
  }, ctx) as { verdict: unknown };
  // A parsed answer is a person's, so it carries `source: "operator"`.
  assert.deepStrictEqual(verdict, {
    decision: "approve",
    source: "operator",
  });
  assert.partialDeepStrictEqual(ctx.asked[0] as Record<string, unknown>, {
    commandId: "write_file",
    arguments: { path: "notes.md" },
  });
});

test("a client denial flows back as a deny verdict", async () => {
  const { verdict } = await callRpc(handlers(toolApprovalProbe), "turn", {
    prompt: "edit notes",
  }, client(() => ({ decision: "deny", reason: "not now" }))) as {
    verdict: unknown;
  };
  assert.deepStrictEqual(verdict, {
    decision: "deny",
    reason: "not now",
    source: "operator",
  });
});

test("an interrupted approval aborts the server-side turn signal", async () => {
  const runRuntime: TurnRuntime = async (input) => {
    let matchedSignalReason = false;
    try {
      await input.approver?.confirmToolApproval?.({
        commandId: "write_file",
        callId: "c1",
        title: "Write File",
        arguments: { path: "notes.md" },
      });
    } catch (error) {
      matchedSignalReason = error === input.abortSignal?.reason;
    }
    return result({
      aborted: input.abortSignal?.aborted,
      matchedSignalReason,
    });
  };
  assert.partialDeepStrictEqual(
    await callRpc(handlers(runRuntime), "turn", {
      prompt: "edit notes",
    }, client(() => ({ decision: "abort" }))) as Record<string, unknown>,
    { aborted: true, matchedSignalReason: true },
  );
});

test("no client approver -> fail-closed deny", async () => {
  const { verdict } = await callRpc(handlers(toolApprovalProbe), "turn", {
    prompt: "edit notes",
  }, client()) as { verdict: { decision: string } };
  assert.deepStrictEqual(verdict.decision, "deny");
});

test("stream frames name the requested turn so late activity cannot describe a later turn", async () => {
  const turnId = "123e4567-e89b-42d3-a456-426614174000";
  const ctx = client();
  await callRpc(handlers(async (input) => {
    input.frames?.onTextDelta?.("reply");
    await input.frames?.onRuntimeEvent?.({ type: "turnCompleted", sessionId: "s", traceId: "t" });
    return result({ text: "reply" });
  }), "turn", { prompt: "hi", turnId }, ctx);
  assert.deepStrictEqual(ctx.streamed, [
    { t: "delta", text: "reply", turnId },
    { t: "event", event: { type: "turnCompleted", sessionId: "s", traceId: "t" }, turnId },
  ]);
});

const ONE_SHOT_PROFILE: AcpExecutionProfile = {
  slug: "fixture",
  command: "/usr/bin/true",
  args: [],
  environment: {},
  workspace: "/work",
  transport: "local_stdio",
  accessRoute: "local_sidecar",
  costBasis: "local_free",
};

/**
 * A runtime that parks a fake external-agent handle on `map` for the turn's
 * session, the way the composed runtime does, and counts how many handles
 * it creates.
 */
function sessionMapRuntime(map: AcpSessionHandleMap): {
  runRuntime: TurnRuntime;
  creates: () => number;
} {
  let creates = 0;
  const runRuntime: TurnRuntime = async (input: WorkbenchRuntimeInput) => {
    const sessionId = input.sessionId ?? input.newSessionId ?? "missing";
    await map.runTurn({
      sessionId,
      workspace: "/work",
      profile: ONE_SHOT_PROFILE,
      prompt: "hi",
      create: () => {
        creates += 1;
        let closed = false;
        return Promise.resolve({
          get isAlive() {
            return !closed;
          },
          durableSessionLoad: false,
          prompt: () =>
            Promise.resolve({
              text: "ok",
              stopReason: "stop" as const,
              capabilities: [],
              elapsedMs: 0,
            }),
          close: () => {
            closed = true;
            return Promise.resolve();
          },
        });
      },
    });
    return result({ sessionId, text: "ok" });
  };
  return { runRuntime, creates: () => creates };
}

test("twelve one-shot turns release their external-agent sessions", async () => {
  const map = new AcpSessionHandleMap({ capacity: 8, idleTtlMs: 60_000 });
  const runtime = sessionMapRuntime(map);
  const rpc = handlers(runtime.runRuntime, {
    releaseExternalAgentSession: (sessionId) => map.dropSession(sessionId),
  });
  try {
    for (let i = 0; i < 12; i++) {
      const receipt = await callRpc(rpc, "turn", {
        prompt: `shot ${i}`,
        releaseExternalAgentSession: true,
      }, client()) as { sessionId: string };
      assert.equal(typeof receipt.sessionId, "string");
      assert.equal(map.size, 0);
    }
    assert.equal(runtime.creates(), 12);
  } finally {
    await map.shutdown();
  }
});

test("an interactive turn keeps its idle external-agent session", async () => {
  const map = new AcpSessionHandleMap({ capacity: 8, idleTtlMs: 60_000 });
  const runtime = sessionMapRuntime(map);
  const rpc = handlers(runtime.runRuntime, {
    releaseExternalAgentSession: (sessionId) => map.dropSession(sessionId),
  });
  try {
    const first = await callRpc(rpc, "turn", { prompt: "stay" }, client()) as {
      sessionId: string;
    };
    assert.equal(map.size, 1);
    await callRpc(rpc, "turn", {
      prompt: "again",
      sessionId: first.sessionId,
    }, client());
    assert.equal(runtime.creates(), 1);
    assert.equal(map.size, 1);
  } finally {
    await map.shutdown();
  }
});

test("a failed one-shot turn still releases its external-agent session", async () => {
  const map = new AcpSessionHandleMap({ capacity: 1, idleTtlMs: 60_000 });
  const runtime = sessionMapRuntime(map);
  let failed = false;
  const failing: TurnRuntime = async (input) => {
    const receipt = await runtime.runRuntime(input);
    if (!failed) {
      failed = true;
      throw new DomainError("turn failed");
    }
    return receipt;
  };
  const rpc = handlers(failing, {
    releaseExternalAgentSession: (sessionId) => map.dropSession(sessionId),
  });
  try {
    const failure = await rpcFailure(rpc, "turn", {
      prompt: "fail",
      releaseExternalAgentSession: true,
    });
    assert.match(failure.message, /turn failed/);
    assert.equal(map.size, 0);
    await callRpc(rpc, "turn", {
      prompt: "next",
      releaseExternalAgentSession: true,
    }, client());
    assert.equal(map.size, 0);
  } finally {
    await map.shutdown();
  }
});

test("at capacity, a new interactive turn closes an idle external-agent session; active sessions refuse", async () => {
  const map = new AcpSessionHandleMap({ capacity: 8, idleTtlMs: 60_000 });
  const runtime = sessionMapRuntime(map);
  const rpc = handlers(runtime.runRuntime, {
    releaseExternalAgentSession: (sessionId) => map.dropSession(sessionId),
  });
  const logged: string[] = [];
  const restore = console.error;
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  try {
    for (let i = 0; i < 8; i++) {
      await callRpc(rpc, "turn", { prompt: `keep ${i}` }, client());
    }
    assert.equal(map.size, 8);
    await callRpc(rpc, "turn", { prompt: "one more" }, client());
    assert.equal(map.size, 8);
    assert.equal(runtime.creates(), 9);
    assert.ok(
      logged.some((line) =>
        line.includes("closed idle external-agent session for capacity")
      ),
    );
  } finally {
    console.error = restore;
    await map.shutdown();
  }
});

test("session event hub delivers a notice to idle attached clients while another client runs a turn", async () => {
  const hub = createSessionEventHub();
  const notified: Array<{ peer: string; params: unknown }> = [];
  const peer = (name: string): RpcContext => ({
    notify: (_method, params) => {
      notified.push({ peer: name, params });
      return Promise.resolve();
    },
    request: () => Promise.reject(new Error("unused")),
  });
  const running = peer("running");
  const idle = peer("idle");
  const elsewhere = peer("elsewhere");
  hub.bindPeer(running, "s1");
  hub.bindPeer(idle, "s1");
  hub.bindPeer(elsewhere, "s2");
  const sinkEvents: unknown[] = [];
  const detach = hub.attachTurn("s1", running, (event) => {
    sinkEvents.push(event);
  });

  const event = {
    type: "childApprovalParked",
    sessionId: "s1",
    childSessionId: "c1",
    label: "impl",
  } as const;
  hub.emit("s1", event);
  // The running client hears it once, through its turn's sink; the idle
  // client on the same session hears it as a stream notification.
  assert.deepStrictEqual(sinkEvents, [event]);
  assert.deepStrictEqual(notified, [
    { peer: "idle", params: { t: "event", event } },
  ]);

  detach();
  notified.length = 0;
  hub.emit("s1", event);
  assert.deepStrictEqual(
    notified.map((n) => n.peer).sort(),
    ["idle", "running"],
  );

  // childSettled follows the same per-session routing (active sink vs idle peers).
  notified.length = 0;
  const settled = {
    type: "childSettled",
    sessionId: "s1",
    childSessionId: "c1",
    label: "impl",
    state: "idle",
  } as const;
  hub.emit("s1", settled);
  assert.deepStrictEqual(
    notified.slice().sort((a, b) => a.peer.localeCompare(b.peer)),
    [
      { peer: "idle", params: { t: "event", event: settled } },
      { peer: "running", params: { t: "event", event: settled } },
    ],
  );
});
