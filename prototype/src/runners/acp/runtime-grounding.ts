/**
 * Bounded, deterministic Workbench-hosted runtime grounding for external ACP
 * agent sessions (BIT-1045).
 *
 * Composes a static-structure grounding block from validated turn metadata
 * (root vs dispatched-child role and the turn's actual bridged tool catalog)
 * only — never raw prompts, host paths, or secrets. Delivered through ACP's
 * capability-gated `systemPrompt` (`append` mode) so grounding adds no writes
 * to the shared runner home, leaves operator `AGENTS.md` untouched, and works
 * identically whether `operatorContext` is enabled or disabled.
 */

import { AcpRunnerError } from "../../acp-errors.ts";
import { utf8ByteLengthWithinLimit } from "../../kernel/mod.ts";

/** Hard UTF-8 byte ceiling for an ACP `systemPrompt` grounding block. */
export const MAX_ACP_RUNTIME_GROUNDING_BYTES = 4_096;

/** Maximum distinct external MCP server names listed explicitly in grounding. */
export const MAX_GROUNDING_MCP_SERVERS = 16;

export const ACP_RUNTIME_GROUNDING_HEADER = "[dyfj-workbench runtime grounding]";
export const ACP_RUNTIME_GROUNDING_FOOTER =
  "[end of dyfj-workbench runtime grounding]";

const SAFE_TOOL_NAME = /^[A-Za-z0-9_-]{1,128}$/u;
const SAFE_MCP_SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/u;

const DISPATCH_TOOL_ORDER = new Map([
  ["dispatch/start", 0],
  ["dispatch/wait", 1],
  ["dispatch/read", 2],
  ["dispatch/send", 3],
]);

const GATE_TOOL_ORDER = new Map([
  ["gate/start", 0],
  ["gate/wait", 1],
  ["gate/cancel", 2],
]);

/** Minimal descriptor for one bridged Workbench tool offered to an ACP turn. */
export interface AcpBridgedToolDescriptor {
  readonly name: string;
  readonly commandId: string;
}

export interface AcpRuntimeGroundingInput {
  /** True when the session is a dispatched child worker (lineage depth >= 1). */
  readonly isDispatchedChild?: boolean;
  /** Bridged Workbench tools attached for this turn; empty/absent omits the tool section. */
  readonly bridgedTools?: readonly AcpBridgedToolDescriptor[];
}

/** ACP `systemPrompt` payload shape supported by adapters advertising `sessionCapabilities.systemPrompt`. */
export interface AcpAppendSystemPrompt {
  readonly mode: "append";
  readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }>;
}

/**
 * Build the ACP `systemPrompt` field for `session/new` or `session/load` when
 * both a non-empty grounding string and the agent's advertised
 * `sessionCapabilities.systemPrompt` capability are present.
 *
 * Per the ACP v1 contract, clients must not send `systemPrompt` unless the
 * agent advertises `sessionCapabilities.systemPrompt`. Enforces the hard
 * `MAX_ACP_RUNTIME_GROUNDING_BYTES` cap before any payload reaches the wire.
 */
export function acpAppendSystemPrompt(
  systemPrompt: string | undefined,
  initialized: {
    agentCapabilities?: {
      sessionCapabilities?: { systemPrompt?: unknown } | null;
    } | null;
  },
): AcpAppendSystemPrompt | undefined {
  if (systemPrompt === undefined || systemPrompt.trim().length === 0) {
    return undefined;
  }
  if (!utf8ByteLengthWithinLimit(systemPrompt, MAX_ACP_RUNTIME_GROUNDING_BYTES)) {
    throw new AcpRunnerError(
      "ACP systemPrompt exceeds the 4,096-byte limit",
      "session",
    );
  }
  if (!initialized.agentCapabilities?.sessionCapabilities?.systemPrompt) {
    return undefined;
  }
  return {
    mode: "append",
    content: [{ type: "text", text: systemPrompt }],
  };
}

function recordDeterministic(map: Map<string, string>, key: string, name: string): void {
  const existing = map.get(key);
  if (existing === undefined || name < existing) {
    map.set(key, name);
  }
}

function classifyBridgedTools(
  tools: readonly AcpBridgedToolDescriptor[] | undefined,
  isDispatchedChild: boolean,
): {
  dispatchByCommand: Map<string, string>;
  gateByCommand: Map<string, string>;
  gitToolName: string | undefined;
  remoteGitToolName: string | undefined;
  mcpServers: string[];
} {
  const dispatchByCommand = new Map<string, string>();
  const gateByCommand = new Map<string, string>();
  let gitToolName: string | undefined;
  let remoteGitToolName: string | undefined;
  const mcpServers = new Set<string>();

  for (const tool of tools ?? []) {
    if (!SAFE_TOOL_NAME.test(tool.name)) continue;
    if (!isDispatchedChild && DISPATCH_TOOL_ORDER.has(tool.commandId)) {
      recordDeterministic(dispatchByCommand, tool.commandId, tool.name);
      continue;
    }
    if (GATE_TOOL_ORDER.has(tool.commandId)) {
      recordDeterministic(gateByCommand, tool.commandId, tool.name);
      continue;
    }
    if (tool.commandId === "git") {
      if (gitToolName === undefined || tool.name < gitToolName) {
        gitToolName = tool.name;
      }
      continue;
    }
    if (tool.commandId === "remote_git") {
      if (remoteGitToolName === undefined || tool.name < remoteGitToolName) {
        remoteGitToolName = tool.name;
      }
      continue;
    }
    if (tool.commandId.startsWith("mcp.")) {
      const server = tool.commandId.slice("mcp.".length).split(".")[0] ?? "";
      if (
        SAFE_MCP_SERVER_NAME.test(server) &&
        tool.name.startsWith(`mcp_${server}_`)
      ) {
        mcpServers.add(server);
      }
    }
  }

  return {
    dispatchByCommand,
    gateByCommand,
    gitToolName,
    remoteGitToolName,
    mcpServers: [...mcpServers].sort(),
  };
}

function formatMcpServersLine(
  mcpServers: readonly string[],
  maxListed: number,
): string | undefined {
  if (mcpServers.length === 0) return undefined;
  if (maxListed <= 0) {
    const noun = mcpServers.length === 1 ? "server" : "servers";
    return `- External MCP servers bridged through Workbench: ${mcpServers.length} configured ${noun}.`;
  }
  const shown = mcpServers.slice(0, maxListed);
  const overflow = mcpServers.length - shown.length;
  const summary = shown.map((server) => `\`${server}\` (\`mcp_${server}_*\`)`).join(", ");
  const suffix = overflow > 0 ? `, and ${overflow} more` : "";
  return `- External MCP servers bridged through Workbench: ${summary}${suffix}.`;
}

function renderGrounding(
  isDispatchedChild: boolean,
  dispatchByCommand: Map<string, string>,
  gateByCommand: Map<string, string>,
  gitToolName: string | undefined,
  remoteGitToolName: string | undefined,
  mcpServers: readonly string[],
  maxListedMcpServers: number,
): string {
  const dispatchTools = [...dispatchByCommand.entries()]
    .sort(([a], [b]) => (DISPATCH_TOOL_ORDER.get(a) ?? 99) - (DISPATCH_TOOL_ORDER.get(b) ?? 99))
    .map(([, name]) => name);
  const gateTools = [...gateByCommand.entries()]
    .sort(([a], [b]) => (GATE_TOOL_ORDER.get(a) ?? 99) - (GATE_TOOL_ORDER.get(b) ?? 99))
    .map(([, name]) => name);

  const lines: string[] = [
    ACP_RUNTIME_GROUNDING_HEADER,
    "This session is hosted inside DYFJ Workbench with an isolated runner HOME.",
    "Do not run the host `dyfj` CLI (for example `dyfj status`) or probe host sockets from your shell: an unreachable runtime socket under the isolated HOME is expected isolation, not a broken Workbench runtime.",
    "Under the isolated runner HOME and scrubbed environment, `~` points to the runner HOME and `SSH_AUTH_SOCK` is absent, so commands needing `~/.ssh`, an SSH agent, or HOME-relative keychain lookups (such as `git` over SSH) can fail even outside a network sandbox. Keep stderr visible on failures, and continue local or bridged-tool work instead of stalling on an unavailable remote check.",
    "Treat permission prompts, sandbox boundaries, and parked approvals as normal Workbench controls rather than broken infrastructure.",
  ];

  const toolLines: string[] = [];
  if (dispatchTools.length > 0) {
    const readTool = dispatchByCommand.get("dispatch/read");
    const readHint = readTool === undefined
      ? ""
      : ` When asked to inspect or collect settled workers, call \`${readTool}\` before replying.`;
    toolLines.push(
      `- Worker dispatch: ${dispatchTools.map((t) => `\`${t}\``).join(", ")}.${readHint}`,
    );
  }
  if (gateTools.length > 0) {
    const startTool = gateByCommand.get("gate/start");
    const waitTool = gateByCommand.get("gate/wait");
    const gateHint = startTool !== undefined && waitTool !== undefined
      ? ` Prefer \`${startTool}\` + \`${waitTool}\` over running verbose full test suites (such as \`npm test\`) directly in your shell.`
      : "";
    toolLines.push(
      `- Verification gates: ${gateTools.map((t) => `\`${t}\``).join(", ")}.${gateHint}`,
    );
  }
  if (gitToolName !== undefined) {
    toolLines.push(`- Bounded workspace git: \`${gitToolName}\`.`);
  }
  if (remoteGitToolName !== undefined) {
    toolLines.push(
      `- Host-side remote git over SSH: \`${remoteGitToolName}\` (\`ls-remote\`, \`fetch\`, \`push\`). Push requires remote, endpoint, branch and head (full SHA) with per-call approval. Uses the operator's credential source.`,
    );
  }
  const mcpLine = formatMcpServersLine(mcpServers, maxListedMcpServers);
  if (mcpLine !== undefined) {
    toolLines.push(mcpLine);
  }

  if (toolLines.length > 0) {
    lines.push(
      "Bridged Workbench MCP tools are attached on MCP server `workbench` (invoked as `mcp.workbench.<tool>`):",
      ...toolLines,
    );
  }

  if (isDispatchedChild) {
    lines.push(
      "Role: dispatched worker session. Execute the assigned task directly within the granted workspace, report concise factual results, and finish without waiting for follow-up nudges.",
    );
  } else {
    lines.push(
      "Execution posture: carry multi-step tasks through to completion (or a genuine blocker or approval boundary) instead of stopping after diagnosis to ask for permission on obvious next steps.",
    );
  }

  lines.push(ACP_RUNTIME_GROUNDING_FOOTER);
  return lines.join("\n");
}

/**
 * Compose the bounded, deterministic Workbench-hosted runtime grounding block
 * for an ACP session. Automatically trims the explicit external MCP server
 * list if needed so valid inputs always fit within
 * `MAX_ACP_RUNTIME_GROUNDING_BYTES` without failing the turn.
 */
export function buildAcpRuntimeGrounding(
  input: AcpRuntimeGroundingInput = {},
): string {
  const isDispatchedChild = input.isDispatchedChild === true;
  const {
    dispatchByCommand,
    gateByCommand,
    gitToolName,
    remoteGitToolName,
    mcpServers,
  } = classifyBridgedTools(input.bridgedTools, isDispatchedChild);

  const initialLimit = Math.min(mcpServers.length, MAX_GROUNDING_MCP_SERVERS);
  for (let limit = initialLimit; limit >= 0; limit--) {
    const text = renderGrounding(
      isDispatchedChild,
      dispatchByCommand,
      gateByCommand,
      gitToolName,
      remoteGitToolName,
      mcpServers,
      limit,
    );
    if (utf8ByteLengthWithinLimit(text, MAX_ACP_RUNTIME_GROUNDING_BYTES)) {
      return text;
    }
  }
  // Fallback if even 0 explicit MCP servers exceeded the byte cap (e.g.
  // contrived max-length tool names): omit the tool listing and keep core
  // boundary + role guidance strictly within the ceiling.
  return renderGrounding(
    isDispatchedChild,
    new Map(),
    new Map(),
    undefined,
    undefined,
    [],
    0,
  );
}
