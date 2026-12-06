import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  supersedeEvent,
  unparsedMarkupEvent,
} from "../../../testing/builders/turn-client.ts";
import { fakeIo } from "../../../testing/fakes/fake-io.ts";
import type { CliConfig } from "../args.ts";
import type { Io } from "../io.ts";
import {
  createTurnOutputHandlers,
  formatRuntimeEvent,
  handleTurnRuntimeEvent,
  wrapColumns,
} from "./turn-output.ts";

function cfg(overrides: Partial<CliConfig> = {}): CliConfig {
  return {
    socket: "/tmp/dyfj-test.sock",
    mode: "turn",
    color: false,
    ...overrides,
  };
}

describe("wrapColumns", () => {
  it("falls back to 80 when the width is unknown", () => {
    assert.strictEqual(wrapColumns(undefined), 80);
  });

  it("falls back to 80 when a sizeless pty reports zero columns", () => {
    assert.strictEqual(wrapColumns(0), 80);
  });

  it("caps a wide terminal at 100", () => {
    assert.strictEqual(wrapColumns(140), 100);
  });
});

describe("formatRuntimeEvent", () => {
  it("ignores routine non-tool lifecycle events", () => {
    assert.strictEqual(formatRuntimeEvent({ type: "modelSelected" }), null);
  });

  it("names what a call acted on and how a command exited", () => {
    assert.strictEqual(
      formatRuntimeEvent({
        type: "toolCallStarted",
        commandId: "bash",
        subject: "npm test",
      }),
      "tool: bash npm test started",
    );
    assert.strictEqual(
      formatRuntimeEvent({
        type: "toolCallCompleted",
        commandId: "bash",
        subject: "npm test",
        isError: false,
        durationMs: 40,
        resultStatus: "exit 1",
      }),
      "tool: bash npm test finished (40ms) · exit 1",
    );
    assert.strictEqual(
      formatRuntimeEvent({
        type: "toolCallStarted",
        commandId: "read_file",
        subject: "a\u001b[2J.ts",
      }),
      "tool: read_file a[2J.ts started",
    );
  });

  it("marks an aborted turn", () => {
    assert.strictEqual(
      formatRuntimeEvent({ type: "turnAborted" }),
      "[interrupted]",
    );
  });

  it("marks the handoff call after the tool-step limit", () => {
    assert.strictEqual(
      formatRuntimeEvent({
        type: "toolStepLimitReached",
        maxSteps: 8,
      }),
      "tool: reached 8-step limit; asking the model for a handoff",
    );
  });

  it("names a failed handoff, and leaves a model's handoff to the reply", () => {
    assert.strictEqual(
      formatRuntimeEvent({
        type: "toolStepLimitHandoff",
        maxSteps: 8,
        source: "notice",
      }),
      "tool: the handoff call failed; the reply is the runtime's notice of the last tool calls",
    );
    assert.strictEqual(
      formatRuntimeEvent({
        type: "toolStepLimitHandoff",
        maxSteps: 8,
        source: "model",
      }),
      null,
    );
  });

  it("warns about unparsed markup without model-supplied text", () => {
    const warning = formatRuntimeEvent(unparsedMarkupEvent());
    assert.strictEqual(
      warning,
      "WARNING: unparsed tool-call markup was present (at least 64 unrun tool call(s)); " +
        "no tools were executed from it",
    );
    assert.doesNotMatch(warning, /edit_file|read_file|<tool_call>/);
  });

  it("words a single unrun tool-call block as a call, not an opening", () => {
    const warning = formatRuntimeEvent({
      ...unparsedMarkupEvent(),
      count: 1,
      countIsLowerBound: false,
    });
    assert.strictEqual(
      warning,
      "WARNING: unparsed tool-call markup was present (1 unrun tool call(s)); " +
        "no tools were executed from it",
    );
    assert.doesNotMatch(warning, /unmatched opening/);
  });

  it("renders negotiated memory-recall diagnostics from structured fields", () => {
    assert.strictEqual(
      formatRuntimeEvent({
        type: "memoryRecallNegotiated",
        era: "modern",
        revision: "2026-07-28",
        server: { name: "fixture-memory", version: "1.2.3" },
        extensions: ["fixture.extension"],
      }),
      "Memory recall MCP: era=modern revision=2026-07-28 " +
        "server=fixture-memory@1.2.3 extensions=fixture.extension",
    );
  });

  it("drops malformed recall evidence instead of rendering foreign text", () => {
    assert.strictEqual(
      formatRuntimeEvent({
        type: "memoryRecallNegotiated",
        era: "modern",
        revision: "2026-07-28\nprivate-text",
        extensions: [],
      }),
      null,
    );
  });

  it("drops an over-limit extension list instead of reporting none", () => {
    assert.strictEqual(
      formatRuntimeEvent({
        type: "memoryRecallNegotiated",
        era: "modern",
        revision: "2026-07-28",
        extensions: Array.from(
          { length: 9 },
          (_, index) => `extension.${index}`,
        ),
      }),
      null,
    );
  });

  it("renders a one-line childApprovalParked notice from validated label and session id only", () => {
    assert.strictEqual(
      formatRuntimeEvent({
        type: "childApprovalParked",
        sessionId: "01J00000000000000000000000",
        childSessionId: "01J00000000000000000000001",
        label: "impl",
        prompt: "must-never-render",
      }),
      "impl (child) is waiting for approval: dyfj --session 01J00000000000000000000001",
    );
    assert.strictEqual(
      formatRuntimeEvent({
        type: "childApprovalParked",
        sessionId: "01J00000000000000000000000",
        childSessionId: "01J00000000000000000000001",
        label: "Bad Label!",
      }),
      null,
    );
    assert.strictEqual(
      formatRuntimeEvent({
        type: "childApprovalParked",
        sessionId: "01J00000000000000000000000",
        childSessionId: "not-a-ulid",
        label: "impl",
      }),
      null,
    );
  });

  it("renders a one-line childSettled notice from validated label, session id, and state only", () => {
    for (const state of ["idle", "failed", "cancelled"] as const) {
      assert.strictEqual(
        formatRuntimeEvent({
          type: "childSettled",
          sessionId: "01J00000000000000000000000",
          childSessionId: "01J00000000000000000000001",
          label: "impl",
          state,
          text: "must-never-render",
          workspace: "/tmp/secret-path",
        }),
        `impl (child) settled (${state}): dyfj --session 01J00000000000000000000001`,
      );
    }
    assert.strictEqual(
      formatRuntimeEvent({
        type: "childSettled",
        sessionId: "01J00000000000000000000000",
        childSessionId: "01J00000000000000000000001",
        label: "Bad Label!",
        state: "idle",
      }),
      null,
    );
    assert.strictEqual(
      formatRuntimeEvent({
        type: "childSettled",
        sessionId: "01J00000000000000000000000",
        childSessionId: "not-a-ulid",
        label: "impl",
        state: "idle",
      }),
      null,
    );
    assert.strictEqual(
      formatRuntimeEvent({
        type: "childSettled",
        sessionId: "01J00000000000000000000000",
        childSessionId: "01J00000000000000000000001",
        label: "impl",
        state: "running",
      }),
      null,
    );
  });

  it("renders continuityReconstructing with the same text for every reason, left-out count, singular count, and unknown code", () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [
        { type: "continuityReconstructing", sessionId: "01J00000000000000000000000",
          reason: "durable_resume_failed", priorMessagesProjected: 4, priorMessagesLeftOut: 0 },
        "· agent session replaced: its saved native context could not be verified. Sending 4 earlier messages.",
      ],
      [
        {
          type: "continuityReconstructing",
          sessionId: "01J00000000000000000000000",
          reason: "idle_limit",
          priorMessagesProjected: 4,
          priorMessagesLeftOut: 0,
        },
        "· agent session replaced: it was closed after the idle limit. Sending 4 earlier messages.",
      ],
      [
        {
          type: "continuityReconstructing",
          sessionId: "01J00000000000000000000000",
          reason: "capacity",
          priorMessagesProjected: 4,
          priorMessagesLeftOut: 0,
        },
        "· agent session replaced: it was closed to make room for another session. Sending 4 earlier messages.",
      ],
      [
        {
          type: "continuityReconstructing",
          sessionId: "01J00000000000000000000000",
          reason: "agent_settings_changed",
          priorMessagesProjected: 4,
          priorMessagesLeftOut: 0,
        },
        "· agent session replaced: the model, effort, workspace or another agent setting changed. Sending 4 earlier messages.",
      ],
      [
        {
          type: "continuityReconstructing",
          sessionId: "01J00000000000000000000000",
          reason: "agent_session_failed",
          priorMessagesProjected: 4,
          priorMessagesLeftOut: 0,
        },
        "· agent session replaced: it ended with an error. Sending 4 earlier messages.",
      ],
      [
        {
          type: "continuityReconstructing",
          sessionId: "01J00000000000000000000000",
          reason: "released",
          priorMessagesProjected: 4,
          priorMessagesLeftOut: 0,
        },
        "· agent session replaced: the runtime released it after a one-shot or dispatched turn. Sending 4 earlier messages.",
      ],
      [
        {
          type: "continuityReconstructing",
          sessionId: "01J00000000000000000000000",
          reason: "not_held",
          priorMessagesProjected: 4,
          priorMessagesLeftOut: 0,
        },
        "· agent session replaced: this runtime holds no agent session for it (for example after a restart). Sending 4 earlier messages.",
      ],
      [
        {
          type: "continuityReconstructing",
          sessionId: "01J00000000000000000000000",
          reason: "idle_limit",
          priorMessagesProjected: 20,
          priorMessagesLeftOut: 4,
        },
        "· agent session replaced: it was closed after the idle limit. Sending 20 earlier messages, 4 left out.",
      ],
      [
        {
          type: "continuityReconstructing",
          sessionId: "01J00000000000000000000000",
          reason: "released",
          priorMessagesProjected: 1,
          priorMessagesLeftOut: 0,
        },
        "· agent session replaced: the runtime released it after a one-shot or dispatched turn. Sending 1 earlier message.",
      ],
      [
        {
          type: "continuityReconstructing",
          sessionId: "01J00000000000000000000000",
          reason: "not_held",
          priorMessagesProjected: 1,
          priorMessagesLeftOut: 2,
        },
        "· agent session replaced: this runtime holds no agent session for it (for example after a restart). Sending 1 earlier message, 2 left out.",
      ],
      [
        {
          type: "continuityReconstructing",
          sessionId: "01J00000000000000000000000",
          reason: "future_unknown_code",
          priorMessagesProjected: 3,
          priorMessagesLeftOut: 0,
        },
        "· agent session replaced: reason not reported. Sending 3 earlier messages.",
      ],
    ];

    for (const [event, expected] of cases) {
      assert.strictEqual(formatRuntimeEvent(event), expected);
    }
  });
});

describe("handleTurnRuntimeEvent", () => {
  it("routes the supersede signal to the renderer, not stderr", () => {
    const { io, stdout, stderr } = fakeIo();
    const output = createTurnOutputHandlers(cfg(), io);
    handleTurnRuntimeEvent(supersedeEvent(), output, io);
    assert.ok(
      stdout.join("").includes("retrying with recovered context"),
      `expected stdout.join("") to include "retrying with recovered context"`,
    );
    assert.deepStrictEqual(stderr.length, 0);
  });

  it("a failed handoff leaves the reply to the receipt's notice", () => {
    const { io, stderr } = fakeIo();
    const output = createTurnOutputHandlers(cfg(), io);
    output.onDelta("partial handoff");
    handleTurnRuntimeEvent(
      { type: "toolStepLimitHandoff", maxSteps: 2, source: "notice" },
      output,
      io,
    );
    assert.strictEqual(output.streamed(), false);
    assert.ok(stderr.some((line) => line.includes("the handoff call failed")));

    const model = createTurnOutputHandlers(cfg(), io);
    model.onDelta("the handoff");
    handleTurnRuntimeEvent(
      { type: "toolStepLimitHandoff", maxSteps: 2, source: "model" },
      model,
      io,
    );
    assert.strictEqual(model.streamed(), true);
  });

  it("still renders tool progress lines to stderr", () => {
    const { io, stdout, stderr } = fakeIo();
    const output = createTurnOutputHandlers(cfg(), io);
    handleTurnRuntimeEvent(
      { type: "toolCallStarted", commandId: "bash", callId: "c1" },
      output,
      io,
    );
    assert.deepStrictEqual(
      ["tool: bash started"].filter((item) => !stderr.includes(item)),
      [],
    );
    assert.deepStrictEqual(stdout.length, 0);
  });

  it("renders a refused call as a refusal, with no duration", () => {
    const { io, stderr } = fakeIo();
    const output = createTurnOutputHandlers(cfg(), io);
    handleTurnRuntimeEvent(
      {
        type: "toolCallCompleted",
        commandId: "bash",
        callId: "c1",
        isError: true,
        durationMs: 163376,
        verdict: "approval_denied",
      },
      output,
      io,
    );
    assert.deepStrictEqual(stderr, ["  ⊘ bash not approved"]);
  });

  it("still renders a failed call as a failure, with its duration", () => {
    const { io, stderr } = fakeIo();
    const output = createTurnOutputHandlers(cfg(), io);
    handleTurnRuntimeEvent(
      {
        type: "toolCallCompleted",
        commandId: "bash",
        callId: "c1",
        isError: true,
        durationMs: 40,
      },
      output,
      io,
    );
    assert.deepStrictEqual(stderr, ["tool: bash failed (40ms)"]);
  });

  it("renders a failed call with its one-line reason", () => {
    const { io, stderr } = fakeIo();
    const output = createTurnOutputHandlers(cfg(), io);
    handleTurnRuntimeEvent(
      {
        type: "toolCallCompleted",
        commandId: "mcp.linear.save_comment",
        callId: "c1",
        isError: true,
        durationMs: 1700,
        failureReason: "timed out after 30 s\u001b[2J waiting\nfor the server",
      },
      output,
      io,
    );
    assert.deepStrictEqual(stderr, [
      "tool: mcp.linear.save_comment failed (1700ms): timed out after 30 s[2J waiting for the server",
    ]);
  });

  it("flushes preserved partial text before the interrupted marker", () => {
    const writes: string[] = [];
    const io: Io = {
      out: (text) => writes.push(`out:${text}`),
      err: (line) => writes.push(`err:${line}`),
      readLine: () => Promise.resolve(null),
      close: () => {},
    };
    const output = createTurnOutputHandlers(cfg(), io);
    output.onDelta("unfinished partial line");

    handleTurnRuntimeEvent({ type: "turnAborted" }, output, io);

    assert.strictEqual(writes.some((write) => write.startsWith("out:")), true);
    assert.strictEqual(writes.at(-1), "err:[interrupted]");
  });

  it("renders a context-compression status line to stderr", () => {
    const { io, stderr } = fakeIo();
    const output = createTurnOutputHandlers(cfg(), io);
    handleTurnRuntimeEvent(
      {
        type: "contextCompressed",
        sessionId: "s",
        compressorModelSlug: "qwen3:local",
        trigger: "proactive",
        turnsCompressed: 4,
        tokensBeforeEstimate: 900,
        tokensAfterEstimate: 120,
      },
      output,
      io,
    );
    assert.ok(
      stderr.join("\n").includes("context: compressed 4 elder turn(s)"),
      `expected stderr.join("\\n") to include "context: compressed 4 elder turn(s)"`,
    );
  });

  it("renders the window-fit status lines to stderr", () => {
    const { io, stderr } = fakeIo();
    const output = createTurnOutputHandlers(cfg(), io);
    handleTurnRuntimeEvent(
      {
        type: "toolResultTrimmed",
        sessionId: "s",
        commandId: "read_file",
        callId: "c1",
        contextWindow: 32768,
        keptChars: 8192,
        totalChars: 65536,
      },
      output,
      io,
    );
    handleTurnRuntimeEvent(
      {
        type: "contextFitted",
        sessionId: "s",
        modelSlug: "qwen3:local",
        contextWindow: 32768,
        budgetTokens: 23347,
        estimatedTokensBefore: 47716,
        estimatedTokensAfter: 18200,
        trimmedToolResults: 2,
        compressed: true,
        trigger: "provider_rejected",
      },
      output,
      io,
    );
    assert.ok(
      stderr.join("\n").includes(
        "context: trimmed read_file result to fit the 32768-token window " +
          "(8192 of 65536 characters kept)",
      ),
      `expected stderr.join("\\n") to include "context: trimmed read_file result to fit the 32768-token window " +
        "(8192 of 65536 characters kept)"`,
    );
    assert.ok(
      stderr.join("\n").includes(
        "context: fitted to the 32768-token window after the provider " +
          "rejected the request (~47716 → ~18200 tokens, 2 tool result(s) " +
          "trimmed, elder turns compressed)",
      ),
      `expected stderr.join("\\n") to include "context: fitted to the 32768-token window after the provider " +
        "rejected the request (~47716 → ~18200 tokens, 2 tool result(s) " +
        "trimmed, elder turns compressed)"`,
    );
  });

  // Both clients decode the transport JSON but never schema-validate the frame,
  // so a malformed event payload must be dropped, not dereferenced.
  for (
    const [label, event] of [
      ["null", null],
      ["a number", 42],
      ["a string", "supersedingRetryStarted"],
      ["an array", []],
    ] as [string, unknown][]
  ) {
    it(`drops a malformed event frame (${label}) without throwing`, () => {
      const { io, stdout, stderr } = fakeIo();
      const output = createTurnOutputHandlers(cfg(), io);
      handleTurnRuntimeEvent(event, output, io);
      assert.deepStrictEqual(stdout.length, 0);
      assert.deepStrictEqual(stderr.length, 0);
    });
  }

  it("does not supersede on an event that only fakes the discriminator", () => {
    const { io, stdout } = fakeIo();
    const output = createTurnOutputHandlers(cfg(), io);
    // type matches but the pinned payload fields are absent: not a valid signal.
    handleTurnRuntimeEvent({ type: "supersedingRetryStarted" }, output, io);
    assert.ok(!(stdout.join("")).includes("retrying with recovered context"));
  });

  // reason is an open union: a consumer that does not recognize a future reason
  // must still reset, or it renders the superseded attempt as the answer.
  it("supersedes on an unrecognized reason", () => {
    const { io, stdout } = fakeIo();
    const output = createTurnOutputHandlers(cfg(), io);
    handleTurnRuntimeEvent(
      { ...supersedeEvent(), reason: "some_future_reason" },
      output,
      io,
    );
    assert.ok(
      stdout.join("").includes("retrying with recovered context"),
      `expected stdout.join("") to include "retrying with recovered context"`,
    );
  });

  it("does not supersede on an empty reason", () => {
    const { io, stdout } = fakeIo();
    const output = createTurnOutputHandlers(cfg(), io);
    handleTurnRuntimeEvent({ ...supersedeEvent(), reason: "" }, output, io);
    assert.ok(!(stdout.join("")).includes("retrying with recovered context"));
  });
});
