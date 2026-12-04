import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { isAbsolute } from "node:path";
import process from "node:process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { processEnv } from "../../src/config/env.ts";
import { createRexRun } from "./process.ts";
import { createRexReader, MAX_CAPTURE_LINES, PANE_ID, RexReadError, SESSION_ID } from "./reader.ts";

const DEFAULT_PORT = 43138;
const CAPTURE_ARGUMENTS = z.strictObject({
  session_id: z.string(),
  pane_id: z.string(),
  lines: z.number().int().min(1).max(MAX_CAPTURE_LINES).optional(),
});

export function createRexMcpServer(reader: ReturnType<typeof createRexReader>): McpServer {
  const server = new McpServer({ name: "dyfj-rex", version: "1.0.0" });
  const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
  const call = async (read: () => Promise<unknown>) => {
    try {
      const value = await read();
      return {
        content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) }],
      };
    } catch (error) {
      return {
        isError: true,
        content: [{ type: "text" as const, text: error instanceof RexReadError ? error.message : "Rex request failed" }],
      };
    }
  };
  server.registerTool("list_sessions", {
    description: "List Rex sessions exposed to Workbench.",
    inputSchema: z.strictObject({}),
    annotations: readOnly,
  }, (_args, { mcpReq }) => call(() => reader.listSessions(mcpReq.signal)));
  server.registerTool("inspect_session", {
    description: "Show the window, pane and focus information for an exposed Rex session.",
    inputSchema: z.strictObject({ session_id: z.string() }),
    annotations: readOnly,
  }, ({ session_id }, { mcpReq }) => call(() => reader.inspectSession(session_id, mcpReq.signal)));
  for (const [name, designated, description] of [
    ["capture_work_pane", true, "Read recent output from a designated Rex work pane."],
    ["capture_pane", false, "Read recent output from a pane in an exposed Rex session."],
  ] as const) {
    server.registerTool(name, {
      description,
      inputSchema: CAPTURE_ARGUMENTS,
      annotations: readOnly,
    }, ({ session_id, pane_id, lines }, { mcpReq }) => call(() =>
      reader.capturePane(session_id, pane_id, lines ?? MAX_CAPTURE_LINES, designated, mcpReq.signal)
    ));
  }
  return server;
}

export function createRexMcpHandler(bearer: string, buildServer: () => McpServer) {
  if (!/^[A-Za-z0-9._~+/-]{32,256}={0,2}$/.test(bearer)) {
    throw new Error("Set REX_MCP_BEARER to a dedicated bearer token of at least 32 characters");
  }
  const authorization = Buffer.from(`Bearer ${bearer}`);
  const mcp = createMcpHandler(buildServer, { legacy: "reject", maxRequestBodySize: 32 * 1024 });
  return {
    fetch(request: Request): Promise<Response> {
      if (request.headers.has("origin")) return Promise.resolve(new Response(null, { status: 403 }));
      if (new URL(request.url).pathname !== "/mcp") return Promise.resolve(new Response(null, { status: 404 }));
      const candidate = Buffer.from(request.headers.get("authorization") ?? "");
      if (candidate.length !== authorization.length || !timingSafeEqual(candidate, authorization)) {
        return Promise.resolve(new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer" } }));
      }
      request.headers.delete("authorization");
      return mcp.fetch(request);
    },
    close: () => mcp.close(),
  };
}

export async function startRexMcpServer({
  bearer,
  buildServer,
  port = DEFAULT_PORT,
}: {
  bearer: string;
  buildServer: () => McpServer;
  port?: number;
}) {
  const mcp = createRexMcpHandler(bearer, buildServer);
  let boundPort: number;
  const http = createServer((incoming, outgoing) => {
    const abort = new AbortController();
    outgoing.once("close", () => {
      if (!outgoing.writableFinished) abort.abort();
    });
    void (async () => {
      const host = `127.0.0.1:${boundPort}`;
      if (incoming.headers.host !== host) {
        outgoing.writeHead(403).end();
        return;
      }
      const target = incoming.url ?? "";
      if (target.split("?", 1)[0] !== "/mcp") {
        outgoing.writeHead(404).end();
        return;
      }
      const method = incoming.method ?? "GET";
      const headers = new Headers();
      for (const [name, values] of Object.entries(incoming.headersDistinct)) {
        for (const value of values ?? []) headers.append(name, value);
      }
      const response = await mcp.fetch(new Request(`http://${host}${target}`, {
        method,
        headers,
        signal: abort.signal,
        ...(method === "POST" ? { body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>, duplex: "half" } : {}),
      }));
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body === null) outgoing.end();
      else await pipeline(response.body, outgoing, { signal: abort.signal });
    })().catch(() => {
      if (!outgoing.headersSent) outgoing.writeHead(500).end();
      else outgoing.destroy();
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      http.once("error", reject);
      http.listen(port, "127.0.0.1", () => {
        http.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await mcp.close();
    throw error;
  }
  const address = http.address();
  if (address === null || typeof address === "string") throw new Error("Rex MCP did not bind a TCP port");
  boundPort = address.port;
  return {
    url: `http://127.0.0.1:${boundPort}/mcp`,
    async close() {
      await mcp.close();
      const closed = new Promise<void>((resolve, reject) => {
        http.close((error) => error ? reject(error) : resolve());
      });
      http.closeAllConnections();
      await closed;
    },
  };
}

const CONFIG = z.strictObject({
  executable: z.string().refine(isAbsolute),
  socket_path: z.string().refine(isAbsolute),
  port: z.number().int().min(1).max(65535).optional(),
  sessions: z.record(z.string().regex(SESSION_ID), z.array(z.string().regex(PANE_ID)).max(64))
    .refine((sessions) => Object.keys(sessions).length <= 64),
});

async function main() {
  const configPath = process.argv[2];
  if (process.argv.length !== 3 || configPath === undefined) {
    throw new Error("Usage: node prototype/mcp/rex/server.ts <config.json>");
  }
  const parsed = CONFIG.safeParse(JSON.parse(await readFile(configPath, "utf8")));
  if (!parsed.success) throw new Error("Rex MCP configuration is invalid");
  const config = parsed.data;
  const reader = createRexReader({
    sessions: new Map(Object.entries(config.sessions).map(([key, panes]) => [key, new Set(panes)])),
    run: createRexRun({ executable: config.executable, socketPath: config.socket_path, home: processEnv.get("HOME") }),
  });
  const server = await startRexMcpServer({
    bearer: processEnv.get("REX_MCP_BEARER") ?? "",
    buildServer: () => createRexMcpServer(reader),
    port: config.port,
  });
  console.log(`Rex MCP listening at ${server.url}`);
  await new Promise<void>((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
  await server.close();
}

if (import.meta.main) {
  await main().catch(() => {
    console.error("Rex MCP could not start or stop. Check the configuration, bearer token and listener port.");
    process.exitCode = 1;
  });
}
