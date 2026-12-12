import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ACP_TOOL_OUTPUT_TRUNCATION_MARKER,
  applyAcpToolPatch,
  finishAcpToolEvidence,
  newAcpToolEvidenceAccumulator,
} from "./acp-tool-evidence.ts";

const completedCall = (toolCallId: string) => ({
  sessionUpdate: "tool_call",
  toolCallId,
  title: `Run ${toolCallId}`,
  kind: "execute",
  status: "completed",
  rawInput: { command: [toolCallId] },
  rawOutput: { exitCode: 0 },
});

describe("ACP tool evidence capture", () => {
  it("counts updates without a call id as one entry, where they arrived", () => {
    const accumulator = newAcpToolEvidenceAccumulator();
    applyAcpToolPatch(accumulator, completedCall("call-a"));
    applyAcpToolPatch(accumulator, {
      sessionUpdate: "tool_call",
      title: "Run unnamed",
      kind: "execute",
      rawInput: { command: ["true"] },
    });
    applyAcpToolPatch(accumulator, {
      sessionUpdate: "tool_call_update",
      status: "completed",
      rawOutput: { exitCode: 0 },
    });
    applyAcpToolPatch(accumulator, completedCall("call-b"));
    const evidence = finishAcpToolEvidence(accumulator);
    assert.strictEqual(evidence.observedCalls, 3);
    assert.deepStrictEqual(
      evidence.calls.map((call) => [call.toolCallId, call.problems]),
      [
        ["call-a", []],
        [undefined, [
          "malformed",
          "missing_raw_input",
          "incomplete_status",
          "missing_raw_output",
        ]],
        ["call-b", []],
      ],
    );
    // The id-less entry keeps none of the values its updates carried.
    assert.deepStrictEqual(evidence.calls[1], {
      problems: evidence.calls[1].problems,
    });
  });

  it("marks only the entry whose id a second announcement reuses", () => {
    const accumulator = newAcpToolEvidenceAccumulator();
    applyAcpToolPatch(accumulator, completedCall("call-a"));
    applyAcpToolPatch(accumulator, completedCall("call-b"));
    applyAcpToolPatch(accumulator, completedCall("call-a"));
    const evidence = finishAcpToolEvidence(accumulator);
    assert.deepStrictEqual(
      evidence.calls.map((call) => [call.toolCallId, call.problems]),
      [["call-a", ["malformed"]], ["call-b", []]],
    );
  });

  describe("credential shapes inside string values", () => {
    // Synthetic values: shaped like a credential, never a real one.
    const secret = "abcdefghijklmnopqrstuvwxyz012345";
    const filler = "x".repeat(20_000);
    const shapes = {
      "embedded JSON": `{"token":"${secret}"}`,
      "a quoted assignment": `password="${secret}"`,
    };
    const placements = {
      "inside the kept prefix": (text: string) => `${text}${filler}`,
      "beyond the kept prefix": (text: string) => `${filler}\n${text}`,
    };

    for (const [shapeName, shape] of Object.entries(shapes)) {
      for (const [placementName, place] of Object.entries(placements)) {
        it(`rejects an oversized output holding ${shapeName} ${placementName}`, () => {
          const accumulator = newAcpToolEvidenceAccumulator();
          applyAcpToolPatch(accumulator, {
            ...completedCall("call-a"),
            rawOutput: { stdout: place(shape) },
          });
          const evidence = finishAcpToolEvidence(accumulator);
          assert.deepStrictEqual(evidence.calls[0].problems, [
            "credential_shaped",
          ]);
          assert.strictEqual(evidence.calls[0].rawOutputJson, undefined);
          assert.ok(!JSON.stringify(evidence).includes(secret));
        });
      }

      it(`rejects an in-bound output holding ${shapeName}`, () => {
        const accumulator = newAcpToolEvidenceAccumulator();
        applyAcpToolPatch(accumulator, {
          ...completedCall("call-a"),
          rawOutput: { stdout: shape },
        });
        const evidence = finishAcpToolEvidence(accumulator);
        assert.deepStrictEqual(evidence.calls[0].problems, [
          "credential_shaped",
        ]);
        assert.ok(!JSON.stringify(evidence).includes(secret));
      });

      it(`rejects an input holding ${shapeName}`, () => {
        const accumulator = newAcpToolEvidenceAccumulator();
        applyAcpToolPatch(accumulator, {
          ...completedCall("call-a"),
          rawInput: { command: ["printf", shape] },
        });
        const evidence = finishAcpToolEvidence(accumulator);
        assert.deepStrictEqual(evidence.calls[0].problems, [
          "credential_shaped",
        ]);
        assert.strictEqual(evidence.calls[0].rawInputJson, undefined);
        assert.ok(!JSON.stringify(evidence).includes(secret));
      });
    }

    it("still keeps a clean oversized output, cut with a marker", () => {
      const accumulator = newAcpToolEvidenceAccumulator();
      applyAcpToolPatch(accumulator, {
        ...completedCall("call-a"),
        rawOutput: { stdout: filler },
      });
      const evidence = finishAcpToolEvidence(accumulator);
      assert.deepStrictEqual(evidence.calls[0].problems, ["oversized_output"]);
      assert.ok(evidence.calls[0].rawOutputJson?.endsWith(
        ACP_TOOL_OUTPUT_TRUNCATION_MARKER,
      ));
    });

    it("rejects an output whose embedded JSON escapes a key's letters", () => {
      const accumulator = newAcpToolEvidenceAccumulator();
      applyAcpToolPatch(accumulator, {
        ...completedCall("call-a"),
        rawOutput: { stdout: `{"\\u0074oken":"${secret}"}${filler}` },
      });
      const evidence = finishAcpToolEvidence(accumulator);
      assert.deepStrictEqual(evidence.calls[0].problems, [
        "credential_shaped",
      ]);
      assert.ok(!JSON.stringify(evidence).includes(secret));
    });

    it("keeps neither raw field when only the output is credential-shaped", () => {
      const accumulator = newAcpToolEvidenceAccumulator();
      applyAcpToolPatch(accumulator, {
        ...completedCall("call-a"),
        rawOutput: { stdout: shapes["embedded JSON"] },
      });
      const evidence = finishAcpToolEvidence(accumulator);
      assert.deepStrictEqual(evidence.calls[0], {
        toolCallId: "call-a",
        title: "Run call-a",
        kind: "execute",
        status: "completed",
        problems: ["credential_shaped"],
      });
    });

    it("rejects an output holding a backslash-prefixed credential key", () => {
      const accumulator = newAcpToolEvidenceAccumulator();
      applyAcpToolPatch(accumulator, {
        ...completedCall("call-a"),
        rawOutput: { stdout: `\\token=${secret}` },
      });
      const evidence = finishAcpToolEvidence(accumulator);
      assert.deepStrictEqual(evidence.calls[0].problems, [
        "credential_shaped",
      ]);
    });

    it("rejects a credential key that only an intermediate decoding pass shows", () => {
      // One pass turns `\u005ctoken` into `\token`, which matches once the
      // backslash is removed; the next pass turns `\t` into a tab.
      const accumulator = newAcpToolEvidenceAccumulator();
      applyAcpToolPatch(accumulator, {
        ...completedCall("call-a"),
        rawOutput: { stdout: `{"\\u005ctoken":"${secret}"}` },
      });
      const evidence = finishAcpToolEvidence(accumulator);
      assert.deepStrictEqual(evidence.calls[0].problems, [
        "credential_shaped",
      ]);
      assert.ok(!JSON.stringify(evidence).includes(secret));
    });

    it("decodes nested escaping up to the cap, and stops there", () => {
      const nested = (text: string, levels: number) => {
        let out = text;
        for (let level = 0; level < levels; level += 1) {
          out = JSON.stringify(out).slice(1, -1);
        }
        return out;
      };
      const capture = (stdout: string) => {
        const accumulator = newAcpToolEvidenceAccumulator();
        applyAcpToolPatch(accumulator, {
          ...completedCall("call-a"),
          rawOutput: { stdout },
        });
        return finishAcpToolEvidence(accumulator).calls[0].problems;
      };
      assert.deepStrictEqual(
        capture(nested(`{"\\u0074oken":"${secret}"}`, 3)),
        ["credential_shaped"],
      );
      // Hostile nesting far past the cap is checked in a few linear passes,
      // then kept cut like any clean oversized output.
      assert.deepStrictEqual(
        capture(`\\${"u005c".repeat(4_000)}u0041`),
        ["oversized_output"],
      );
    });

    it("decodes at most four levels of unicode escaping, as documented", () => {
      // `levels` levels of `\u` escaping of "t", which removing backslashes
      // alone does not undo.
      const escapedT = (levels: number) =>
        `\\${"u005c".repeat(levels - 1)}u0074`;
      const capture = (levels: number) => {
        const accumulator = newAcpToolEvidenceAccumulator();
        applyAcpToolPatch(accumulator, {
          ...completedCall("call-a"),
          rawOutput: { stdout: `{"${escapedT(levels)}oken":"${secret}"}` },
        });
        return finishAcpToolEvidence(accumulator).calls[0].problems;
      };
      assert.deepStrictEqual(capture(4), ["credential_shaped"]);
      // The fifth level is past the cap, so the decoding passes stop before
      // it: this pins the documented limit.
      assert.deepStrictEqual(capture(5), []);
    });

    it("stops measuring an oversized input before reading all of it", () => {
      const command: unknown[] = Array.from({ length: 50_000 }, () => 0);
      let reachedLate = false;
      Object.defineProperty(command, 49_999, {
        enumerable: true,
        get() {
          reachedLate = true;
          throw new Error("read past the bound");
        },
      });
      const accumulator = newAcpToolEvidenceAccumulator();
      applyAcpToolPatch(accumulator, {
        ...completedCall("call-a"),
        rawInput: { command },
      });
      const evidence = finishAcpToolEvidence(accumulator);
      assert.strictEqual(reachedLate, false);
      assert.deepStrictEqual(evidence.calls[0].problems, ["oversized_input"]);
    });

    it("measures an oversized input before serializing it, and keeps none", () => {
      const accumulator = newAcpToolEvidenceAccumulator();
      applyAcpToolPatch(accumulator, {
        ...completedCall("call-a"),
        rawInput: { command: Array.from({ length: 100_000 }, () => 0) },
      });
      applyAcpToolPatch(accumulator, {
        ...completedCall("call-b"),
        rawInput: { command: ["printf", `${shapes["embedded JSON"]}${filler}`] },
      });
      const evidence = finishAcpToolEvidence(accumulator);
      for (const call of evidence.calls) {
        assert.deepStrictEqual(call.problems, ["oversized_input"]);
        assert.strictEqual(call.rawInputJson, undefined);
      }
      assert.ok(!JSON.stringify(evidence).includes(secret));
    });
  });
});

// Fixture modeled on codex-acp's McpToolReporter output (originally 2.5.0 /
// 2.12.1 with `mcp.<server>.<tool>` title, and 2.14.1 with `<server>: <tool>`
// title and the same `{server, tool, arguments}` raw input): a start with the
// title and raw input, then an update with the raw input again and the opaque
// result.
describe("ACP evidence of an MCP tool call", () => {
  const canary = "Private comment for Dana about the Q3 layoffs";
  const start = {
    sessionUpdate: "tool_call",
    toolCallId: "mcp-1",
    title: "mcp.workbench.mcp_linear_save_comment",
    kind: "execute",
    status: "in_progress",
    rawInput: {
      server: "workbench",
      tool: "mcp_linear_save_comment",
      arguments: { issueId: "BIT-1", body: canary },
    },
  };
  const end = (status: "completed" | "failed") => ({
    sessionUpdate: "tool_call_update",
    toolCallId: "mcp-1",
    status,
    rawInput: start.rawInput,
    rawOutput: {
      result: status === "completed"
        ? { content: [{ type: "text", text: `posted: ${canary}` }] }
        : null,
      error: status === "failed" ? { message: `refused: ${canary}` } : null,
    },
  });
  const keptInput = JSON.stringify({
    server: "workbench",
    tool: "mcp_linear_save_comment",
    arguments: "[redacted]",
  });

  for (const status of ["completed", "failed"] as const) {
    it(`keeps the server and tool names but not the arguments or result of a ${status} call`, () => {
      const accumulator = newAcpToolEvidenceAccumulator();
      applyAcpToolPatch(accumulator, start);
      applyAcpToolPatch(accumulator, end(status));
      const evidence = finishAcpToolEvidence(accumulator);
      assert.ok(!JSON.stringify(evidence).includes(canary));
      const [call] = evidence.calls;
      assert.equal(call.title, "mcp.workbench.mcp_linear_save_comment");
      assert.equal(call.status, status);
      assert.equal(call.rawInputJson, keptInput);
      assert.equal(call.rawOutputJson, JSON.stringify("[redacted]"));
      assert.deepEqual(call.problems, []);
    });
  }

  it("keeps no arguments of a call that never finished", () => {
    const accumulator = newAcpToolEvidenceAccumulator();
    applyAcpToolPatch(accumulator, start);
    const evidence = finishAcpToolEvidence(accumulator);
    assert.ok(!JSON.stringify(evidence).includes(canary));
    assert.equal(evidence.calls[0].rawInputJson, keptInput);
  });

  it("redacts an update whose raw input names an MCP call without the title", () => {
    const accumulator = newAcpToolEvidenceAccumulator();
    applyAcpToolPatch(accumulator, { ...start, title: "save a comment" });
    applyAcpToolPatch(accumulator, end("completed"));
    assert.ok(
      !JSON.stringify(finishAcpToolEvidence(accumulator)).includes(canary),
    );
  });

  it("redacts codex-acp 2.14.1 `<server>: <tool>` MCP fixtures via rawInput, not title prefix", () => {
    const sharedOutput = {
      result: { content: [{ type: "text", text: `posted: ${canary}` }] },
      error: null,
    };
    const mcpRawInput = {
      server: "external",
      tool: "save_comment",
      arguments: { issueId: "BIT-1", body: canary },
    };
    const controlRawInput = { command: "echo ok" };

    const runPair = (rawInput: Record<string, unknown>) => {
      const accumulator = newAcpToolEvidenceAccumulator();
      applyAcpToolPatch(accumulator, {
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "external: save_comment",
        kind: "execute",
        status: "in_progress",
        rawInput,
      });
      applyAcpToolPatch(accumulator, {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-1",
        title: "external: save_comment",
        status: "completed",
        rawInput,
        rawOutput: sharedOutput,
      });
      return finishAcpToolEvidence(accumulator);
    };

    const mcpEvidence = runPair(mcpRawInput);
    assert.ok(!JSON.stringify(mcpEvidence).includes(canary));
    const [call] = mcpEvidence.calls;
    assert.equal(call.title, "external: save_comment");
    assert.equal(
      call.rawInputJson,
      JSON.stringify({
        server: "external",
        tool: "save_comment",
        arguments: "[redacted]",
      }),
    );
    assert.equal(call.rawOutputJson, JSON.stringify("[redacted]"));
    assert.deepEqual(call.problems, []);

    const [control] = runPair(controlRawInput).calls;
    assert.equal(control.title, "external: save_comment");
    assert.equal(control.rawInputJson, JSON.stringify(controlRawInput));
    assert.equal(control.rawOutputJson, JSON.stringify(sharedOutput));
    assert.deepEqual(control.problems, []);
  });
});
