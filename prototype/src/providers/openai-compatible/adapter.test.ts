// Turn-level tests for the OpenAI-compatible adapter: local-provider routing,
// redirect refusal, error-body bounds, and how streamed usage frames combine
// with the character estimate.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MapEnv } from "../../../testing/fakes/map-env.ts";
import { ScriptedHttpTransport } from "../../../testing/fakes/scripted-http-transport.ts";
import {
  defaultLocalWorkbenchModels,
  MAX_ERROR_BODY_BYTES,
  ProviderRequestFailedError,
  runWorkbenchTurn,
  WorkbenchLocalProviderBaseUrlError,
} from "../mod.ts";
import { providerTestModels } from "../../../testing/builders/models.ts";

const models = [...providerTestModels];
describe("runWorkbenchTurn streaming", () => {
  it("uses an OpenAI-compatible MLX local provider", async () => {
    const transport = new ScriptedHttpTransport([{
      respond: {
        body: JSON.stringify({
          choices: [{
            message: { content: "hello from mlx" },
            finish_reason: "stop",
          }],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      },
    }]);

    const result = await runWorkbenchTurn({
      systemPrompt: "system",
      prompt: "hello",
      routing: { modelId: "mlx-community/Qwen3-Coder-30B-A3B-Instruct-8bit" },
      models: [
        {
          slug: "mlx-community/Qwen3-Coder-30B-A3B-Instruct-8bit",
          displayName: "Qwen3-Coder 30B MLX",
          provider: "mlx-lm",
          api: "openai-completions",
          baseUrl: "http://127.0.0.1:18080/v1",
          tier: 0,
          costInput: 0,
          costOutput: 0,
          capabilities: ["text", "code"],
        },
      ],
      fetchFn: transport.fetch,
    });

    transport.assertDone();
    assert.strictEqual(
      transport.requests[0].url,
      "http://127.0.0.1:18080/v1/chat/completions",
    );
    assert.strictEqual(
      JSON.parse(transport.requests[0].body).model,
      "mlx-community/Qwen3-Coder-30B-A3B-Instruct-8bit",
    );
    assert.strictEqual(result.model.provider, "mlx-lm");
    assert.strictEqual(result.text, "hello from mlx");
  });

  it("uses an OpenAI-compatible oMLX local provider", async () => {
    const transport = new ScriptedHttpTransport([{
      respond: {
        body: JSON.stringify({
          choices: [{
            message: { content: "hello from omlx" },
            finish_reason: "stop",
          }],
          usage: { prompt_tokens: 10, completion_tokens: 3 },
        }),
      },
    }]);

    const result = await runWorkbenchTurn({
      systemPrompt: "system",
      prompt: "hello",
      routing: { modelId: "mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit" },
      models: defaultLocalWorkbenchModels(),
      getEnv: () => undefined,
      fetchFn: transport.fetch,
    });

    transport.assertDone();
    assert.strictEqual(
      transport.requests[0].url,
      "http://localhost:8000/v1/chat/completions",
    );
    assert.strictEqual(
      JSON.parse(transport.requests[0].body).model,
      "mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit",
    );
    assert.strictEqual(result.model.provider, "omlx");
    assert.strictEqual(result.text, "hello from omlx");
    assert.strictEqual(transport.requests[0].headers.authorization, undefined);
  });

  it("sends a trimmed Bearer token to oMLX on localhost:8000 and 127.0.0.1:8000 when OMLX_API_KEY is set", async () => {
    const env = new MapEnv({ OMLX_API_KEY: "  omlx-secret-token\n" });
    for (
      const baseUrl of [
        "http://localhost:8000/v1",
        "http://127.0.0.1:8000/v1",
      ]
    ) {
      const transport = new ScriptedHttpTransport([{
        respond: {
          body: JSON.stringify({
            choices: [{
              message: { content: "hello authed omlx" },
              finish_reason: "stop",
            }],
            usage: { prompt_tokens: 10, completion_tokens: 3 },
          }),
        },
      }]);

      const result = await runWorkbenchTurn({
        systemPrompt: "system",
        prompt: "hello",
        routing: { modelId: "mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit" },
        models: [{
          ...defaultLocalWorkbenchModels()[0],
          baseUrl,
        }],
        getEnv: (name) => env.get(name),
        fetchFn: transport.fetch,
      });

      transport.assertDone();
      assert.strictEqual(
        transport.requests[0].headers.authorization,
        "Bearer omlx-secret-token",
      );
      assert.strictEqual(result.text, "hello authed omlx");
    }
  });

  it("omits Authorization for blank OMLX_API_KEY, rejects invalid key chars or unpinned oMLX URLs, and skips OMLX_API_KEY for mlx-lm, ollama and llama-cpp", async () => {
    const blankEnv = new MapEnv({ OMLX_API_KEY: "   \n" });
    const blankTransport = new ScriptedHttpTransport([{
      respond: {
        body: JSON.stringify({
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      },
    }]);
    await runWorkbenchTurn({
      systemPrompt: "system",
      prompt: "hello",
      routing: { modelId: "mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit" },
      models: defaultLocalWorkbenchModels(),
      getEnv: (name) => blankEnv.get(name),
      fetchFn: blankTransport.fetch,
    });
    blankTransport.assertDone();
    assert.strictEqual(
      blankTransport.requests[0].headers.authorization,
      undefined,
    );

    const newlineEnv = new MapEnv({ OMLX_API_KEY: "line1\nline2" });
    const newlineTransport = new ScriptedHttpTransport();
    await assert.rejects(
      () =>
        runWorkbenchTurn({
          systemPrompt: "system",
          prompt: "hello",
          routing: { modelId: "mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit" },
          models: defaultLocalWorkbenchModels(),
          getEnv: (name) => newlineEnv.get(name),
          fetchFn: newlineTransport.fetch,
        }),
      (err: unknown) =>
        err instanceof Error &&
        err.message.includes("OMLX_API_KEY") &&
        !err.message.includes("line1") &&
        !err.message.includes("line2"),
    );
    assert.strictEqual(newlineTransport.requests.length, 0);

    const at = String.fromCharCode(64);
    const setEnv = new MapEnv({ OMLX_API_KEY: "omlx-only-secret" });
    for (
      const badUrl of [
        "http://127.0.0.1:18080/v1",
        "http://[::1]:8000/v1",
        "http://@localhost:8000/v1",
        `http:///${at}localhost:8000/v1`,
        `http://\\${at}localhost:8000/v1`,
        `http://\t/${at}localhost:8000/v1`,
        "http://:@127.0.0.1:8000/v1",
        "http://localhost:8000/v1?extra=1",
        "http://localhost:8000/v1?",
        "http://127.0.0.1:8000/v1#",
      ]
    ) {
      const blockedTransport = new ScriptedHttpTransport();
      await assert.rejects(
        () =>
          runWorkbenchTurn({
            systemPrompt: "system",
            prompt: "hello",
            routing: { modelId: "omlx-mismatched" },
            models: [{
              ...defaultLocalWorkbenchModels()[0],
              slug: "omlx-mismatched",
              baseUrl: badUrl,
            }],
            getEnv: (name) => setEnv.get(name),
            fetchFn: blockedTransport.fetch,
          }),
        WorkbenchLocalProviderBaseUrlError,
      );
      assert.strictEqual(blockedTransport.requests.length, 0);
    }

    // Backslash terminates the authority in HTTP URLs, so `@` after `\` is
    // part of the path, not userinfo in the authority.
    const backslashPathTransport = new ScriptedHttpTransport([{
      respond: {
        body: JSON.stringify({
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      },
    }]);
    await runWorkbenchTurn({
      systemPrompt: "system",
      prompt: "hello",
      routing: { modelId: "omlx-backslash-path" },
      models: [{
        ...defaultLocalWorkbenchModels()[0],
        slug: "omlx-backslash-path",
        baseUrl: `http://localhost:8000\\v1${at}x`,
      }],
      getEnv: (name) => setEnv.get(name),
      fetchFn: backslashPathTransport.fetch,
    });
    backslashPathTransport.assertDone();
    assert.strictEqual(
      backslashPathTransport.requests[0].headers.authorization,
      "Bearer omlx-only-secret",
    );

    for (
      const [provider, baseUrl] of [
        ["mlx-lm", "http://127.0.0.1:18080/v1"],
        ["ollama", "http://localhost:11434/v1"],
        ["llama-cpp", "http://localhost:8080/v1"],
      ] as const
    ) {
      const readEnvKeys: string[] = [];
      const otherTransport = new ScriptedHttpTransport([{
        respond: {
          body: JSON.stringify({
            choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          }),
        },
      }]);
      await runWorkbenchTurn({
        systemPrompt: "system",
        prompt: "hello",
        routing: { modelId: `${provider}-model` },
        models: [
          {
            slug: `${provider}-model`,
            displayName: `${provider} test`,
            provider,
            api: "openai-completions",
            baseUrl,
            tier: 0,
            costInput: 0,
            costOutput: 0,
            capabilities: ["text", "code"],
          },
        ],
        getEnv: (name) => {
          readEnvKeys.push(name);
          return setEnv.get(name);
        },
        fetchFn: otherTransport.fetch,
      });
      otherTransport.assertDone();
      assert.strictEqual(
        otherTransport.requests[0].headers.authorization,
        undefined,
      );
      assert.strictEqual(readEnvKeys.includes("OMLX_API_KEY"), false);
    }
  });

  it("refuses redirects on the provider request (no off-box body egress via 307/308)", async () => {
    const transport = new ScriptedHttpTransport([{
      respond: {
        body: JSON.stringify({
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      },
    }]);
    await runWorkbenchTurn({
      systemPrompt: "system",
      prompt: "hello",
      routing: { modelId: "mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit" },
      models: defaultLocalWorkbenchModels(),
      getEnv: () => undefined,
      fetchFn: transport.fetch,
    });
    transport.assertDone();
    // Only the initial base URL is validated as loopback; with redirect: "error"
    // the platform fetch throws on a 307/308 instead of re-POSTing the (private)
    // transcript body to the redirect target off loopback.
    assert.strictEqual(transport.requests[0].redirect, "error");
  });

  it("reads an oversized error response body only to the shared cap and reports the cut", async () => {
    // The error-body reader keeps at most MAX_ERROR_BODY_BYTES and cancels
    // the rest; the body is never relayed, so its size is all the operator
    // sees, and a body past the cap is reported as more than the cap.
    const transport = new ScriptedHttpTransport([{
      respond: { status: 500, body: "x".repeat(4 * 1024 * 1024 + 1) },
    }]);
    await assert.rejects(
      () =>
        runWorkbenchTurn({
          systemPrompt: "system",
          prompt: "hello",
          routing: { modelId: "gemma4:e2b" },
          models,
          fetchFn: transport.fetch,
        }),
      (error: unknown) =>
        error instanceof ProviderRequestFailedError &&
        error.message.includes(`at least ${MAX_ERROR_BODY_BYTES} bytes`),
    );
    transport.assertDone();
  });

  it("lower-bounds a completed stream's early usage with later text", async () => {
    const laterText = "x".repeat(400);
    const transport = new ScriptedHttpTransport([{
      respond: {
        body: `data: ${
          JSON.stringify({
            choices: [],
            usage: { prompt_tokens: 7, completion_tokens: 1 },
          })
        }\n` +
          `data: ${
            JSON.stringify({
              choices: [{
                delta: { content: laterText },
                finish_reason: "stop",
              }],
            })
          }\n` +
          "data: [DONE]\n",
      },
    }]);
    const result = await runWorkbenchTurn({
      systemPrompt: "system",
      prompt: "hello",
      routing: { modelId: "gemma4:e2b" },
      models,
      onTextDelta: () => {},
      fetchFn: transport.fetch,
    });

    transport.assertDone();
    assert.partialDeepStrictEqual(result, {
      text: laterText,
      stopReason: "stop",
      usage: { input: 7, output: 101 },
    });
  });

  it("does not let an equal usage-only total erase intervening text", async () => {
    const laterText = "x".repeat(400);
    const transport = new ScriptedHttpTransport([{
      respond: {
        body: `data: ${
          JSON.stringify({
            choices: [],
            usage: { prompt_tokens: 7, completion_tokens: 100 },
          })
        }\n` +
          `data: ${
            JSON.stringify({
              choices: [{ delta: { content: laterText } }],
            })
          }\n` +
          `data: ${
            JSON.stringify({
              choices: [],
              usage: { prompt_tokens: 7, completion_tokens: 100 },
            })
          }\n` +
          "data: [DONE]\n",
      },
    }]);
    const result = await runWorkbenchTurn({
      systemPrompt: "system",
      prompt: "hello",
      routing: { modelId: "gemma4:e2b" },
      models,
      onTextDelta: () => {},
      fetchFn: transport.fetch,
    });

    transport.assertDone();
    assert.partialDeepStrictEqual(result.usage, { input: 7, output: 200 });
  });

  it("does not let an earlier finish enable a stale equal usage frame", async () => {
    const laterText = "x".repeat(400);
    const transport = new ScriptedHttpTransport([{
      respond: {
        body: `data: ${
          JSON.stringify({
            choices: [],
            usage: { prompt_tokens: 7, completion_tokens: 100 },
          })
        }\n` +
          `data: ${
            JSON.stringify({
              choices: [{ delta: { content: laterText } }],
            })
          }\n` +
          `data: ${
            JSON.stringify({
              choices: [{ delta: {}, finish_reason: "stop" }],
            })
          }\n` +
          `data: ${
            JSON.stringify({
              choices: [],
              usage: { prompt_tokens: 7, completion_tokens: 100 },
            })
          }\n` +
          "data: [DONE]\n",
      },
    }]);
    const result = await runWorkbenchTurn({
      systemPrompt: "system",
      prompt: "hello",
      routing: { modelId: "gemma4:e2b" },
      models,
      onTextDelta: () => {},
      fetchFn: transport.fetch,
    });

    transport.assertDone();
    assert.partialDeepStrictEqual(result.usage, { input: 7, output: 200 });
  });

  it("preserves HTTP status diagnostics for a bodyless error response", async () => {
    // A function responder: a scripted 500 with no body gets an empty body,
    // while this case needs a genuinely null body.
    const transport = new ScriptedHttpTransport([{
      respond: () => new Response(null, { status: 500 }),
    }]);
    await assert.rejects(
      () =>
        runWorkbenchTurn({
          systemPrompt: "system",
          prompt: "hello",
          routing: { modelId: "gemma4:e2b" },
          models,
          fetchFn: transport.fetch,
        }),
      (error: unknown) =>
        error instanceof ProviderRequestFailedError &&
        error.message.includes("ollama/gemma4:e2b: HTTP 500"),
    );
    transport.assertDone();
  });

  it("does not ask a local server for streamed usage", async () => {
    const transport = new ScriptedHttpTransport([{
      respond: {
        body: `data: ${
          JSON.stringify({
            choices: [{ delta: { content: "ok" }, finish_reason: "stop" }],
          })
        }\n` +
          "data: [DONE]\n",
      },
    }]);
    await runWorkbenchTurn({
      systemPrompt: "system",
      prompt: "hello",
      routing: { modelId: "gemma4:e2b" },
      models,
      onTextDelta: () => {},
      fetchFn: transport.fetch,
    });

    transport.assertDone();
    const body = JSON.parse(transport.requests[0].body);
    assert.strictEqual("stream_options" in body, false);
  });

  it("trusts final provider usage over the character estimate", async () => {
    const text = "x".repeat(400);
    const transport = new ScriptedHttpTransport([{
      respond: {
        body: `data: ${
          JSON.stringify({
            choices: [{
              delta: { content: text },
              finish_reason: "stop",
            }],
            usage: { prompt_tokens: 7, completion_tokens: 1 },
          })
        }\n` +
          "data: [DONE]\n",
      },
    }]);
    const result = await runWorkbenchTurn({
      systemPrompt: "system",
      prompt: "hello",
      routing: { modelId: "gemma4:e2b" },
      models,
      onTextDelta: () => {},
      fetchFn: transport.fetch,
    });

    transport.assertDone();
    assert.partialDeepStrictEqual(result.usage, { input: 7, output: 1 });
  });
});
