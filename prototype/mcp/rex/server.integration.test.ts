import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { composeRuntimePolicy, type McpHttpServerConfig } from "../../src/config/mod.ts";
import { buildExternalMcpCommands } from "../../src/tools/mcp/adapter.ts";
import { createRexReader } from "./reader.ts";
import { createRexMcpServer, startRexMcpServer } from "./server.ts";

test("the Rex MCP CLI prints its usage when the configuration argument is missing", () => {
  const script = fileURLToPath(new URL("./server.ts", import.meta.url));
  const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^Usage: node prototype\/mcp\/rex\/server\.ts <config\.json>\s*$/);
});

test("the Workbench external MCP adapter discovers Rex over a bearer-protected loopback listener", async () => {
  const reader = createRexReader({ sessions: new Map(), run: async () => '{"sessions":[]}' });
  const bearer = "synthetic-not-a-real-rex-bearer-credential";
  const listener = await startRexMcpServer({
    bearer,
    buildServer: () => createRexMcpServer(reader),
    port: 0,
  });
  try {
    assert.equal((await fetch(listener.url)).status, 401);
    assert.equal((await fetch(`${listener.url}?probe=1`)).status, 401);
    for (const path of ["/", "/other", "/mcp/"]) {
      assert.equal((await fetch(new URL(path, listener.url))).status, 404, path);
    }
    const config: McpHttpServerConfig = {
      id: "rex",
      transport: "streamable_http",
      url: listener.url,
      minimumClearance: "loopback",
      auth: { type: "bearer", secret: "rex_mcp" },
      tools: [{ name: "list_sessions", effect: "read", approval: "allow" }],
    };
    const result = await buildExternalMcpCommands([config], { rex_mcp: bearer }, {
      policy: composeRuntimePolicy({ mcpServers: [config] }),
    });
    assert.deepEqual(result.commands.map((command) => command.id), ["mcp.rex.list_sessions"], JSON.stringify(result.diagnostics));
  } finally {
    await listener.close();
  }
});
