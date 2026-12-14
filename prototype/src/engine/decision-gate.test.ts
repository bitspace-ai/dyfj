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
  type DecisionHookPoint,
  type DecisionRequest,
  type WorkbenchRuntimeEvent,
} from "../contract/mod.ts";
import {
  chatReply,
  enginePorts,
  engineServices,
  type EngineRun,
  eventRows,
  LOCAL_MODEL,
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
import { classifyErrorKind } from "./errors.ts";
import { newTurnState, type TurnSession, type TurnState } from "./turn-state.ts";
import { BudgetTracker } from "../budget/mod.ts";
import { createCommandRegistry } from "../tools/mod.ts";

// ─── the stub gate ───────────────────────────────────────────────────────────

interface StubGateOptions {
  /** Probability every predicate answer reports. Default 0.5. */
  readonly probability?: number;
  /** Make `evaluate` fail with this error instead of answering. */
  readonly failWith?: Error;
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
    ): Promise<DecisionEvaluation> {
      requests.push(request);
      if (options.failWith !== undefined) throw options.failWith;
      const answers: Record<string, DecisionAnswer> = {};
      for (const key of Object.keys(request.questions)) {
        answers[key] = {
          type: "predicate",
          probability: options.probability ?? 0.5,
        };
      }
      return {
        provider: "stub-jev",
        model: "stub-model",
        hookPoint: request.hookPoint,
        answers,
        usage: { inputTokens: 120, outputTokens: 0, costUsd: 0.00000504 },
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
  } = {},
): Promise<LoopRun> {
  const { root, dispose } = await tempRoot();
  const run = engineServices(exchanges);
  if (input.gate !== undefined) {
    withGate(run, gateServices(input.gate, input.hooks ?? [
      "pre_turn",
      "post_tool",
    ]));
  }
  const frames: WorkbenchRuntimeEvent[] = [];
  try {
    const result = await runTurn(run, {
      prompt: "explore",
      rootOverride: root,
      ...input.workbenchInput,
      frames: {
        onRuntimeEvent: (event) => void frames.push(event),
      },
    });
    return { run, frames, result, error: null };
  } catch (error) {
    return { run, frames, error };
  } finally {
    await dispose();
  }
}

type EventRow = Record<string, unknown>;

/**
 * The turn's `decision_evaluated` rows, in commit order. `events.bySession`
 * omits the `resource` column (store behavior pinned by the store's own
 * tests), so each row is tagged with the hook point of the request whose
 * state digest it carries - the digest ties a row to its packet, and the
 * packets carry their hook point.
 */
async function decisionRows(
  run: EngineRun,
  frames: WorkbenchRuntimeEvent[],
  gate: { requests?: DecisionRequest[] },
): Promise<EventRow[]> {
  const sessionId = frames.find((frame) => frame.type === "sessionStart")
    ?.sessionId;
  assert.ok(sessionId !== undefined, "the turn announced its session");
  const rows = await eventRows(run, sessionId) as unknown as EventRow[];
  const decisions = rows.filter(
    (row) => row["event_type"] === "decision_evaluated",
  );
  const requests = gate.requests ?? [];
  const hookByDigest = new Map<string, DecisionHookPoint>();
  for (const request of requests) {
    hookByDigest.set(
      createHash("sha256").update(request.state, "utf8").digest("hex"),
      request.hookPoint,
    );
  }
  return decisions.map((row) => {
    const content = JSON.parse(String(row["content"])) as Record<
      string,
      unknown
    >;
    return {
      ...row,
      "resource": hookByDigest.get(String(content["state_sha256"])),
    };
  });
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

test("the state packet is byte-bounded and carries no arguments or results", () => {
  const state = packetTurnState();
  state.selectedForEvents = {
    slug: "local-chat",
    provider: "local",
    api: "chat",
  };
  const giant = "x".repeat(50_000);
  state.systemPrompt = giant;
  state.modelPrompt = `${giant} END`;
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
    conversation: [{ role: "user", content: giant }],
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
  assert.ok(!packet.state.includes("x".repeat(10_000)));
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
  const { run, frames, result, error } = await loopTurn([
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
  const rows = await decisionRows(run, frames, gate);
  assert.equal(rows.length, 2);
  const pre = rows.find((row) => row["resource"] === "pre_turn");
  const post = rows.find((row) => row["resource"] === "post_tool");
  assert.ok(pre !== undefined && post !== undefined);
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
  assert.deepEqual(preContent["answers"], {
    blast_radius: { type: "predicate", probability: 0.5 },
    missing_spec: { type: "predicate", probability: 0.5 },
    needs_frontier: { type: "predicate", probability: 0.5 },
    suggested_lane: { type: "predicate", probability: 0.5 },
  });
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
  const rows = await decisionRows(shadowed.run, shadowed.frames, gate);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    const content = JSON.parse(String(row["content"])) as Record<
      string,
      unknown
    >;
    assert.equal(content["status"], "error");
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
  void classifyErrorKind;
});

test("an unconfigured turn makes zero gate calls and writes zero events", async () => {
  const { run, frames } = await loopTurn([
    toolReply([LIST("c1")]),
    chatReply({ content: "done exploring" }),
  ]);
  const rows = await decisionRows(run, frames, { requests: [] });
  assert.equal(rows.length, 0);
});

test("hooks outside the configured list are not evaluated", async () => {
  const gate = stubGate();
  const { run, frames } = await loopTurn([
    toolReply([LIST("c1")]),
    chatReply({ content: "done exploring" }),
  ], { gate, hooks: ["post_tool"] });
  assert.equal(gate.requests.length, 1);
  assert.equal(gate.requests[0].hookPoint, "post_tool");
  const rows = await decisionRows(run, frames, gate);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].resource, "post_tool");
});

// Keep every import honest.
export type { DecisionGateServices };
void mock;
void enginePorts;
void LOCAL_MODEL;
void join;
void tempRoot;
void withGate;