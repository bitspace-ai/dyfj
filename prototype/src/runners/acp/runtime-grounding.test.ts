import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AcpRunnerError } from "../../acp-errors.ts";
import {
  ACP_RUNTIME_GROUNDING_FOOTER,
  ACP_RUNTIME_GROUNDING_HEADER,
  acpAppendSystemPrompt,
  buildAcpRuntimeGrounding,
  MAX_ACP_RUNTIME_GROUNDING_BYTES,
  MAX_GROUNDING_MCP_SERVERS,
} from "./runtime-grounding.ts";

describe("buildAcpRuntimeGrounding", () => {
  it("composes bounded baseline grounding with isolation boundary and execution posture when no tools are bridged", () => {
    const text = buildAcpRuntimeGrounding();
    assert.ok(text.startsWith(`${ACP_RUNTIME_GROUNDING_HEADER}\n`));
    assert.ok(text.endsWith(`\n${ACP_RUNTIME_GROUNDING_FOOTER}`));
    assert.ok(Buffer.byteLength(text, "utf8") <= MAX_ACP_RUNTIME_GROUNDING_BYTES);
    assert.match(text, /isolated runner HOME/);
    assert.match(text, /Do not run the host `dyfj` CLI/);
    assert.match(text, /normal Workbench controls/);
    assert.match(text, /carry multi-step tasks through/);
    assert.doesNotMatch(text, /Bridged Workbench MCP tools/);
    assert.doesNotMatch(text, /Worker dispatch:/);
    assert.doesNotMatch(text, /Verification gates:/);
    assert.doesNotMatch(text, /External MCP servers/);
  });

  it("documents host-credential isolation and local continuation under the isolated runner HOME", () => {
    for (const isDispatchedChild of [false, true]) {
      const text = buildAcpRuntimeGrounding({ isDispatchedChild });
      assert.ok(Buffer.byteLength(text, "utf8") <= MAX_ACP_RUNTIME_GROUNDING_BYTES);
      assert.match(text, /`~` points to the runner HOME/);
      assert.match(text, /~\/\.ssh/);
      assert.match(text, /SSH_AUTH_SOCK/);
      assert.match(text, /keychain/);
      assert.match(text, /outside a network sandbox/);
      assert.match(text, /stderr/);
      assert.match(text, /unavailable remote check/);
    }
  });

  it("fits a loaded root turn with all tool groups and 16 MCP servers within the 4,096-byte cap without trimming", () => {
    const servers = Array.from({ length: MAX_GROUNDING_MCP_SERVERS }, (_, i) => {
      const server = `server_${String(i).padStart(2, "0")}`;
      return { name: `mcp_${server}_call`, commandId: `mcp.${server}.call` };
    });
    const text = buildAcpRuntimeGrounding({
      bridgedTools: [
        { name: "dispatch_start", commandId: "dispatch/start" },
        { name: "dispatch_wait", commandId: "dispatch/wait" },
        { name: "dispatch_read", commandId: "dispatch/read" },
        { name: "dispatch_send", commandId: "dispatch/send" },
        { name: "gate_start", commandId: "gate/start" },
        { name: "gate_wait", commandId: "gate/wait" },
        { name: "gate_cancel", commandId: "gate/cancel" },
        { name: "git", commandId: "git" },
        ...servers,
      ],
    });
    assert.ok(Buffer.byteLength(text, "utf8") <= MAX_ACP_RUNTIME_GROUNDING_BYTES);
    assert.match(text, /`server_15` \(`mcp_server_15_\*`\)/);
    assert.doesNotMatch(text, /and \d+ more/);
  });

  it("includes only the bridged tool groups actually attached for the turn", () => {
    const text = buildAcpRuntimeGrounding({
      bridgedTools: [
        { name: "dispatch_send", commandId: "dispatch/send" },
        { name: "dispatch_start", commandId: "dispatch/start" },
        { name: "dispatch_read", commandId: "dispatch/read" },
        { name: "dispatch_wait", commandId: "dispatch/wait" },
        { name: "gate_wait", commandId: "gate/wait" },
        { name: "gate_start", commandId: "gate/start" },
        { name: "gate_cancel", commandId: "gate/cancel" },
        { name: "git", commandId: "git" },
        { name: "mcp_rex_capture_pane", commandId: "mcp.rex.capture_pane" },
        { name: "mcp_linear_get_issue", commandId: "mcp.linear.get_issue" },
        { name: "mcp_linear_save_issue", commandId: "mcp.linear.save_issue" },
      ],
    });
    assert.match(text, /MCP server `workbench` \(invoked as `mcp\.workbench\.<tool>`\)/);
    assert.match(
      text,
      /Worker dispatch: `dispatch_start`, `dispatch_wait`, `dispatch_read`, `dispatch_send`\./,
    );
    assert.match(text, /call `dispatch_read` before replying/);
    assert.match(
      text,
      /Verification gates: `gate_start`, `gate_wait`, `gate_cancel`\./,
    );
    assert.match(text, /Prefer `gate_start` \+ `gate_wait` over running verbose full test suites/);
    assert.match(text, /Bounded workspace git: `git`\./);
    assert.match(
      text,
      /External MCP servers bridged through Workbench: `linear` \(`mcp_linear_\*`\), `rex` \(`mcp_rex_\*`\)\./,
    );
  });

  it("names the host-side remote git tool only when it is attached", () => {
    const without = buildAcpRuntimeGrounding({
      bridgedTools: [{ name: "git", commandId: "git" }],
    });
    assert.doesNotMatch(without, /remote git/i);
    const withRemote = buildAcpRuntimeGrounding({
      bridgedTools: [
        { name: "git", commandId: "git" },
        { name: "remote_git", commandId: "remote_git" },
      ],
    });
    assert.match(withRemote, /Host-side remote git over SSH: `remote_git`/);
    assert.match(withRemote, /`push`.*remote, endpoint, branch and head.*approval/u);
    assert.ok(
      Buffer.byteLength(withRemote, "utf8") <= MAX_ACP_RUNTIME_GROUNDING_BYTES,
    );
  });

  it("omits tool-specific guidance when the referenced tools are not attached", () => {
    const partial = buildAcpRuntimeGrounding({
      bridgedTools: [
        { name: "dispatch_start", commandId: "dispatch/start" },
        { name: "gate_cancel", commandId: "gate/cancel" },
        // Tool name does not match mcp_<server>_* prefix; ignored rather than advertising a mismatched pattern.
        { name: "renamed_tool", commandId: "mcp.other.ping" },
      ],
    });
    assert.match(partial, /Worker dispatch: `dispatch_start`\./);
    assert.doesNotMatch(partial, /dispatch_read/);
    assert.match(partial, /Verification gates: `gate_cancel`\./);
    assert.doesNotMatch(partial, /Prefer `gate_start`/);
    assert.doesNotMatch(partial, /External MCP servers/);
  });

  it("is deterministic regardless of input tool ordering, including duplicate commandIds", () => {
    const a = buildAcpRuntimeGrounding({
      bridgedTools: [
        { name: "git", commandId: "git" },
        { name: "mcp_rex_list", commandId: "mcp.rex.list" },
        { name: "mcp_linear_get", commandId: "mcp.linear.get" },
        { name: "gate_wait_z", commandId: "gate/wait" },
        { name: "gate_wait_a", commandId: "gate/wait" },
        { name: "gate_start", commandId: "gate/start" },
      ],
    });
    const b = buildAcpRuntimeGrounding({
      bridgedTools: [
        { name: "gate_start", commandId: "gate/start" },
        { name: "gate_wait_a", commandId: "gate/wait" },
        { name: "mcp_linear_get", commandId: "mcp.linear.get" },
        { name: "gate_wait_z", commandId: "gate/wait" },
        { name: "mcp_rex_list", commandId: "mcp.rex.list" },
        { name: "git", commandId: "git" },
      ],
    });
    assert.equal(a, b);
    assert.match(a, /`gate_wait_a`/);
  });

  it("omits dispatch tools and uses worker posture for dispatched child sessions", () => {
    const text = buildAcpRuntimeGrounding({
      isDispatchedChild: true,
      bridgedTools: [
        { name: "dispatch_start", commandId: "dispatch/start" },
        { name: "git", commandId: "git" },
      ],
    });
    assert.doesNotMatch(text, /Worker dispatch:/);
    assert.match(text, /Bounded workspace git: `git`/);
    assert.match(text, /Role: dispatched worker session\./);
    assert.doesNotMatch(text, /Execution posture:/);
  });

  it("ignores unsafe names and trims worst-case long server/tool names within the 4,096-byte cap", () => {
    const longServers = Array.from({ length: MAX_GROUNDING_MCP_SERVERS + 5 }, (_, i) => {
      const server = `srv_${String(i).padStart(2, "0")}_${"a".repeat(56)}`;
      return { name: `mcp_${server}_ping`, commandId: `mcp.${server}.ping` };
    });
    const text = buildAcpRuntimeGrounding({
      bridgedTools: [
        { name: `dispatch_start_${"x".repeat(110)}`, commandId: "dispatch/start" },
        { name: `dispatch_wait_${"x".repeat(110)}`, commandId: "dispatch/wait" },
        { name: `dispatch_read_${"x".repeat(110)}`, commandId: "dispatch/read" },
        { name: `dispatch_send_${"x".repeat(110)}`, commandId: "dispatch/send" },
        { name: `gate_start_${"y".repeat(110)}`, commandId: "gate/start" },
        { name: `gate_wait_${"y".repeat(110)}`, commandId: "gate/wait" },
        { name: `gate_cancel_${"y".repeat(110)}`, commandId: "gate/cancel" },
        ...longServers,
        { name: "bad\nname", commandId: "git" },
        { name: "mcp_bad_tool", commandId: "mcp.bad server!.tool" },
      ],
    });
    assert.ok(Buffer.byteLength(text, "utf8") <= MAX_ACP_RUNTIME_GROUNDING_BYTES);
    assert.ok(text.startsWith(`${ACP_RUNTIME_GROUNDING_HEADER}\n`));
    assert.ok(text.endsWith(`\n${ACP_RUNTIME_GROUNDING_FOOTER}`));
    assert.doesNotMatch(text, /bad\nname/);
    assert.doesNotMatch(text, /bad server!/);
    assert.doesNotMatch(text, /Bounded workspace git/);
  });
});

describe("acpAppendSystemPrompt", () => {
  it("returns append-mode systemPrompt only when advertised, and rejects oversize payloads", () => {
    assert.deepEqual(
      acpAppendSystemPrompt("grounding text", {
        agentCapabilities: { sessionCapabilities: { systemPrompt: {} } },
      }),
      {
        mode: "append",
        content: [{ type: "text", text: "grounding text" }],
      },
    );
    assert.equal(
      acpAppendSystemPrompt("grounding text", {
        agentCapabilities: { sessionCapabilities: {} },
      }),
      undefined,
    );
    assert.equal(
      acpAppendSystemPrompt("   ", {
        agentCapabilities: { sessionCapabilities: { systemPrompt: {} } },
      }),
      undefined,
    );
    assert.equal(
      acpAppendSystemPrompt(undefined, {
        agentCapabilities: { sessionCapabilities: { systemPrompt: {} } },
      }),
      undefined,
    );
    assert.throws(
      () =>
        acpAppendSystemPrompt("x".repeat(MAX_ACP_RUNTIME_GROUNDING_BYTES + 1), {
          agentCapabilities: { sessionCapabilities: { systemPrompt: {} } },
        }),
      (error: unknown) => error instanceof AcpRunnerError && error.phase === "session",
    );
  });
});
