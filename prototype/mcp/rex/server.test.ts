import assert from "node:assert/strict";
import { test } from "node:test";
import { composeRuntimePolicy, type McpHttpServerConfig } from "../../src/config/mod.ts";
import { invokeCommand } from "../../src/tools/invoke.ts";
import { buildExternalMcpCommands } from "../../src/tools/mcp/adapter.ts";
import { createMcpClient } from "../../src/tools/mcp/transport.ts";
import { createCommandRegistry } from "../../src/tools/registry.ts";
import { createRexReader } from "./reader.ts";
import { createRexMcpHandler, createRexMcpServer } from "./server.ts";

const endpoint = "http://127.0.0.1:43138/mcp";
const bearer = "synthetic-not-a-real-rex-bearer-credential";
const sessionId = "session:01934567-89ab-7cde-8000-000000000001";
const paneId = "block:01934567-89ab-7cde-8000-000000000011";

test("the Rex MCP handler requires a bearer before constructing the server", async () => {
  const handler = createRexMcpHandler(bearer, () => assert.fail("unauthorized request reached MCP"));
  try {
    for (const headers of [new Headers(), new Headers({ authorization: "Bearer wrong" })]) {
      assert.equal((await handler.fetch(new Request(endpoint, { headers }))).status, 401);
    }
    assert.equal((await handler.fetch(new Request(endpoint, {
      headers: { origin: "http://127.0.0.1:43138", authorization: `Bearer ${bearer}` },
    }))).status, 403);
  } finally {
    await handler.close();
  }
});

test("Workbench prompts for general Rex capture and allows designated capture", async () => {
  const calls: string[][] = [];
  let rejectList = false;
  const tools = [
    { name: "list_sessions", effect: "read", approval: "allow" },
    { name: "inspect_session", effect: "read", approval: "allow" },
    { name: "capture_work_pane", effect: "read", approval: "allow" },
    { name: "capture_pane", effect: "read", approval: "ask" },
  ] satisfies McpHttpServerConfig["tools"];
  const config: McpHttpServerConfig = {
    id: "rex",
    transport: "streamable_http",
    url: endpoint,
    minimumClearance: "loopback",
    auth: { type: "bearer", secret: "rex_mcp" },
    tools,
  };
  const reader = createRexReader({
    sessions: new Map([[sessionId, new Set([paneId])]]),
    run: async (args) => {
      calls.push([...args]);
      switch (args[0]) {
        case "ls": {
          if (rejectList) throw new Error("/private/synthetic-path-must-not-leak");
          return JSON.stringify({ sessions: [{ session_id: sessionId, label: "Synthetic session" }] });
        }
        case "block": return JSON.stringify({ blocks: [{ block_id: paneId }] });
        case "capture": return "synthetic output\n";
        default: return JSON.stringify({ session_id: sessionId });
      }
    },
  });
  const handler = createRexMcpHandler(bearer, () => createRexMcpServer(reader));
  const { client, transport } = await createMcpClient({
    url: endpoint,
    clientName: "rex-test",
    probeTimeoutMs: 1000,
    requestInit: { headers: { authorization: `Bearer ${bearer}` } },
    fetch: (input, init) => handler.fetch(new Request(input, init)),
  });

  try {
    await client.connect(transport);
    const discovered = await client.listTools();
    assert.deepEqual(discovered.tools.map((tool) => tool.name).sort(), tools.map((tool) => tool.name).sort());
    const revision = client.getNegotiatedProtocolVersion();
    assert.equal(revision, "2026-07-28");
    const result = await buildExternalMcpCommands([config], { rex_mcp: bearer }, {
      policy: composeRuntimePolicy({ mcpServers: [config] }),
      discover: async () => ({ revision, tools: discovered.tools }),
      call: async ({ tool, arguments: args, inputSchema }) => {
        const response = await client.callTool({ name: tool, arguments: args }, { toolDefinition: { name: tool, inputSchema } });
        return { content: Array.isArray(response.content) ? response.content : [], isError: response.isError === true };
      },
    });
    assert.equal(result.commands.length, tools.length, JSON.stringify(result.diagnostics));
    const registry = createCommandRegistry(result.commands);
    const caller = { principalId: "test", principalType: "agent" } as const;
    const policy = { loopback: true, permissionLevel: "operator" } as const;
    const args = { session_id: sessionId, pane_id: paneId, lines: 10 };

    const denied = await invokeCommand(registry, {
      caller, commandId: "mcp.rex.capture_pane", callId: "general", arguments: args,
    }, async () => ({ decision: "deny" }), policy);
    assert.equal(denied.decision, "deny");
    assert.equal(calls.length, 0);

    const approved = await invokeCommand(registry, {
      caller, commandId: "mcp.rex.capture_pane", callId: "general-approved", arguments: args,
    }, async () => ({ decision: "approve" }), policy);
    assert.equal(approved.isError, false);
    const designated = await invokeCommand(registry, {
      caller, commandId: "mcp.rex.capture_work_pane", callId: "designated", arguments: args,
    }, () => assert.fail("designated work pane capture prompted"), policy);
    assert.equal(designated.isError, false);
    assert.match(String(designated.result), /synthetic output/);
    assert.equal(calls.filter(([action]) => action === "capture").length, 2);
    rejectList = true;
    const failedList = await client.callTool({ name: "list_sessions", arguments: {} });
    assert.match(JSON.stringify(failedList), /Rex request failed/);
    assert.doesNotMatch(JSON.stringify(failedList), /synthetic-path-must-not-leak/);
  } finally {
    await client.close();
    await handler.close();
  }
});
