import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_PERSISTED_THINKING_BYTES,
  THINKING_TRUNCATION_SUFFIX,
} from "../../contract/mod.ts";
import { readOpenAIChatJson } from "../openai-compatible/response.ts";
import { readOpenAIChatStream } from "../openai-compatible/stream.ts";
import { readGeminiJson, readGeminiStream } from "../gemini/stream.ts";
import {
  readAnthropicMessagesJson,
  readAnthropicMessagesStream,
} from "../anthropic/stream.ts";
import { acpThoughtCapture } from "../../runners/acp/message-display.ts";

function sseResponse(lines: string[]): Response {
  const payload = lines.join("\n") + "\n";
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(payload));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

describe("bounded reasoning capture across providers and ACP", () => {
  it("captures streaming and buffered OpenAI-compatible reasoning and bounds to MAX_PERSISTED_THINKING_BYTES", async () => {
    const streamRes = await readOpenAIChatStream(
      sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Step 1: inspect. " } }] })}`,
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_details: [{ type: "reasoning.text", text: "Step 2: verify." }] } }] })}`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Answer" }, finish_reason: "stop" }] })}`,
        "data: [DONE]",
      ]),
      () => {},
      () => 100,
      0,
      10,
    );
    assert.equal(streamRes.thinking, "Step 1: inspect. Step 2: verify.");
    assert.equal(streamRes.text, "Answer");

    const oversized = "r".repeat(MAX_PERSISTED_THINKING_BYTES + 10_000);
    const jsonRes = await readOpenAIChatJson(
      new Response(
        JSON.stringify({
          choices: [{
            message: { content: "Short answer", reasoning_content: oversized },
            finish_reason: "stop",
          }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
      () => 100,
      0,
      10,
    );
    assert.ok(jsonRes.thinking !== undefined);
    assert.ok(
      Buffer.byteLength(jsonRes.thinking, "utf8") <= MAX_PERSISTED_THINKING_BYTES,
    );
    assert.ok(jsonRes.thinking.endsWith(THINKING_TRUNCATION_SUFFIX));

    // Malformed reasoning_details shapes (non-array or null entries) must not throw.
    const malformedArray = await readOpenAIChatJson(
      new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: "ok",
              reasoning_details: [null, 42, { type: "reasoning.text", text: "kept" }],
            },
            finish_reason: "stop",
          }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
      () => 100,
      0,
      10,
    );
    assert.equal(malformedArray.thinking, "kept");

    const malformedObj = await readOpenAIChatJson(
      new Response(
        JSON.stringify({
          choices: [{
            message: { content: "ok", reasoning_details: {} },
            finish_reason: "stop",
          }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
      () => 100,
      0,
      10,
    );
    assert.equal(malformedObj.thinking, undefined);
  });

  it("captures Gemini thought parts in both streaming and buffered JSON modes", async () => {
    const streamRes = await readGeminiStream(
      sseResponse([
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "Think A. ", thought: true }] } }] })}`,
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "Think B.", thought: true }, { text: "Visible." }] }, finishReason: "STOP" }] })}`,
      ]),
      () => {},
      () => 100,
      0,
      10,
    );
    assert.equal(streamRes.thinking, "Think A. Think B.");
    assert.equal(streamRes.text, "Visible.");

    const jsonRes = await readGeminiJson(
      new Response(
        JSON.stringify({
          candidates: [{
            content: {
              parts: [
                { text: "Buffered thought", thought: true },
                { text: "Buffered reply" },
              ],
            },
            finishReason: "STOP",
          }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
      () => 100,
      0,
      10,
    );
    assert.equal(jsonRes.thinking, "Buffered thought");
    assert.equal(jsonRes.text, "Buffered reply");
  });

  it("captures Anthropic plaintext thinking in streaming and JSON modes without leaking signatures or redacted_thinking", async () => {
    const streamRes = await readAnthropicMessagesStream(
      sseResponse([
        `data: ${JSON.stringify({ type: "content_block_start", content_block: { type: "thinking" } })}`,
        `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Block 1" } })}`,
        `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "signature_delta", signature: "OPAQUE_SIG_SHOULD_NOT_APPEAR" } })}`,
        `data: ${JSON.stringify({ type: "content_block_start", content_block: { type: "thinking" } })}`,
        `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Block 2" } })}`,
        `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "Done." } })}`,
        `data: ${JSON.stringify({ type: "message_stop" })}`,
      ]),
      () => {},
      () => 100,
      0,
      10,
    );
    assert.equal(streamRes.thinking, "Block 1\n\nBlock 2");
    assert.equal(streamRes.text, "Done.");

    const jsonRes = await readAnthropicMessagesJson(
      new Response(
        JSON.stringify({
          content: [
            { type: "thinking", thinking: "Block 1", signature: "SIG_BLOCK_1" },
            { type: "redacted_thinking", data: "REDACTED_BLOB" },
            { type: "thinking", thinking: "Block 2", signature: "SIG_BLOCK_2" },
            { type: "text", text: "Final text" },
          ],
          stop_reason: "end_turn",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
      () => 100,
      0,
      10,
    );
    assert.equal(jsonRes.thinking, "Block 1\n\nBlock 2");
    assert.equal(jsonRes.thinking?.includes("SIG_BLOCK"), false);
    assert.equal(jsonRes.thinking?.includes("REDACTED_BLOB"), false);
  });

  it("captures bounded ACP thought chunks and ignores non-thought updates", () => {
    const capture = acpThoughtCapture();
    assert.equal(
      capture.record({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "visible reply" },
      }),
      false,
    );
    assert.equal(
      capture.record({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Checking diff. " },
      }),
      true,
    );
    assert.equal(
      capture.record({
        sessionUpdate: "thought_chunk",
        text: "Looks clean.",
      }),
      true,
    );
    assert.equal(capture.finish(), "Checking diff. Looks clean.");
  });
});
