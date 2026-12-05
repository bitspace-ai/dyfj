/**
 * Component test for `observedProviderCall`: the real provider registry over a
 * `ScriptedHttpTransport`, a `MemoryStore` journal, the real `BudgetTracker`,
 * and a `ManualClock` for call durations. Each test checks the one
 * `provider_call` row the call writes, what reaches the store, and what the
 * tracker recorded.
 */

import { captureRejection } from "../../testing/assertions/captured.ts";
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { ManualClock } from "../../testing/fakes/manual-clock.ts";
import { MapEnv } from "../../testing/fakes/map-env.ts";
import {
  type ScriptedExchange,
  ScriptedHttpTransport,
} from "../../testing/fakes/scripted-http-transport.ts";
import { type EventInsert, MemoryStore } from "../store/mod.ts";
import { BudgetTracker } from "../budget/mod.ts";
import {
  HostedProviderCredentialMissingError,
  type WorkbenchModel,
} from "../providers/mod.ts";
import { DomainError } from "../contract/mod.ts";
import {
  type ObservedCallContext,
  type ObservedCallRequest,
  observedProviderCall,
} from "./observed-call.ts";

const SESSION_ID = "01OBSERVEDCALLSESSION000000";
const TRACE_ID = "aabbccddeeff00112233445566778899";
const ROOT_SPAN_ID = "0000000000000001";
const AUTHN = {
  authn_status: "authenticated",
  authn_mechanism: "local_user",
  authn_issuer_ref: "local_os",
} as const;

const LOCAL: WorkbenchModel = {
  slug: "local-small",
  displayName: "Local Small",
  provider: "ollama",
  api: "openai-completions",
  baseUrl: "http://127.0.0.1:11434/v1",
  tier: 0,
  costInput: 0,
  costOutput: 0,
  capabilities: ["text"],
};

const HOSTED: WorkbenchModel = {
  slug: "claude-haiku-4-5",
  displayName: "Claude Haiku 4.5",
  provider: "anthropic",
  api: "anthropic-messages",
  baseUrl: "https://api.anthropic.com",
  tier: 1,
  costInput: 1,
  costOutput: 5,
  capabilities: ["text", "code"],
};

const ROUTED: WorkbenchModel = {
  slug: "deepseek/deepseek-v4.1-flash",
  displayName: "DeepSeek V4.1 Flash",
  provider: "openrouter",
  api: "openai-completions",
  baseUrl: "https://openrouter.ai/api/v1",
  tier: 1,
  costInput: 0.3,
  costOutput: 1.2,
  capabilities: ["text", "code"],
};

const OPENAI_REASONING: WorkbenchModel = {
  slug: "gpt-5.6-sol",
  displayName: "GPT-5.6 Sol",
  provider: "openai",
  api: "openai-completions",
  baseUrl: "https://api.openai.com/v1",
  tier: 2,
  costInput: 1.25,
  costOutput: 10,
  capabilities: ["text", "code", "reasoning", "tools"],
  reasoningEffortControl: true,
};

const ROUTED_REASONING: WorkbenchModel = { ...ROUTED, reasoningEffortControl: true };

const HOSTED_REASONING: WorkbenchModel = {
  ...HOSTED,
  capabilities: ["text", "code", "reasoning"],
  reasoningEffortControl: true,
};

const MODELS = [LOCAL, HOSTED, ROUTED];

/**
 * Every model these tests route to. The effort-capable variants share their
 * slugs with the plain rows, so a list holding both would route to whichever
 * came first: these replace them rather than adding to them.
 */
const ROUTED_MODELS = [LOCAL, OPENAI_REASONING, ROUTED_REASONING, HOSTED_REASONING];

function openAIReply(content: string): ScriptedExchange {
  return {
    respond: {
      body: JSON.stringify({
        choices: [{ message: { content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 12, completion_tokens: 4 },
      }),
    },
  };
}

interface Harness {
  store: MemoryStore;
  budget: BudgetTracker;
  clock: ManualClock;
  written: EventInsert[];
  skipped: number;
  context: ObservedCallContext;
}

/**
 * A turn context over a fresh store. `rejectWrites` makes every event write
 * fail, the way a store outage would; the failure is counted, not thrown.
 */
function harness(options: { rejectWrites?: boolean } = {}): Harness {
  const clock = new ManualClock({ start: 1_000_000 });
  const store = new MemoryStore({}, { now: clock.date });
  const budget = new BudgetTracker(SESSION_ID, TRACE_ID, {
    sessionLimitUsd: 1,
    perCallLimitUsd: 0.1,
    dailyLimitUsd: 5,
    turnLimitUsd: 1,
    runawayStallUsd: 1,
  }, "operator");
  const h: Harness = {
    store,
    budget,
    clock,
    written: [],
    skipped: 0,
    context: {
      writeEvent: async (event) => {
        if (options.rejectWrites) throw new Error("store unavailable");
        h.written.push(event);
        await store.journal.commit({ events: [event] });
      },
      budget,
      clock,
      sessionId: SESSION_ID,
      traceId: TRACE_ID,
      principalId: "operator",
      turnRootSpanId: ROOT_SPAN_ID,
      authnEventFields: AUTHN,
      onSkippedEventWrite: () => {
        h.skipped++;
      },
    },
  };
  return h;
}

/** A request for `model`, whose transport advances the clock by `elapsedMs`. */
function callRequest(
  h: Harness,
  model: WorkbenchModel,
  exchanges: ScriptedExchange[],
  overrides: Partial<ObservedCallRequest> = {},
  elapsedMs = 250,
): { request: ObservedCallRequest; transport: ScriptedHttpTransport } {
  const transport = new ScriptedHttpTransport(
    exchanges.map((exchange) => ({
      ...exchange,
      expect: (recorded) => {
        h.clock.advance(elapsedMs);
        exchange.expect?.(recorded);
      },
    })),
  );
  const env = new MapEnv({
    ANTHROPIC_API_KEY: "test-key-not-real",
    OPENROUTER_API_KEY: "test-key-not-real",
  });
  return {
    transport,
    request: {
      params: {
        systemPrompt: "system",
        prompt: "hello",
        routing: { modelId: model.slug },
        models: MODELS,
        fetchFn: transport.fetch,
        getEnv: (name) => env.get(name),
      },
      model,
      order: 3,
      purpose: "initial",
      authzBasis: "policy:local-default",
      recordUnparsedToolCallMarkup: true,
      ...overrides,
    },
  };
}

test("observedProviderCall writes one provider_call row and records a local call's usage", async () => {
  const h = harness();
  const { request, transport } = callRequest(h, LOCAL, [
    openAIReply("hi there"),
  ]);

  const result = await observedProviderCall(h.context, request);

  transport.assertDone();
  assert.deepStrictEqual(result.turn.text, "hi there");
  assert.strictEqual(result.persisted, true);
  assert.strictEqual(result.recorded, true);
  assert.deepStrictEqual(h.written.length, 1);
  const [event] = h.written;
  assert.deepStrictEqual(event, {
    event_type: "provider_call",
    event_id: event.event_id,
    session_id: SESSION_ID,
    trace_id: TRACE_ID,
    span_id: result.providerSpanId,
    parent_span_id: ROOT_SPAN_ID,
    principal_id: "operator",
    principal_type: "agent",
    action: "invoke",
    resource: LOCAL.slug,
    authz_basis: "policy:local-default",
    model_id: LOCAL.slug,
    provider: LOCAL.provider,
    api: LOCAL.api,
    tokens_input: 12,
    tokens_output: 4,
    tokens_cache_read: 0,
    tokens_cache_write: 0,
    cost_total: 0,
    cost_basis: "catalog_estimate",
    stop_reason: "stop",
    provider_call_order: 3,
    provider_call_purpose: "initial",
    content: null,
    thinking: null,
    duration_ms: 250,
    ...AUTHN,
  });
  assert.deepStrictEqual(h.skipped, 0);

  const stored = await h.store.events.bySession({
    sessionId: SESSION_ID,
    limit: 10,
    order: "asc",
  });
  assert.deepStrictEqual(stored.length, 1);
  assert.partialDeepStrictEqual(stored[0], {
    event_type: "provider_call",
    span_id: result.providerSpanId,
    provider_call_order: "3",
    provider_call_purpose: "initial",
  });

  assert.deepStrictEqual(h.budget.totalCalls, 1);
  assert.deepStrictEqual(h.budget.totalTokensInput, 12);
  assert.deepStrictEqual(h.budget.totalTokensOutput, 4);
  assert.deepStrictEqual(h.budget.totalCost, 0);
});

test("observedProviderCall records a paid call's cost with the tracker", async () => {
  const h = harness();
  const { request, transport } = callRequest(h, HOSTED, [{
    respond: {
      body: JSON.stringify({
        content: [{ type: "text", text: "paid answer" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 1000, output_tokens: 200 },
      }),
    },
  }]);

  const result = await observedProviderCall(h.context, request);

  transport.assertDone();
  assert.strictEqual(result.recorded, true);
  const cost = result.turn.usage.cost.total;
  assert.ok(cost > 0);
  assert.partialDeepStrictEqual(h.written[0], {
    model_id: HOSTED.slug,
    provider: "anthropic",
    tokens_input: 1000,
    tokens_output: 200,
    cost_total: cost,
  });
  assert.deepStrictEqual(h.budget.totalCost, cost);
  assert.deepStrictEqual(h.budget.getSummary().byTier["1"]?.calls, 1);
});

test("observedProviderCall records the cost OpenRouter billed, labelled as billed", async () => {
  const h = harness();
  const { request, transport } = callRequest(h, ROUTED, [{
    respond: {
      body: JSON.stringify({
        choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 37, completion_tokens: 13, cost: 0.0000260667 },
      }),
    },
  }]);

  await observedProviderCall(h.context, request);

  transport.assertDone();
  assert.partialDeepStrictEqual(h.written[0], {
    provider: "openrouter",
    cost_total: 0.0000260667,
    cost_basis: "provider_billed",
  });
  assert.deepStrictEqual(h.budget.totalCost, 0.0000260667);
});

test("observedProviderCall writes the unparsed tool-call markup counts only when asked", async () => {
  // Two unmatched wrapper openings: the degraded shape the adapter reports.
  const markup = "<tool_call> first <tool_call> second";

  const loop = harness();
  const { request: loopRequest } = callRequest(loop, LOCAL, [
    openAIReply(markup),
  ]);
  const loopResult = await observedProviderCall(loop.context, loopRequest);
  assert.ok(loopResult.turn.unparsedToolCallMarkup !== undefined);
  assert.partialDeepStrictEqual(loop.written[0], {
    unparsed_tool_call_count: loopResult.turn.unparsedToolCallMarkup.count,
    unparsed_tool_call_count_is_lower_bound:
      loopResult.turn.unparsedToolCallMarkup.countIsLowerBound,
  });

  const compression = harness();
  const { request: compressionRequest } = callRequest(compression, LOCAL, [
    openAIReply(markup),
  ], {
    purpose: "context_compression",
    authzBasis: "policy:local-compression",
    recordUnparsedToolCallMarkup: false,
  });
  await observedProviderCall(compression.context, compressionRequest);
  const row = compression.written[0];
  assert.deepStrictEqual("unparsed_tool_call_count" in row, false);
  assert.deepStrictEqual(
    "unparsed_tool_call_count_is_lower_bound" in row,
    false,
  );
  assert.partialDeepStrictEqual(row, {
    authz_basis: "policy:local-compression",
    provider_call_purpose: "context_compression",
  });
});

test("observedProviderCall writes an error row for a failed call and rethrows the mapped error", async () => {
  const h = harness();
  const mapped = new DomainError("provider failed");
  const { request, transport } = callRequest(h, LOCAL, [{
    respond: { status: 500, body: "upstream exploded" },
  }], {
    purpose: "tool_followup",
    mapProviderError: () => mapped,
  });

  const thrown = await captureRejection(() =>
    observedProviderCall(h.context, request)
  );
  assert.strictEqual(thrown, mapped);

  transport.assertDone();
  assert.deepStrictEqual(h.written.length, 1);
  const [event] = h.written;
  assert.deepStrictEqual(event, {
    event_type: "provider_call",
    event_id: event.event_id,
    session_id: SESSION_ID,
    trace_id: TRACE_ID,
    span_id: event.span_id,
    parent_span_id: ROOT_SPAN_ID,
    principal_id: "operator",
    principal_type: "agent",
    action: "invoke",
    resource: LOCAL.slug,
    authz_basis: "policy:local-default",
    model_id: LOCAL.slug,
    provider: LOCAL.provider,
    api: LOCAL.api,
    provider_call_order: 3,
    provider_call_purpose: "tool_followup",
    provider_error_class: "DomainError",
    content: null,
    thinking: null,
    stop_reason: "error",
    duration_ms: 250,
    ...AUTHN,
  });
  assert.deepStrictEqual(h.budget.totalCalls, 0);
});

test("observedProviderCall classifies an unmapped provider error by its own class", async () => {
  const h = harness();
  const { request, transport } = callRequest(
    h,
    HOSTED,
    [],
    {
      params: {
        systemPrompt: "system",
        prompt: "hello",
        routing: { modelId: HOSTED.slug },
        models: MODELS,
        getEnv: () => undefined,
      },
    },
  );

  await assert.rejects(
    () => observedProviderCall(h.context, request),
    HostedProviderCredentialMissingError,
  );
  transport.assertDone();
  assert.partialDeepStrictEqual(h.written[0], {
    resource: HOSTED.slug,
    provider_error_class: "HostedProviderCredentialMissingError",
    stop_reason: "error",
  });
  assert.deepStrictEqual(h.budget.totalCalls, 0);
});

test("observedProviderCall does not record a request that was never dispatched", async () => {
  const h = harness();
  const aborted = new AbortController();
  aborted.abort();
  const { request, transport } = callRequest(h, LOCAL, [], {
    params: {
      systemPrompt: "system",
      prompt: "hello",
      routing: { modelId: LOCAL.slug },
      models: MODELS,
      abortSignal: aborted.signal,
    },
  });

  const result = await observedProviderCall(h.context, request);

  transport.assertDone();
  assert.strictEqual(result.turn.requestDispatched, false);
  assert.strictEqual(result.recorded, false);
  assert.deepStrictEqual(h.written.length, 1);
  assert.partialDeepStrictEqual(h.written[0], { stop_reason: "aborted" });
  assert.deepStrictEqual(h.budget.totalCalls, 0);
});

test("observedProviderCall counts a failed event write and still records the usage", async () => {
  const h = harness({ rejectWrites: true });
  const warn = mock.method(console, "warn", () => {});
  let result;
  try {
    const { request } = callRequest(h, LOCAL, [openAIReply("hi")]);
    result = await observedProviderCall(h.context, request);
  } finally {
    warn.mock.restore();
  }

  assert.strictEqual(result.persisted, false);
  assert.strictEqual(result.recorded, true);
  assert.deepStrictEqual(h.skipped, 1);
  assert.equal(warn.mock.callCount(), 1);
  assert.deepStrictEqual(warn.mock.calls[0].arguments, [
    "Event write skipped: Error",
  ]);
  assert.deepStrictEqual(h.budget.totalCalls, 1);
});

test("observedProviderCall defaults the provider session to the turn's session", async () => {
  // The xAI adapter forwards the session as its conversation header, which
  // makes the defaulted session observable on the wire.
  const xai: WorkbenchModel = {
    slug: "grok-test",
    displayName: "Grok Test",
    provider: "xai",
    api: "openai-completions",
    baseUrl: "https://api.x.ai/v1",
    tier: 1,
    costInput: 1,
    costOutput: 5,
    capabilities: ["text"],
  };
  const h = harness();
  const env = new MapEnv({ XAI_API_KEY: "test-key-not-real" });
  const { request, transport } = callRequest(h, xai, [openAIReply("ok")], {
    params: {
      systemPrompt: "system",
      prompt: "hello",
      routing: { modelId: xai.slug },
      models: [xai],
      getEnv: (name) => env.get(name),
    },
  });
  request.params.fetchFn = transport.fetch;
  await observedProviderCall(h.context, request);
  transport.assertDone();
  assert.deepStrictEqual(
    transport.requests[0].headers["x-grok-conv-id"],
    SESSION_ID,
  );
});

test("observedProviderCall records the serving upstream and generation id a response names", async () => {
  const h = harness();
  const { request, transport } = callRequest(h, ROUTED, [{
    respond: {
      body: JSON.stringify({
        id: "gen-1759000000-abcdefghijklmnop",
        provider: "Fireworks",
        choices: [{ message: { content: "served" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 12, completion_tokens: 4 },
      }),
    },
  }]);

  await observedProviderCall(h.context, request);

  transport.assertDone();
  assert.deepStrictEqual(h.written.length, 1);
  assert.partialDeepStrictEqual(h.written[0], {
    event_type: "provider_call",
    provider: "openrouter",
    upstream_provider: "Fireworks",
    provider_generation_id: "gen-1759000000-abcdefghijklmnop",
  });
});

test("observedProviderCall records the upstream from a streamed frame", async () => {
  const h = harness();
  // The upstream rides the first frame; the usage frame that finishes the
  // call carries no provider field, so the first value has to survive.
  const { request, transport } = callRequest(h, ROUTED, [{
    respond: {
      body: [
        'data: {"id":"gen-1759000000-streamed","provider":"Together",' +
        '"choices":[{"index":0,"delta":{"content":"hi"}}]}',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
        'data: {"choices":[{"index":0,"delta":{}}],' +
        '"usage":{"prompt_tokens":12,"completion_tokens":4}}',
        "data: [DONE]",
        "",
      ].join("\n\n"),
    },
  }]);
  // Stream the call so the frames, not a buffered body, carry the upstream.
  request.params.onTextDelta = () => {};

  await observedProviderCall(h.context, request);

  transport.assertDone();
  assert.partialDeepStrictEqual(h.written[0], {
    upstream_provider: "Together",
    provider_generation_id: "gen-1759000000-streamed",
  });
});

test("observedProviderCall records no upstream for a provider that names none", async () => {
  const h = harness();
  const { request, transport } = callRequest(h, LOCAL, [openAIReply("hi")]);

  await observedProviderCall(h.context, request);

  transport.assertDone();
  const [event] = h.written;
  assert.strictEqual(Object.hasOwn(event, "upstream_provider"), false);
  assert.strictEqual(Object.hasOwn(event, "provider_generation_id"), false);
});

test("a failed call records neither an upstream nor a generation id", async () => {
  const h = harness();
  const { request, transport } = callRequest(h, ROUTED, [{
    respond: { status: 500, body: "upstream exploded" },
  }]);

  await captureRejection(() => observedProviderCall(h.context, request));

  transport.assertDone();
  assert.deepStrictEqual(h.written.length, 1);
  const [event] = h.written;
  assert.strictEqual(event.event_type, "provider_call");
  assert.strictEqual(event.stop_reason, "error");
  assert.strictEqual(Object.hasOwn(event, "upstream_provider"), false);
  assert.strictEqual(Object.hasOwn(event, "provider_generation_id"), false);
});

// ── P2-3: the recorded effort is the effort the wire carried

/** The effort a recorded request body actually carries, per provider shape. */
function wireEffort(body: Record<string, unknown>): unknown {
  const outputConfig = body.output_config as { effort?: unknown } | undefined;
  const generationConfig = body.generationConfig as
    | { thinkingConfig?: { thinkingLevel?: unknown } }
    | undefined;
  return body.reasoning_effort ??
    (body.reasoning as { effort?: unknown } | undefined)?.effort ??
    outputConfig?.effort ??
    generationConfig?.thinkingConfig?.thinkingLevel;
}

/** An Anthropic messages reply, for the one case that speaks that API. */
function anthropicReply(text: string): ScriptedExchange {
  return {
    respond: {
      body: JSON.stringify({
        content: [{ type: "text", text }],
        stop_reason: "end_turn",
        usage: { input_tokens: 12, output_tokens: 4 },
      }),
    },
  };
}

/**
 * A native turn records what the request actually carried, not what it was
 * asked for: an OpenAI tool-bearing call sends `none` whatever the operator
 * named, and the event says `none`. Each case is compared against the body
 * the adapter put on the wire, so a change to either side fails here.
 */
for (
  const [label, model, withTools, requested] of [
    ["OpenAI with tools", OPENAI_REASONING, true, "high"],
    ["OpenAI without tools", OPENAI_REASONING, false, "high"],
    ["OpenRouter default", ROUTED_REASONING, false, undefined],
    ["Anthropic explicit", HOSTED_REASONING, false, "high"],
  ] as const
) {
  test(`a native turn records the wire's effective effort (${label})`, async () => {
    const h = harness();
    const reply = model.provider === "anthropic"
      ? anthropicReply("ok")
      : openAIReply("ok");
    const { request, transport } = callRequest(h, model, [reply], {
      params: {
        systemPrompt: "system",
        prompt: "hello",
        routing: {
          modelId: model.slug,
          ...(requested === undefined ? {} : { reasoningEffort: requested }),
        },
        models: ROUTED_MODELS,
        ...(withTools
          ? {
            tools: [{
              name: "lookup",
              description: "Look up a fact",
              parameters: { type: "object" },
            }],
          }
          : {}),
      },
    });
    const env = new MapEnv({
      ANTHROPIC_API_KEY: "test-key-not-real",
      OPENROUTER_API_KEY: "test-key-not-real",
      OPENAI_API_KEY: "test-key-not-real",
    });
    (request.params as { getEnv?: (name: string) => string | undefined })
      .getEnv = (name) => env.get(name);
    const withTransport = {
      ...request,
      params: { ...request.params, fetchFn: transport.fetch },
    };

    const result = await observedProviderCall(h.context, withTransport);

    transport.assertDone();
    const wire = wireEffort(
      JSON.parse(transport.requests[0].body) as Record<string, unknown>,
    );
    assert.notEqual(wire, undefined, "the request must carry an effort");
    // The event, the result and the wire all say the same thing.
    assert.equal(result.turn.reasoningEffort, wire);
    assert.equal(h.written.length, 1);
    assert.equal(
      (h.written[0] as unknown as { reasoning_effort: string | null })
        .reasoning_effort,
      wire,
    );
    // The literals that make the point, named so a regression reads clearly.
    if (withTools) assert.equal(wire, "none", "OpenAI narrows a tool request");
    if (model.provider === "openrouter" && requested === undefined) {
      assert.equal(wire, "low", "unset means the model default");
    }
  });
}

test("observedProviderCall persists provider reasoning into provider_call.thinking while keeping content null", async () => {
  const h = harness();
  const { request, transport } = callRequest(h, LOCAL, [{
    respond: {
      body: JSON.stringify({
        choices: [{
          message: {
            content: "final answer",
            reasoning_content: "Step-by-step check before replying.",
          },
          finish_reason: "stop",
        }],
        usage: { prompt_tokens: 18, completion_tokens: 9 },
      }),
    },
  }]);

  const result = await observedProviderCall(h.context, request);

  transport.assertDone();
  assert.strictEqual(result.turn.thinking, "Step-by-step check before replying.");
  assert.strictEqual(h.written.length, 1);
  assert.strictEqual(h.written[0].content, null);
  assert.strictEqual(
    h.written[0].thinking,
    "Step-by-step check before replying.",
  );
});
