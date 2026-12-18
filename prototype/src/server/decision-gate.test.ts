import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { LOCAL_MODEL } from "../../testing/builders/engine.ts";
import { MapEnv } from "../../testing/fakes/map-env.ts";
import { baseRuntimePolicy, CONFIG_DEFAULTS, type RuntimePolicy } from "../config/mod.ts";
import type { HttpTransport } from "../providers/mod.ts";
import { JEV_ENDPOINT } from "../providers/mod.ts";
import { MemoryStore } from "../store/mod.ts";
import type { EventInsert } from "../store/generated/rows.ts";
import type { ConnectionListener, SocketHost } from "../transport/mod.ts";
import { serveWorkbenchUnix } from "./main.ts";

const JEV_PRE_TURN_RESPONSE = JSON.stringify({
  model: "jev-1.14.0",
  answers: {
    needs_frontier: { type: "noul", noul: 0.1 },
    missing_spec: { type: "noul", noul: 0.05 },
    blast_radius: {
      type: "score",
      score: 0.2,
      legend: {
        "0": "0_read_only",
        "1": "1_reversible_local",
        "2": "2_multi_file_edit",
        "3": "3_shared_state_or_git",
        "4": "4_external_or_irreversible",
      },
      probabilities: { "0": 0.8, "1": 0.2, "2": 0, "3": 0, "4": 0 },
    },
    suggested_lane: {
      type: "choice",
      choice: "local_private",
      probabilities: {
        local_private: 0.9,
        flash_coordinator: 0.1,
        frontier_worklet: 0,
        human_gate: 0,
      },
    },
  },
  usage: { input_tokens: 180, output_tokens: 0 },
});

const CHAT_OK_RESPONSE = JSON.stringify({
  id: "chatcmpl-1",
  object: "chat.completion",
  choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
});

function idleSocketHost(): SocketHost {
  let resolveAccept: ((conn: null) => void) | undefined;
  let closed = false;
  const listener: ConnectionListener = {
    accept: () =>
      closed
        ? Promise.resolve(null)
        : new Promise<null>((resolve) => {
          resolveAccept = resolve;
        }),
    close: () => {
      closed = true;
      resolveAccept?.(null);
    },
  };
  return {
    listen: () => Promise.resolve(listener),
    connect: () => Promise.reject(new Error("unused")),
  };
}

async function runServerTurn(options: { policy?: RuntimePolicy }) {
  const workspace = await mkdtemp(join(tmpdir(), "server-decision-gate-"));
  const store = new MemoryStore({ models: [LOCAL_MODEL], prompts: [], memories: [] });
  const decisionEvents: EventInsert[] = [];
  const commit = store.journal.commit.bind(store.journal);
  mock.method(store.journal, "commit", (...args: Parameters<typeof commit>) => {
    for (const row of args[0].events ?? []) {
      if (row.event_type === "decision_evaluated") decisionEvents.push(row);
    }
    return commit(...args);
  });
  const globalFetchCalls: string[] = [];
  const fetchSpy = mock.method(globalThis, "fetch", (input: string | URL | Request) => {
    globalFetchCalls.push(input instanceof Request ? input.url : String(input));
    return Promise.reject(new Error("unexpected global fetch"));
  });
  const urls: string[] = [];
  const http: HttpTransport = async (url) => {
    urls.push(url);
    if (url === JEV_ENDPOINT) {
      return new Response(JEV_PRE_TURN_RESPONSE, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(CHAT_OK_RESPONSE, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const server = await serveWorkbenchUnix("/nonexistent/decision-gate-http.sock", {
    socketHost: idleSocketHost(),
    store,
    env: new MapEnv({ HOME: workspace, TYPESAFE_API_KEY: "test-key" }),
    http,
    ...(options.policy === undefined ? {} : { policy: options.policy }),
    engineConfig: {
      ...CONFIG_DEFAULTS,
      defaultCompanionModel: "local-chat",
      decisions: {
        mode: "shadow",
        provider: "typesafe-jev",
        model: "jev-latest",
        timeoutMs: 2_000,
        maxStateBytes: 4_096,
        hooks: ["pre_turn"],
      },
    },
  });
  try {
    const turn = server.startHeadlessTurn({
      prompt: "hello",
      workspace,
    });
    assert.ok(!("error" in turn));
    await turn.result;
    return { urls, globalFetchCalls, decisionEvents };
  } finally {
    fetchSpy.mock.restore();
    await server.close();
    await rm(workspace, { recursive: true, force: true });
  }
}

test("serveWorkbenchUnix routes shadow DecisionGate calls through options.http", async () => {
  const { urls, globalFetchCalls, decisionEvents } = await runServerTurn({});
  assert.deepEqual(globalFetchCalls, []);
  assert.ok(urls.includes(JEV_ENDPOINT), `expected ${JEV_ENDPOINT} via options.http, got ${JSON.stringify(urls)}`);
  assert.equal(decisionEvents.length, 1);
  assert.equal(decisionEvents[0].provider, "typesafe-jev");
  assert.equal(decisionEvents[0].model_id, "jev-1.14.0");
  assert.equal(decisionEvents[0].api, "systemone");
  assert.equal(JSON.parse(String(decisionEvents[0].content)).status, "ok");
});

test("serveWorkbenchUnix keeps RuntimePolicy egress checks active over options.http", async () => {
  const deniedPolicy: RuntimePolicy = { ...baseRuntimePolicy(), net: [] };
  const { urls, globalFetchCalls, decisionEvents } = await runServerTurn({ policy: deniedPolicy });
  assert.deepEqual(globalFetchCalls, []);
  assert.ok(!urls.includes(JEV_ENDPOINT), `expected policy to refuse ${JEV_ENDPOINT} before options.http`);
  assert.equal(decisionEvents.length, 1);
  assert.equal(decisionEvents[0].provider, "typesafe-jev");
  assert.equal(decisionEvents[0].model_id, "jev-latest");
  assert.equal(decisionEvents[0].api, "systemone");
  assert.equal(decisionEvents[0].provider_error_class, "ProviderEgressRefusedError");
  assert.equal(JSON.parse(String(decisionEvents[0].content)).status, "error");
});
