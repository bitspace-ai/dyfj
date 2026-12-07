import assert from "node:assert/strict";
import { test } from "node:test";
import { ScriptedHttpTransport } from "../../../testing/fakes/scripted-http-transport.ts";
import {
  createProviderRegistry,
  HostedInferenceRequiresProviderError,
  modelRequestedOutputCap,
  modelStreamsToolCalls,
  modelSupportsTranscriptRetry,
  modelTransmittedOutputCap,
  PROVIDER_ADAPTERS,
  type ProviderAdapter,
  runWorkbenchTurn,
  type WorkbenchModel,
} from "../mod.ts";
import { anthropicAdapter } from "../anthropic/adapter.ts";
import { geminiAdapter } from "../gemini/adapter.ts";
import { openAICompatibleAdapter } from "../openai-compatible/adapter.ts";

function model(provider: string, extra: Partial<WorkbenchModel> = {}) {
  return {
    slug: `${provider}-model`,
    displayName: provider,
    provider,
    api: "any",
    baseUrl: "https://example.invalid",
    tier: 1,
    costInput: 1,
    costOutput: 1,
    capabilities: ["text"],
    ...extra,
  } satisfies WorkbenchModel;
}

test("each production provider is served by exactly one adapter", () => {
  const registry = createProviderRegistry(PROVIDER_ADAPTERS);
  const expected: Record<string, ProviderAdapter> = {
    omlx: openAICompatibleAdapter,
    "llama-cpp": openAICompatibleAdapter,
    ollama: openAICompatibleAdapter,
    "mlx-lm": openAICompatibleAdapter,
    openai: openAICompatibleAdapter,
    openrouter: openAICompatibleAdapter,
    xai: openAICompatibleAdapter,
    anthropic: anthropicAdapter,
    google: geminiAdapter,
  };
  for (const [provider, adapter] of Object.entries(expected)) {
    assert.strictEqual(registry.adapterFor(model(provider)), adapter, provider);
  }
  for (const provider of ["codex-chatgpt", "vllm", ""]) {
    assert.strictEqual(registry.adapterFor(model(provider)), undefined);
  }
});

test("dispatch keys on the provider, not the catalog api column", () => {
  const registry = createProviderRegistry(PROVIDER_ADAPTERS);
  assert.strictEqual(
    registry.adapterFor(model("anthropic", { api: "openai-completions" })),
    anthropicAdapter,
  );
});

test("two adapters may not serve the same provider", () => {
  assert.throws(
    () =>
      createProviderRegistry([
        openAICompatibleAdapter,
        { ...anthropicAdapter, api: "other", providers: new Set(["openai"]) },
      ]),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes(
        "provider openai is served by both openai-compatible and other",
      ),
  );
});

test("a provider no adapter serves fails closed before any request", async () => {
  const transport = new ScriptedHttpTransport();
  const unserved = model("vllm", {
    baseUrl: "http://localhost:8000/v1",
    tier: 0,
    costInput: 0,
    costOutput: 0,
  });
  await assert.rejects(
    () =>
      runWorkbenchTurn({
        systemPrompt: "system",
        prompt: "hello",
        routing: { modelId: unserved.slug },
        models: [unserved],
        fetchFn: transport.fetch,
      }),
    HostedInferenceRequiresProviderError,
  );
  assert.deepStrictEqual(transport.requests.length, 0);
});

test("capability queries answer from the serving adapter", () => {
  const table: Array<[string, boolean, boolean]> = [
    // provider, streams tool calls, supports transcript retry
    ["ollama", true, true],
    ["openai", true, true],
    ["anthropic", false, true],
    ["google", false, false],
    ["codex-chatgpt", false, false],
  ];
  for (const [provider, streams, retry] of table) {
    assert.deepStrictEqual(
      modelStreamsToolCalls(model(provider)),
      streams,
      provider,
    );
    assert.deepStrictEqual(
      modelSupportsTranscriptRetry(model(provider)),
      retry,
      provider,
    );
  }
});

test("the requested output cap applies each adapter's default ceiling", () => {
  const cases: Array<[WorkbenchModel, number | undefined, number | undefined]> =
    [
      [model("anthropic"), undefined, 16000],
      [model("anthropic", { maxOutputTokens: 4096 }), undefined, 4096],
      [model("google"), undefined, 8192],
      [model("openai"), undefined, 8192],
      [model("openrouter", { maxOutputTokens: 100_000 }), undefined, 8192],
      [model("ollama"), undefined, undefined],
      [model("ollama", { maxOutputTokens: 2048 }), undefined, 2048],
      [model("ollama", { maxOutputTokens: 2048 }), 9000, 2048],
      [model("openai", { maxOutputTokens: 32_000 }), 20_000, 20_000],
      [model("codex-chatgpt", { maxOutputTokens: 1234 }), undefined, 1234],
    ];
  for (const [subject, requested, expected] of cases) {
    assert.deepStrictEqual(
      modelRequestedOutputCap(subject, requested),
      expected,
      `${subject.provider} requested=${requested}`,
    );
  }
});

test("modelTransmittedOutputCap is the cap on the wire: none for a local request with none requested", () => {
  const cases: Array<[WorkbenchModel, number | undefined, number | undefined]> =
    [
      [model("anthropic"), undefined, 16000],
      [model("anthropic", { maxOutputTokens: 64_000 }), undefined, 16000],
      [model("google"), undefined, 8192],
      [model("openai", { maxOutputTokens: 32_000 }), 20_000, 20_000],
      // Local: the catalog limit is the server's, not this request's.
      [model("ollama", { maxOutputTokens: 2048 }), undefined, undefined],
      [model("llama-cpp", { maxOutputTokens: 8192 }), undefined, undefined],
      [model("ollama", { maxOutputTokens: 2048 }), 1000, 1000],
    ];
  for (const [subject, requested, expected] of cases) {
    assert.deepStrictEqual(
      modelTransmittedOutputCap(subject, requested),
      expected,
      `${subject.provider} requested=${requested}`,
    );
  }
});
