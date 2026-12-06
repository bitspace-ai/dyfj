import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { describe, it } from "node:test";
import { type AcpExecutionProfile, runAcpAgent } from "../../acp-client.ts";
import { fixtureAgentCommand } from "../../acp-fixture-command.ts";
import {
  AcpSessionHandleMap,
  canonicalExecutionProfileDigest,
  canonicalResumeDigest,
} from "../../acp-session-map.ts";
import type { Env } from "../../config/mod.ts";
import { buildConversationMessages } from "../../context/mod.ts";
import {
  codexChatGptProfile,
  runExternalAgentWorkbenchRuntime,
} from "../../external-agent-runtime.ts";
import { MemoryStore, fetchWorkbenchSessionEvents } from "../../store/mod.ts";
import { GateRuns } from "../../tools/builtin/gate-runs.ts";
import type { CommandDefinition, GateRuntimePorts } from "../../tools/mod.ts";
import type { ExternalAgentToolBridge } from "../../workbench-tool-bridge.ts";
import {
  ACP_RUNTIME_GROUNDING_FOOTER,
  ACP_RUNTIME_GROUNDING_HEADER,
  buildAcpRuntimeGrounding,
} from "./runtime-grounding.ts";

async function codexProfileFixture() {
  const root = await mkdtemp(join(tmpdir(), "acp-grounding-codex-"));
  const home = join(root, "operator");
  const privateHome = join(home, ".dyfj/runner-homes/codex-chatgpt/home");
  const operatorAgents = join(home, ".codex/AGENTS.md");
  const copyAgents = join(privateHome, ".codex/AGENTS.md");
  await mkdir(dirname(operatorAgents), { recursive: true, mode: 0o700 });
  await writeFile(operatorAgents, "operator-only instructions\n", { mode: 0o600 });
  for (const [name, content] of [
    ["node_modules/@agentclientprotocol/codex-acp/package.json", '{"version":"2.12.1"}'],
    ["node_modules/@agentclientprotocol/codex-acp/dist/index.js", ""],
    ["node_modules/@openai/codex/bin/codex.js", ""],
    ["node", ""],
  ]) {
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, { mode: 0o700 });
  }
  return { root, home, operatorAgents, copyAgents };
}

function fakeMcpCommand(id: string): CommandDefinition {
  return {
    id,
    title: id,
    description: `Fixture ${id}`,
    inputSchema: { type: "object", properties: {} },
    permission: {
      effects: ["read.external"],
      defaultDecision: "allow",
      resources: [],
    },
    executor: async () => "ok",
  };
}

describe("ACP runtime grounding integration", () => {
  it("delivers append-mode systemPrompt on session/new when advertised, and omits it when unadvertised", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "acp-grounding-session-"));
    try {
      const grounding = buildAcpRuntimeGrounding({
        bridgedTools: [
          { name: "dispatch_read", commandId: "dispatch/read" },
          { name: "gate_start", commandId: "gate/start" },
          { name: "gate_wait", commandId: "gate/wait" },
        ],
      });
      const advertised = await runAcpAgent({
        profile: {
          slug: "fixture",
          ...fixtureAgentCommand(),
          workspace,
          systemPrompt: grounding,
          environment: { ACP_FIXTURE_SYSTEM_PROMPT: "yes" },
          transport: "local_stdio",
          accessRoute: "local_sidecar",
          costBasis: "local_free",
        },
        prompt: "FIXTURE_SYSTEM_PROMPT",
      });
      assert.deepEqual(JSON.parse(advertised.text), {
        mode: "append",
        content: [{ type: "text", text: grounding }],
      });

      const unadvertised = await runAcpAgent({
        profile: {
          slug: "fixture",
          ...fixtureAgentCommand(),
          workspace,
          systemPrompt: grounding,
          environment: {},
          transport: "local_stdio",
          accessRoute: "local_sidecar",
          costBasis: "local_free",
        },
        prompt: "FIXTURE_SYSTEM_PROMPT",
      });
      assert.equal(JSON.parse(unadvertised.text), null);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  for (const advertised of [true, false]) {
    it(`durable session/load ${advertised ? "sends" : "omits"} systemPrompt when capability is ${advertised ? "advertised" : "unadvertised"}`, async () => {
      const workspace = await mkdtemp(join(tmpdir(), "acp-grounding-resume-"));
      const methodLog = join(workspace, "methods.log");
      await writeFile(methodLog, "");
      const grounding = buildAcpRuntimeGrounding({
        bridgedTools: [{ name: "git", commandId: "git" }],
      });
      const profile: AcpExecutionProfile = {
        slug: "fixture",
        ...fixtureAgentCommand({ scriptArgs: [`--method-log=${methodLog}`] }),
        workspace,
        systemPrompt: grounding,
        environment: {
          ...(advertised ? { ACP_FIXTURE_SYSTEM_PROMPT: "yes" } : {}),
          ACP_FIXTURE_HISTORY_FILE: join(workspace, "history.jsonl"),
        },
        transport: "local_stdio",
        accessRoute: "local_sidecar",
        costBasis: "local_free",
      };
      const store = new MemoryStore();
      let map = new AcpSessionHandleMap();
      try {
        const first = await runExternalAgentWorkbenchRuntime(
          {
            mode: "turn",
            prompt: "first turn",
            routingOptions: {},
            runner: { kind: "acp", profile: "fixture" },
            workspaceRoot: workspace,
          },
          { store, sessionMap: map, resolveProfile: () => profile },
        );
        const events = await fetchWorkbenchSessionEvents({
          sessionId: first.sessionId,
          events: store.events,
        });
        const latest = events.filter((e) => e.eventType === "agent_response").at(-1)!;
        assert.equal(latest.runnerResumeDigest, canonicalResumeDigest(profile));

        await map.shutdown();
        map = new AcpSessionHandleMap();
        await writeFile(methodLog, "");

        const resumed = await runExternalAgentWorkbenchRuntime(
          {
            mode: "turn",
            sessionId: first.sessionId,
            prompt: "FIXTURE_SYSTEM_PROMPT",
            routingOptions: {},
            runner: { kind: "acp", profile: "fixture" },
            workspaceRoot: workspace,
            conversationMessages: buildConversationMessages(events),
            latestAgentResponse: {
              externalSessionId: latest.runnerExternalSessionId,
              resumeDigest: latest.runnerResumeDigest!,
              content: latest.content,
            },
          },
          { store, sessionMap: map, resolveProfile: () => profile },
        );
        assert.equal(resumed.runner.continuity?.state, "durably-resumed");
        assert.deepEqual(
          JSON.parse(resumed.text),
          advertised
            ? { mode: "append", content: [{ type: "text", text: grounding }] }
            : null,
        );
        const methods = (await readFile(methodLog, "utf8")).trim().split("\n");
        assert.deepEqual(methods, ["initialize", "session/load", "session/prompt"]);
      } finally {
        await map.shutdown();
        await store.close();
        await rm(workspace, { recursive: true, force: true });
      }
    });
  }

  it("changes both profile and resume digests strictly when systemPrompt changes, ignoring blank prompts", () => {
    const base: AcpExecutionProfile = {
      slug: "fixture",
      command: "/usr/bin/env",
      args: ["node"],
      environment: {},
      workspace: "/work/repo",
      transport: "local_stdio",
      accessRoute: "local_sidecar",
      costBasis: "local_free",
    };
    const blank: AcpExecutionProfile = { ...base, systemPrompt: "   " };
    const groundedA: AcpExecutionProfile = {
      ...base,
      systemPrompt: buildAcpRuntimeGrounding(),
    };
    const groundedB: AcpExecutionProfile = {
      ...base,
      systemPrompt: buildAcpRuntimeGrounding({
        bridgedTools: [{ name: "git", commandId: "git" }],
      }),
    };
    assert.equal(
      canonicalExecutionProfileDigest(base),
      canonicalExecutionProfileDigest(blank),
    );
    assert.equal(canonicalResumeDigest(base), canonicalResumeDigest(blank));
    assert.notEqual(
      canonicalExecutionProfileDigest(base),
      canonicalExecutionProfileDigest(groundedA),
    );
    assert.notEqual(canonicalResumeDigest(base), canonicalResumeDigest(groundedA));
    assert.notEqual(
      canonicalExecutionProfileDigest(groundedA),
      canonicalExecutionProfileDigest(groundedB),
    );
    assert.notEqual(
      canonicalResumeDigest(groundedA),
      canonicalResumeDigest(groundedB),
    );
  });

  it("attaches grounding under both operatorContext: true and false without mutating operator AGENTS.md", async () => {
    const f = await codexProfileFixture();
    try {
      const beforeText = await readFile(f.operatorAgents, "utf8");
      const beforeStat = await stat(f.operatorAgents);

      const withOp = await codexChatGptProfile(f.root, {
        path: "minimal",
        home: f.home,
        prototypeRoot: f.root,
        nodePath: join(f.root, "node"),
        toolchainPath: "",
        rustupHome: "",
        operatorContext: true,
        workbenchTools: {
          socketPath: "/tmp/bridge.sock",
          token: "tok",
          toolTimeoutSeconds: 60,
        },
        bridgedTools: [
          { name: "dispatch_start", commandId: "dispatch/start" },
          { name: "dispatch_read", commandId: "dispatch/read" },
        ],
      });
      assert.ok(withOp.systemPrompt?.startsWith(`${ACP_RUNTIME_GROUNDING_HEADER}\n`));
      assert.ok(withOp.systemPrompt?.endsWith(`\n${ACP_RUNTIME_GROUNDING_FOOTER}`));
      assert.match(withOp.systemPrompt!, /Worker dispatch: `dispatch_start`, `dispatch_read`/);
      assert.equal(await readFile(f.copyAgents, "utf8"), beforeText);
      assert.doesNotMatch(await readFile(f.copyAgents, "utf8"), /runtime grounding/);

      const withoutOp = await codexChatGptProfile(f.root, {
        path: "minimal",
        home: f.home,
        prototypeRoot: f.root,
        nodePath: join(f.root, "node"),
        toolchainPath: "",
        rustupHome: "",
        operatorContext: false,
        workbenchTools: {
          socketPath: "/tmp/bridge.sock",
          token: "tok",
          toolTimeoutSeconds: 60,
        },
        bridgedTools: [
          { name: "gate_start", commandId: "gate/start" },
          { name: "gate_wait", commandId: "gate/wait" },
        ],
      });
      assert.ok(withoutOp.systemPrompt?.startsWith(`${ACP_RUNTIME_GROUNDING_HEADER}\n`));
      assert.match(withoutOp.systemPrompt!, /Verification gates: `gate_start`, `gate_wait`/);
      assert.doesNotMatch(withoutOp.systemPrompt!, /Worker dispatch:/);
      assert.equal(await readFile(f.operatorAgents, "utf8"), beforeText);
      assert.equal((await stat(f.operatorAgents)).mtimeMs, beforeStat.mtimeMs);
      await assert.rejects(() => stat(f.copyAgents), { code: "ENOENT" });
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });

  it("threads dynamic bridged tools and dispatched-child role into runtime grounding", async () => {
    const f = await codexProfileFixture();
    const store = new MemoryStore();
    const activatedCommands: string[][] = [];
    const fakeBridge: ExternalAgentToolBridge = {
      toolTimeoutSeconds: 120,
      bridge: async () => ({
        socketPath: "/tmp/test-bridge.sock",
        bind: () => "tok-1",
        activate: (_sessionId, turn) => {
          activatedCommands.push(turn.commands.map((c) => c.id));
          return () => {};
        },
      }),
    };
    const fakeDispatch = {
      forSession: (ctx: { depth: number }) => ({
        config: { maxChildren: 2, maxWaitSeconds: 20, roots: [f.root] },
        depth: ctx.depth,
        checkStart: async () => ({ refusal: "unused" }),
        start: async () => { throw new Error("unused"); },
        wait: async () => { throw new Error("unused"); },
        read: async () => { throw new Error("unused"); },
        checkSend: async () => "unused",
        send: async () => { throw new Error("unused"); },
      }),
    };
    const fakeGate: GateRuntimePorts = {
      config: { commands: { full: ["npm", "test"] }, timeoutSeconds: 60 },
      runs: new GateRuns(),
    };
    const envValues: Record<string, string> = {
      HOME: f.home,
      DYFJ_NODE_PATH: process.execPath,
      DYFJ_CODEX_TOOLCHAIN_PATH: "",
      DYFJ_CODEX_RUSTUP_HOME: "",
    };
    const env: Env = { get: (name) => envValues[name] };
    const capturedProfiles: AcpExecutionProfile[] = [];
    const runWith = async (
      overrides: Partial<Parameters<typeof runExternalAgentWorkbenchRuntime>[0]>,
      depsOverrides: Partial<Parameters<typeof runExternalAgentWorkbenchRuntime>[1]> = {},
    ) => {
      await runExternalAgentWorkbenchRuntime(
        {
          mode: "turn",
          prompt: "hello",
          routingOptions: {},
          runner: { kind: "acp", profile: "codex-chatgpt" },
          workspaceRoot: f.root,
          trustWorkspaceInstructions: true,
          codexPath: "minimal",
          codexOperatorContext: false,
          ...overrides,
        },
        {
          store,
          env,
          toolBridge: fakeBridge,
          runAgent: async ({ profile }) => {
            capturedProfiles.push(profile);
            return { text: "ok", stopReason: "stop", capabilities: [], elapsedMs: 1 };
          },
          ...depsOverrides,
        },
      );
      return capturedProfiles.at(-1)!;
    };

    try {
      const coordinator = await runWith(
        {
          externalMcpCommands: [
            fakeMcpCommand("mcp.linear.get_issue"),
            fakeMcpCommand("mcp.rex.capture_pane"),
          ],
        },
        { dispatch: fakeDispatch, gate: fakeGate },
      );
      assert.match(coordinator.systemPrompt!, /Worker dispatch: `dispatch_start`, `dispatch_wait`, `dispatch_read`, `dispatch_send`/);
      assert.match(coordinator.systemPrompt!, /Verification gates: `gate_start`, `gate_wait`, `gate_cancel`/);
      assert.match(coordinator.systemPrompt!, /Bounded workspace git: `git`/);
      assert.match(coordinator.systemPrompt!, /`linear` \(`mcp_linear_\*`\), `rex` \(`mcp_rex_\*`\)/);
      assert.match(coordinator.systemPrompt!, /Execution posture:/);

      // Child turn with both dispatch and gate configured: bridge excludes dispatch at depth 1
      // while keeping workspace gate + git, and grounding reflects both the attached gate tools
      // and the dispatched-worker role.
      const child = await runWith(
        {
          dispatchRecord: {
            parentSessionId: "parent-1",
            depth: 1,
            label: "alpha",
            workspace: f.root,
            roots: [f.root],
            model: "codex-chatgpt/gpt-6.2-sol",
            effort: "medium",
            route: "acp",
            family: "openai",
            taskSha256: "0".repeat(64),
          },
        },
        { dispatch: fakeDispatch, gate: fakeGate },
      );
      const childCommandIds = activatedCommands.at(-1)!;
      assert.ok(!childCommandIds.some((id) => id.startsWith("dispatch/")));
      assert.ok(childCommandIds.includes("gate/start"));
      assert.doesNotMatch(child.systemPrompt!, /Worker dispatch:/);
      assert.match(child.systemPrompt!, /Verification gates: `gate_start`, `gate_wait`, `gate_cancel`/);
      assert.match(child.systemPrompt!, /Bounded workspace git: `git`/);
      assert.match(child.systemPrompt!, /Role: dispatched worker session\./);
    } finally {
      await store.close();
      await rm(f.root, { recursive: true, force: true });
    }
  });
});
