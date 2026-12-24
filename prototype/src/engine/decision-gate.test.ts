/**
 * Acceptance tests for the engine's shadow decision hooks (decision-gate
 * spec section 5): the bounded state packet, the `pre_turn` and `post_tool`
 * shadow evaluations written through whole native turns, and the fail-open
 * contract - a failing gate records an error event and the turn result is
 * unchanged, and an unconfigured gate costs zero calls and zero events.
 *
 * The gate is a stub answering or failing as each test scripts. Turns run
 * over the same engine fakes the component tests use, so the hooks are
 * exercised at their real pipeline seams. The decision backend's own network
 * transport is never touched here: the stub answers in process.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { createHash } from "node:crypto";
import {
  type DecisionAnswer,
  type DecisionEvaluation,
  type DecisionGate,
  type DecisionRequest,
  type WorkbenchRuntimeEvent,
} from "../contract/mod.ts";
import {
  chatReply,
  enginePorts,
  engineServices,
  type EngineRun,
  eventRows,
  runTurn,
} from "../../testing/builders/engine.ts";
import type { ScriptedExchange } from "../../testing/fakes/scripted-http-transport.ts";
import {
  buildDecisionStatePacket,
  buildPostToolQuestions,
  buildPreTurnQuestions,
  POST_TOOL_QUESTION_VERSIONS,
  PRE_TURN_QUESTION_VERSIONS,
  type DecisionGateServices,
} from "./decision-gate.ts";
import { DecisionGateRequestInvalidError, HostedProviderCredentialMissingError, jevUsageCost } from "../providers/mod.ts";
import { formatSummaryMessage } from "../context/mod.ts";
import { newTurnState, type TurnSession, type TurnState } from "./turn-state.ts";
import { BudgetTracker } from "../budget/mod.ts";
import { createCommandRegistry } from "../tools/mod.ts";

// ─── the stub gate ───────────────────────────────────────────────────────────

interface StubGateOptions {
  /** Probability every predicate answer reports. Default 0.5. */
  readonly probability?: number;
  readonly inputTokens?: number;
  /** Make `evaluate` fail with this error instead of answering. */
  readonly failWith?: Error;
  readonly onEvaluate?: (signal: AbortSignal | undefined) => void;
}

function stubGate(options: StubGateOptions = {}): DecisionGate & {
  requests: DecisionRequest[];
} {
  const requests: DecisionRequest[] = [];
  return {
    provider: "stub-jev",
    model: "stub-model",
    requests,
    async evaluate(
      request: DecisionRequest,
      signal?: AbortSignal,
    ): Promise<DecisionEvaluation> {
      requests.push(request);
      options.onEvaluate?.(signal);
      if (options.failWith !== undefined) throw options.failWith;
      const answers: Record<string, DecisionAnswer> = {};
      for (const [key, question] of Object.entries(request.questions)) {
        switch (question.type) {
          case "predicate":
            answers[key] = { type: "predicate", probability: options.probability ?? 0.5 };
            break;
          case "score":
            answers[key] = { type: "score", score: 0 };
            break;
          case "choice": {
            const criteria = Object.keys(question.criteria);
            answers[key] = {
              type: "choice",
              choice: criteria[0],
              probabilities: Object.fromEntries(criteria.map((item, index) => [item, index === 0 ? 1 : 0])),
            };
            break;
          }
        }
      }
      return {
        provider: "stub-jev",
        model: "stub-model",
        hookPoint: request.hookPoint,
        answers,
        usage: jevUsageCost(options.inputTokens ?? 120, 0),
        durationMs: 12,
      };
    },
  };
}

function gateServices(
  gate: DecisionGate,
  hooks: readonly ("pre_turn" | "post_tool")[],
): DecisionGateServices {
  return {
    gate,
    config: {
      mode: "shadow",
      provider: "typesafe-jev",
      model: "jev-latest",
      timeoutMs: 3_000,
      maxStateBytes: 16_384,
      hooks,
    },
  };
}

/** Attach a decision gate to a run's services and native ports alike. */
function withGate(run: EngineRun, services: DecisionGateServices): EngineRun {
  run.services.decisionGate = services;
  run.ports.decisionGate = services;
  return run;
}

async function tempRoot(): Promise<{ root: string; dispose(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), "decision-gate-"));
  await writeFile(join(root, "README.md"), "# readme\n");
  return {
    root,
    dispose: () => rm(root, { recursive: true, force: true }),
  };
}

function toolReply(
  calls: ReadonlyArray<{ id: string; name: string; arguments: unknown }>,
  text = "",
): ScriptedExchange {
  return chatReply({
    content: text,
    toolCalls: calls.length ? calls : undefined,
  });
}

const LIST = (id: string, path = ".") => ({
  id,
  name: "list_files",
  arguments: { path },
});

interface LoopRun {
  run: EngineRun;
  frames: WorkbenchRuntimeEvent[];
  decisionResources: string[];
  decisionApis: Array<string | null>;
  result?: Awaited<ReturnType<typeof runTurn>>;
  /** null on the success path; the thrown error otherwise. */
  error: unknown;
}

/** Run one native turn in a fresh workspace over scripted replies. */
async function loopTurn(
  exchanges: readonly ScriptedExchange[],
  input: {
    readonly gate?: DecisionGate;
    readonly hooks?: readonly ("pre_turn" | "post_tool")[];
    readonly workbenchInput?: Parameters<typeof runTurn>[1];
    readonly gateConfig?: Partial<DecisionGateServices["config"]>;
  } = {},
): Promise<LoopRun> {
  const { root, dispose } = await tempRoot();
  const run = engineServices(exchanges);
  if (input.gate !== undefined) {
    const services = gateServices(input.gate, input.hooks ?? ["pre_turn", "post_tool"]);
    withGate(run, { ...services, config: { ...services.config, ...input.gateConfig } });
  }
  const frames: WorkbenchRuntimeEvent[] = [];
  const decisionResources: string[] = [];
  const decisionApis: Array<string | null> = [];
  const commit = run.store.journal.commit.bind(run.store.journal);
  mock.method(run.store.journal, "commit", (...args: Parameters<typeof commit>) => {
    for (const row of args[0].events ?? []) {
      if (row.event_type === "decision_evaluated") {
        decisionResources.push(String(row.resource));
        decisionApis.push(row.api ?? null);
      }
    }
    return commit(...args);
  });
  try {
    const result = await runTurn(run, {
      prompt: "explore",
      rootOverride: root,
      ...input.workbenchInput,
      frames: {
        onRuntimeEvent: (event) => void frames.push(event),
      },
    });
    return { run, frames, decisionResources, decisionApis, result, error: null };
  } catch (error) {
    return { run, frames, decisionResources, decisionApis, error };
  } finally {
    await dispose();
  }
}

type EventRow = Record<string, unknown>;

async function decisionRows(
  run: EngineRun,
  frames: WorkbenchRuntimeEvent[],
): Promise<EventRow[]> {
  const sessionId = frames.find((frame) => frame.type === "sessionStart")?.sessionId;
  assert.ok(sessionId !== undefined, "the turn announced its session");
  const rows = await eventRows(run, sessionId) as unknown as EventRow[];
  return rows.filter((row) => row["event_type"] === "decision_evaluated");
}

// ─── the state packet ────────────────────────────────────────────────────────

function packetTurnState(): TurnState {
  const fakes = enginePorts();
  const session: TurnSession = {
    mode: "turn",
    prompt: "refactor the parser",
    resumingSession: false,
    sessionId: "01TEST00000000000000000A01",
    sessionSlug: "decision-gate",
    traceId: "01TEST00000000000000000A02",
    turnRootSpanId: "0123456789abcdef",
    startedAt: fakes.clock.now(),
    principalId: "test-operator",
    authContext: {
      transport: "loopback",
      authnStatus: "authenticated",
      authnMechanism: "local_user",
      authnIssuerRef: "local_os",
      authzBasis: "user_consent",
    },
    authnEventFields: {
      authn_status: "authenticated",
      authn_mechanism: "local_user",
      authn_issuer_ref: "local_os",
    },
    budgetConfig: {
      sessionLimitUsd: 5,
      perCallLimitUsd: 1,
      dailyLimitUsd: 10,
      turnLimitUsd: 2,
      runawayStallUsd: 1,
    },
    fetchBaselines: async () => ({
      sessionSpentUsd: 0,
      sessionSpentTodayUsd: 0,
      dailyOtherSessionsUsd: 0,
    }),
    budget: new BudgetTracker(
      "01TEST00000000000000000A01",
      "01TEST00000000000000000A02",
    ),
    isNextWork: false,
    usesRepoAskContext: false,
    workletId: undefined,
    maxToolSteps: 8,
    maxToolStepsCeiling: 16,
    stepExtension: true,
    fallbackRoot: "/",
    honoredWorkspace: undefined,
    workspaceLookupFailed: false,
    log: () => {},
  };
  return newTurnState(session, createCommandRegistry());
}

test("the state packet includes tool metadata and loop signals", () => {
  const state = packetTurnState();
  state.selectedForEvents = {
    slug: "local-chat",
    provider: "local",
    api: "chat",
  };
  state.recentToolCalls = [{
    step: 1,
    commandId: "read_file",
    outcome: "ok",
  }];
  state.lastStepFailure = {
    commandId: "bash",
    reason: "exit status 1",
    refused: false,
  };
  const packet = buildDecisionStatePacket({
    hookPoint: "post_tool",
    state,
    maxStateBytes: 2_048,
    contextWindow: 32_768,
    conversation: [{ role: "user", content: "inspect the workspace" }],
    signals: {
      toolSteps: state.toolSteps,
      maxToolSteps: state.session.maxToolSteps,
      allRepeats: true,
      approvalDenied: false,
      stepErrorCount: 0,
    },
  });
  assert.ok(Buffer.byteLength(packet.state, "utf8") <= 2_048);
  assert.equal(
    packet.state_sha256,
    createHash("sha256").update(packet.state, "utf8").digest("hex"),
  );
  const parsed = JSON.parse(packet.state) as Record<string, unknown>;
  assert.equal(parsed["hook_point"], "post_tool");
  assert.equal(parsed["active_model_slug"], "local-chat");
  assert.deepEqual(parsed["recent_tool_calls"], [{
    step: 1,
    commandId: "read_file",
    outcome: "ok",
  }]);
  assert.equal(
    (parsed["last_step_failure"] as Record<string, unknown>)["commandId"],
    "bash",
  );
  assert.deepEqual(parsed["loop_signals"], {
    tool_steps: 0,
    max_tool_steps: 8,
    all_repeats: true,
    approval_denied: false,
    step_error_count: 0,
  });
});

test("shadow packets omit replayed tool text and compressed transcript summaries", () => {
  for (const hookPoint of ["pre_turn", "post_tool"] as const) {
    const state = packetTurnState();
    const packet = buildDecisionStatePacket({
      hookPoint,
      state,
      maxStateBytes: 16_384,
      contextWindow: undefined,
      conversation: [
        formatSummaryMessage("compression-sentinel"),
        {
          role: "assistant",
          content: "tool-call-text-sentinel",
          toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "argument-sentinel" } }],
        },
        { role: "tool", toolCallId: "c1", name: "read_file", content: "result-sentinel" },
      ],
    });
    assert.ok(!packet.state.includes("sentinel"));
  }
});

test("the smallest packet ceiling preserves valid JSON with escaping and multibyte text", () => {
  const giant = ('"\\😀').repeat(4096);
  const state = packetTurnState();
  const packet = buildDecisionStatePacket({
    hookPoint: "pre_turn",
    state: { ...state, session: { ...state.session, prompt: giant } },
    maxStateBytes: 1024,
    contextWindow: undefined,
    conversation: [{ role: "user", content: giant }],
  });
  const content = JSON.parse(packet.state);
  assert.equal(content.hook_point, "pre_turn");
  assert.ok(packet.state_bytes <= 1024);
  assert.equal(packet.state_bytes, Buffer.byteLength(packet.state));
});

test("pre_turn packets carry no loop signals", () => {
  const state = packetTurnState();
  const packet = buildDecisionStatePacket({
    hookPoint: "pre_turn",
    state,
    maxStateBytes: 16_384,
    contextWindow: undefined,
    conversation: [],
  });
  const parsed = JSON.parse(packet.state) as Record<string, unknown>;
  assert.ok(!("loop_signals" in parsed));
  assert.equal(parsed["hook_point"], "pre_turn");
  assert.equal(typeof parsed["estimated_transcript_tokens"], "number");
});

// ─── the question vectors ────────────────────────────────────────────────────

test("question versions are deterministic sha256 digests per question", () => {
  const cases = [
    ["pre_turn", buildPreTurnQuestions(), PRE_TURN_QUESTION_VERSIONS],
    ["post_tool", buildPostToolQuestions(), POST_TOOL_QUESTION_VERSIONS],
  ] as const;
  for (const [point, questions, versions] of cases) {
    const expected: Record<string, string> = {};
    for (const [key, question] of Object.entries(questions)) {
      expected[key] = createHash("sha256")
        .update(JSON.stringify({
          type: question.type,
          instructions: question.instructions,
          criteria: question.criteria ?? null,
        }))
        .digest("hex");
    }
    assert.deepEqual(versions, expected, `${point} question versions`);
  }
});

// ─── the hooks through whole turns ───────────────────────────────────────────

test("a configured turn records pre_turn and post_tool shadow evaluations", async () => {
  const gate = stubGate();
  const { run, frames, decisionResources, result, error } = await loopTurn([
    toolReply([LIST("c1")]),
    chatReply({ content: "done exploring" }),
  ], { gate });
  assert.equal(error, null);
  assert.equal(result?.text, "done exploring");
  // One evaluation per hook point: pre_turn before the first call, one after
  // the tool step.
  assert.equal(gate.requests.length, 2);
  assert.equal(gate.requests[0].hookPoint, "pre_turn");
  assert.equal(gate.requests[1].hookPoint, "post_tool");
  assert.deepEqual(
    Object.keys(gate.requests[0].questions).sort(),
    ["blast_radius", "missing_spec", "needs_frontier", "suggested_lane"],
  );
  assert.deepEqual(Object.keys(gate.requests[1].questions).sort(), [
    "constraint_drift",
    "escalate_now",
    "loop_stalled",
  ]);
  const rows = await decisionRows(run, frames);
  assert.equal(rows.length, 2);
  const [pre, post] = rows;
  assert.deepEqual(decisionResources, ["pre_turn", "post_tool"]);
  for (const row of [pre, post]) {
    assert.equal(row["provider"], "stub-jev");
    assert.equal(row["model_id"], "stub-model");
    // bySession renders numbers as text and NULL as "" (store behavior).
    assert.equal(row["tokens_input"], "120");
    assert.equal(row["tokens_output"], "0");
    assert.equal(row["duration_ms"], "12");
    assert.equal(row["provider_error_class"], "");
  }
  const preContent = JSON.parse(String(pre["content"])) as Record<
    string,
    unknown
  >;
  const postContent = JSON.parse(String(post["content"])) as Record<
    string,
    unknown
  >;
  assert.equal(preContent["status"], "ok");
  assert.equal(preContent["mode"], "shadow");
  assert.equal(preContent["active_model"], "local-chat");
  assert.deepEqual(
    preContent["question_versions"],
    PRE_TURN_QUESTION_VERSIONS,
  );
  assert.equal(postContent["status"], "ok");
  assert.equal(postContent["tool_step"], 1);
  assert.deepEqual(
    postContent["question_versions"],
    POST_TOOL_QUESTION_VERSIONS,
  );
  const pairs = [
    [pre, gate.requests[0]],
    [post, gate.requests[1]],
  ] as const;
  for (const [row, request] of pairs) {
    const content = JSON.parse(String(row["content"])) as Record<
      string,
      unknown
    >;
    assert.equal(
      content["state_sha256"],
      createHash("sha256").update(request.state, "utf8").digest("hex"),
    );
    assert.equal(content["state_bytes"], Buffer.byteLength(request.state));
  }
  const answers = preContent["answers"] as Record<string, DecisionAnswer>;
  assert.equal(answers.blast_radius.type, "score");
  assert.equal(answers.suggested_lane.type, "choice");
  assert.deepEqual(answers.missing_spec, { type: "predicate", probability: 0.5 });
});

test("a failing gate records error events and leaves the turn untouched", async () => {
  const gate = stubGate({ failWith: new Error("backend exploded") });
  const ok = await loopTurn([
    toolReply([LIST("c1")]),
    chatReply({ content: "done exploring" }),
  ]);
  const shadowed = await loopTurn([
    toolReply([LIST("c1")]),
    chatReply({ content: "done exploring" }),
  ], { gate });
  assert.equal(shadowed.error, null);
  assert.equal(ok.error, null);
  // Fail-open: the turn's receipt is identical to the gate-less run's.
  assert.equal(shadowed.result?.text, ok.result?.text);
  assert.deepStrictEqual(shadowed.result?.stopReason, ok.result?.stopReason);
  assert.deepStrictEqual(shadowed.result?.agent, ok.result?.agent);
  const rows = await decisionRows(shadowed.run, shadowed.frames);
  assert.equal(rows.length, 2);
  assert.deepEqual(shadowed.decisionApis, ["systemone", "systemone"]);
  for (const row of rows) {
    const content = JSON.parse(String(row["content"])) as Record<
      string,
      unknown
    >;
    assert.equal(content["status"], "error");
    assert.equal(row["provider"], "stub-jev");
    assert.equal(row["model_id"], "stub-model");
    // The stub's failure is a plain Error: the class column carries the
    // fixed classifier label, never the provider's own message.
    assert.equal(row["provider_error_class"], "Error");
    assert.equal(content["error_class"], "Error");
    assert.ok(!("answers" in content));
    assert.ok(!String(row["content"]).includes("backend exploded"));
    assert.equal(row["tokens_input"], "");
    assert.equal(row["tokens_output"], "");
    assert.equal(row["duration_ms"], "");
  }
});

test("a turn without a gate writes no decision events", async () => {
  const { run, frames } = await loopTurn([
    toolReply([LIST("c1")]),
    chatReply({ content: "done exploring" }),
  ]);
  const rows = await decisionRows(run, frames);
  assert.equal(rows.length, 0);
});

test("both shadow hooks share one ceiling that resets each turn", async () => {
  const gate = stubGate();
  for (const turnLimitUsd of [0, 0.002752511, 0.002752512, 0.002757552]) {
    const { error, result, decisionResources } = await loopTurn([
      toolReply([LIST("a")]),
      toolReply([LIST("b", "./")]),
      chatReply({ content: "done exploring" }),
    ], { gate, gateConfig: { turnLimitUsd } });
    assert.equal(error, null);
    assert.equal(result?.text, "done exploring");
    const count = turnLimitUsd < 0.002752512 ? 0 : turnLimitUsd === 0.002752512 ? 1 : 2;
    assert.deepEqual(decisionResources, ["pre_turn", "post_tool"].slice(0, count));
    if (count === 2) assert.match(result!.receipt, /Shadow cost:.*0[.]000010080/);
    if (!count) assert.doesNotMatch(result!.receipt, /Shadow cost/);
    assert.ok(result!.receipt.includes(`Shadow hooks skipped: ${3 - count}`));
    assert.equal(result!.receipt.includes("below one request ($0.002752512)"), turnLimitUsd === 0.002752511);
  }
  assert.equal(gate.requests.length, 3);
});

test("positive limits below one request explain why no shadow calls ran", async () => {
  const gate = stubGate();
  const { result } = await loopTurn([chatReply({ content: "done" })], {
    gate, gateConfig: { turnLimitUsd: 0.002 },
  });
  assert.equal(gate.requests.length, 0);
  assert.ok(result!.receipt.includes("below one request ($0.002752512)"));
});

test("local gate refusals release the reservation for the next hook", async () => {
  for (const failWith of [
    new DecisionGateRequestInvalidError("invalid question"),
    new HostedProviderCredentialMissingError("jev", "TYPESAFE_API_KEY"),
  ]) {
    const gate = stubGate({ failWith });
    const { result, decisionResources } = await loopTurn([
      toolReply([LIST("a")]), chatReply({ content: "done" }),
    ], { gate, gateConfig: { turnLimitUsd: 0.003 } });
    assert.deepEqual(decisionResources, ["pre_turn", "post_tool"]);
    assert.doesNotMatch(result!.receipt, /reserved|Shadow hooks skipped/);
  }
});

test("charges above the request reserve are visible and stop further capped calls", async () => {
  for (const turnLimitUsd of [0.002752512, 0.01]) {
    const gate = stubGate({ inputTokens: 100_000 });
    const { result, decisionResources } = await loopTurn([
      toolReply([LIST("a")]), chatReply({ content: "done" }),
    ], { gate, gateConfig: { turnLimitUsd } });
    assert.equal(result?.text, "done");
    assert.deepEqual(decisionResources, ["pre_turn"]);
    assert.match(result.receipt, /Shadow cost:.*0[.]004200000/);
    assert.match(result.receipt, /charge exceeded the request reservation/);
    assert.match(result.receipt, /Shadow hooks skipped: 1/);
  }
});

test("unknown shadow charges retain their reservation", async () => {
  for (const options of [{ failWith: new Error("timeout") }, { inputTokens: 0 }]) {
    const gate = stubGate(options);
    const { result, error } = await loopTurn([
      toolReply([LIST("a")]),
      chatReply({ content: "done" }),
    ], { gate, gateConfig: { turnLimitUsd: 0.003 } });
    assert.equal(error, null);
    assert.equal(gate.requests.length, 1);
    assert.match(result!.receipt, /reserved.*0[.]002752512/);
  }
});

test("hooks outside the configured list are not evaluated", async () => {
  const gate = stubGate();
  const { run, frames, decisionResources } = await loopTurn([
    toolReply([LIST("c1")]),
    chatReply({ content: "done exploring" }),
  ], { gate, hooks: ["post_tool"] });
  assert.equal(gate.requests.length, 1);
  assert.equal(gate.requests[0].hookPoint, "post_tool");
  const rows = await decisionRows(run, frames);
  assert.equal(rows.length, 1);
  assert.deepEqual(decisionResources, ["post_tool"]);
});

test("both hooks use the loaded transcript without exposing replayed tool results", async () => {
  const gate = stubGate();
  const { error, result } = await loopTurn([
    toolReply([LIST("c2")]),
    chatReply({ content: "done exploring" }),
  ], {
    gate,
    workbenchInput: {
      conversationMessages: [
        { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: {} }] },
        { role: "tool", toolCallId: "c1", name: "read_file", content: "replayed-result-sentinel" },
        { role: "assistant", content: "ordinary prior reply" },
      ],
    },
  });
  assert.equal(error, null);
  assert.equal(result?.text, "done exploring");
  assert.equal(gate.requests.length, 2);
  for (const request of gate.requests) {
    assert.ok(request.state.includes("ordinary prior reply"));
    assert.ok(!request.state.includes("replayed-result-sentinel"));
  }
});

test("packet preparation failure is fail-open and records no packet digest", async () => {
  const gate = stubGate();
  const { run, frames, result } = await loopTurn([chatReply({ content: "done" })], {
    gate,
    hooks: ["pre_turn"],
    gateConfig: { maxStateBytes: 1 },
  });
  assert.equal(result?.text, "done");
  assert.deepEqual(gate.requests, []);
  const [row] = await decisionRows(run, frames);
  const content = JSON.parse(String(row.content));
  assert.equal(content.status, "error");
  assert.equal(content.state_sha256, null);
  assert.equal(content.state_bytes, null);
});

test("disabled and empty-hook configurations make no evaluations", async () => {
  for (const gateConfig of [{ mode: "off" }, { hooks: [] }] as const) {
    const gate = stubGate();
    const { result, decisionResources } = await loopTurn(
      [chatReply({ content: "done" })],
      { gate, gateConfig },
    );
    assert.equal(result?.text, "done");
    assert.deepEqual(gate.requests, []);
    assert.deepEqual(decisionResources, []);
  }
});

test("cancellation during evaluation reaches the backend and writes no event", async () => {
  const controller = new AbortController();
  const gate = stubGate({
    onEvaluate(signal) {
      assert.equal(signal, controller.signal);
      controller.abort();
    },
  });
  const { run, frames, decisionResources } = await loopTurn(
    [chatReply({ content: "done" })],
    { gate, workbenchInput: { abortSignal: controller.signal } },
  );
  assert.equal(gate.requests.length, 1);
  assert.deepEqual(decisionResources, []);
  assert.deepEqual(await decisionRows(run, frames), []);
});

test("repo ask turns skip both shadow hooks", async () => {
  const gate = stubGate();
  const { result, error, decisionResources } = await loopTurn([
    toolReply([LIST("c1")]),
    chatReply({ content: "done exploring" }),
  ], { gate, workbenchInput: { mode: "ask" } });
  assert.equal(error, null);
  assert.equal(result?.text, "done exploring");
  assert.deepEqual(gate.requests, []);
  assert.deepEqual(decisionResources, []);
});
