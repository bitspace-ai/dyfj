// End-to-end integration test for `export-otlp.ts` against the isolated Dolt
// fixture and a loopback OTLP/HTTP receiver (protobuf and JSON).

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import mysql from "mysql2/promise";
import {
  composeRuntimePolicy,
  processEnv,
  resolveDoltConnection,
} from "../src/config/mod.ts";
import {
  approvalParkedEvent,
  approvalResolvedEvent,
  createDoltPool,
  dispatchStartedEvent,
  DoltStore,
  modelResponseEvent,
  providerCallEvent,
  selectOnly,
  sessionEndEvent,
  sessionStartEvent,
  toolCallEvent,
} from "../src/store/mod.ts";
import { runExportOtlp } from "./export-otlp.ts";
import type { OtlpExportTraceServiceRequest } from "./otlp-mapper.ts";
import { loopbackBindSkip } from "../testing/loopback-bind.ts";

const connection = resolveDoltConnection(processEnv);

const TRACE_PARENT = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TRACE_CHILD = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SPAN_PARENT_ROOT = "1111111111111111";
const SPAN_DISPATCH = "2222222222222222";
const SPAN_CHILD_ROOT = "3333333333333333";
const SPAN_CHILD_CALL = "4444444444444444";
const SPAN_CHILD_TOOL = "5555555555555555";
const SPAN_CHILD_PARK = "6666666666666666";
const SPAN_CHILD_RESOLVE = "7777777777777777";

test("export-otlp exports coordinator + child session from Dolt over OTLP/HTTP protobuf, JSON, and --out", { skip: await loopbackBindSkip() }, async () => {
  const dbName = `otlp_export_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  const admin = mysql.createPool({ ...connection, connectionLimit: 1 });
  const tempDir = await mkdtemp(join(tmpdir(), "dyfj-otlp-test-"));

  const received: { contentType: string | undefined; body: Buffer }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    received.push({
      contentType: req.headers["content-type"],
      body: Buffer.concat(chunks),
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const endpoint = `http://127.0.0.1:${port}/v1/traces`;

  try {
    await admin.query(`CREATE DATABASE \`${dbName}\``);
    for (const table of ["events", "sessions", "memories", "models", "prompts"]) {
      await admin.query(
        `CREATE TABLE \`${dbName}\`.\`${table}\` LIKE \`${connection.database}\`.\`${table}\``,
      );
    }

    const dbConfig = { ...connection, database: dbName };
    const pool = createDoltPool(dbConfig, composeRuntimePolicy({ dolt: dbConfig }));
    const store = new DoltStore(pool);

    try {
      await store.journal.commit({
        events: [
          sessionStartEvent({
            event_id: "01EV0000000000000000000001",
            session_id: "01SESSPARENT00000000000001",
            trace_id: TRACE_PARENT,
            span_id: SPAN_PARENT_ROOT,
            principal_id: "user",
            principal_type: "human",
            action: "start",
            resource: "workbench_session",
            authz_basis: "operator_local",
            turn_route: "acp",
            content: "SECRET_PARENT_PROMPT",
          }),
          dispatchStartedEvent({
            event_id: "01EV0000000000000000000002",
            session_id: "01SESSPARENT00000000000001",
            trace_id: TRACE_PARENT,
            span_id: SPAN_DISPATCH,
            parent_span_id: SPAN_PARENT_ROOT,
            principal_id: "user",
            principal_type: "agent",
            action: "dispatch",
            resource: "01SESSCHILD000000000000001",
            authz_basis: "operator_local",
            lineage_depth: 1,
            lineage_label: "alpha",
            model_id: "deepseek/deepseek-v4.1-flash-1017",
            turn_route: "native",
            content: JSON.stringify({ childSessionId: "01SESSCHILD000000000000001" }),
          }),
          sessionStartEvent({
            event_id: "01EV0000000000000000000003",
            session_id: "01SESSCHILD000000000000001",
            parent_session_id: "01SESSPARENT00000000000001",
            lineage_depth: 1,
            lineage_label: "alpha",
            trace_id: TRACE_CHILD,
            span_id: SPAN_CHILD_ROOT,
            principal_id: "user",
            principal_type: "human",
            action: "start",
            resource: "workbench_session",
            authz_basis: "operator_local",
            turn_route: "native",
            model_id: "deepseek/deepseek-v4.1-flash-1017",
            content: "SECRET_CHILD_PROMPT",
          }),
          providerCallEvent({
            event_id: "01EV0000000000000000000004",
            session_id: "01SESSCHILD000000000000001",
            trace_id: TRACE_CHILD,
            span_id: SPAN_CHILD_CALL,
            parent_span_id: SPAN_CHILD_ROOT,
            principal_id: "user",
            principal_type: "agent",
            action: "invoke_model",
            resource: "deepseek/deepseek-v4.1-flash-1017",
            authz_basis: "operator_local",
            model_id: "deepseek/deepseek-v4.1-flash-1017",
            provider: "openrouter",
            upstream_provider: "DeepSeek",
            provider_call_order: 1,
            provider_call_purpose: "initial",
            tokens_input: 200,
            tokens_output: 40,
            cost_total: 0.0005,
            cost_basis: "provider_billed",
            thinking: "PRIVATE_PROVIDER_THINKING",
            duration_ms: 420,
          }),
          approvalParkedEvent({
            event_id: "01EV0000000000000000000005",
            session_id: "01SESSCHILD000000000000001",
            trace_id: TRACE_CHILD,
            span_id: SPAN_CHILD_PARK,
            principal_id: "dyfj-workbench",
            principal_type: "service",
            action: "park",
            resource: "approval-1",
            authz_basis: "operator_local",
            tool_name: "bash",
            content: JSON.stringify({ approvalId: "approval-1", kind: "tool" }),
          }),
          approvalResolvedEvent({
            event_id: "01EV0000000000000000000006",
            session_id: "01SESSCHILD000000000000001",
            trace_id: TRACE_CHILD,
            span_id: SPAN_CHILD_RESOLVE,
            principal_id: "user",
            principal_type: "human",
            action: "decide",
            resource: "approval-1",
            authz_basis: "operator_local",
            tool_name: "bash",
            permission_verdict: "approved",
          }),
          toolCallEvent({
            event_id: "01EV0000000000000000000007",
            session_id: "01SESSCHILD000000000000001",
            trace_id: TRACE_CHILD,
            span_id: SPAN_CHILD_TOOL,
            parent_span_id: SPAN_CHILD_CALL,
            principal_id: "user",
            principal_type: "agent",
            action: "execute_tool",
            resource: "bash",
            authz_basis: "operator_local",
            tool_name: "bash",
            tool_call_id: "call_bash_1",
            tool_arguments: JSON.stringify({ command: "echo SECRET_PAYLOAD" }),
            tool_result: "SECRET_OUTPUT",
            tool_is_error: false,
            permission_verdict: "approved",
            duration_ms: 55,
          }),
          modelResponseEvent({
            event_id: "01EV0000000000000000000008",
            session_id: "01SESSCHILD000000000000001",
            trace_id: TRACE_CHILD,
            span_id: "8888888888888888",
            parent_span_id: SPAN_CHILD_ROOT,
            principal_id: "user",
            principal_type: "agent",
            action: "respond",
            resource: "workbench_session",
            authz_basis: "operator_local",
            model_id: "deepseek/deepseek-v4.1-flash-1017",
            provider: "openrouter",
            content: "SECRET_ASSISTANT_TEXT",
            stop_reason: "stop",
            tokens_input: 200,
            tokens_output: 40,
            cost_total: 0.0005,
            cost_basis: "provider_billed",
            duration_ms: 900,
          }),
          sessionEndEvent({
            event_id: "01EV0000000000000000000009",
            session_id: "01SESSCHILD000000000000001",
            trace_id: TRACE_CHILD,
            span_id: "9999999999999999",
            parent_span_id: SPAN_CHILD_ROOT,
            principal_id: "user",
            principal_type: "human",
            action: "end",
            resource: "workbench_session",
            authz_basis: "operator_local",
          }),
        ],
      });

      const reader = selectOnly(pool);
      const protoSummary = await runExportOtlp(
        {
          help: false,
          sessions: ["01SESSPARENT00000000000001"],
          includeChildren: true,
          endpoint,
          endpointExplicit: true,
          format: "protobuf",
          dryRun: false,
          includeContent: false,
          serviceName: "dyfj-workbench",
          environment: "local",
          batchSize: 50,
          timeoutMs: 5_000,
          limit: 1000,
        },
        { reader },
      );

      assert.equal(protoSummary.stats.traceCount, 2);
      assert.equal(protoSummary.batchesSent, 1);
      assert.equal(received.length, 1);
      assert.equal(received[0].contentType, "application/x-protobuf");
      const protoWire = received[0].body.toString("latin1");
      assert.equal(protoWire.includes("SECRET_PARENT_PROMPT"), false);
      assert.equal(protoWire.includes("SECRET_CHILD_PROMPT"), false);
      assert.equal(protoWire.includes("SECRET_PAYLOAD"), false);
      assert.equal(protoWire.includes("SECRET_OUTPUT"), false);
      assert.equal(protoWire.includes("SECRET_ASSISTANT_TEXT"), false);
      assert.equal(protoWire.includes("PRIVATE_PROVIDER_THINKING"), false);

      const summary = await runExportOtlp(
        {
          help: false,
          sessions: ["01SESSPARENT00000000000001"],
          includeChildren: true,
          endpoint,
          endpointExplicit: true,
          format: "json",
          dryRun: false,
          includeContent: false,
          serviceName: "dyfj-workbench",
          environment: "local",
          batchSize: 50,
          timeoutMs: 5_000,
          limit: 1000,
        },
        { reader },
      );

      assert.equal(summary.stats.traceCount, 2);
      assert.equal(summary.batchesSent, 1);
      assert.equal(received.length, 2);
      assert.equal(received[1].contentType, "application/json");

      const decodedJson = JSON.parse(
        received[1].body.toString("utf8"),
      ) as OtlpExportTraceServiceRequest;
      const spans = decodedJson.resourceSpans[0].scopeSpans[0].spans;
      assert.ok(spans.some((s) => s.spanId === SPAN_PARENT_ROOT));
      assert.ok(spans.some((s) => s.spanId === SPAN_DISPATCH));
      const childRoot = spans.find((s) => s.spanId === SPAN_CHILD_ROOT)!;
      assert.ok(childRoot);
      assert.equal(childRoot.links?.[0].traceId, TRACE_PARENT);
      assert.equal(childRoot.links?.[0].spanId, SPAN_DISPATCH);
      assert.ok(spans.some((s) => s.name === "approval.wait bash"));
      assert.ok(spans.some((s) => s.spanId === SPAN_CHILD_CALL));
      assert.ok(spans.some((s) => s.spanId === SPAN_CHILD_TOOL));

      // Metadata-only default omits all five seeded prompt/reply/tool payload secrets.
      const wire = JSON.stringify(decodedJson);
      assert.equal(wire.includes("SECRET_PARENT_PROMPT"), false);
      assert.equal(wire.includes("SECRET_CHILD_PROMPT"), false);
      assert.equal(wire.includes("SECRET_PAYLOAD"), false);
      assert.equal(wire.includes("SECRET_OUTPUT"), false);
      assert.equal(wire.includes("SECRET_ASSISTANT_TEXT"), false);
      assert.equal(wire.includes("PRIVATE_PROVIDER_THINKING"), false);

      // Verify --out with --include-content writes mode 0600 and includes bounded payloads locally.
      const outPath = join(tempDir, "traces.otlp.json");
      await runExportOtlp(
        {
          help: false,
          sessions: ["01SESSCHILD000000000000001"],
          includeChildren: false,
          endpoint,
          endpointExplicit: false,
          format: "protobuf",
          outPath,
          dryRun: false,
          includeContent: true,
          serviceName: "dyfj-workbench",
          environment: "local",
          batchSize: 50,
          timeoutMs: 5_000,
          limit: 1000,
        },
        { reader },
      );
      const written = await readFile(outPath, "utf8");
      const outStat = await stat(outPath);
      assert.equal(outStat.mode & 0o777, 0o600);
      assert.ok(written.includes("SECRET_CHILD_PROMPT"));
      assert.ok(written.includes("SECRET_PAYLOAD"));
      assert.ok(written.includes("SECRET_ASSISTANT_TEXT"));
      assert.ok(written.includes("PRIVATE_PROVIDER_THINKING"));
      assert.ok(written.includes("dyfj.thinking"));
      assert.ok(written.includes("input.value"));
      assert.ok(written.includes("output.value"));
      assert.ok(written.includes("tool.parameters"));
    } finally {
      await store.close();
    }
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    await admin.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
    await admin.end();
    await rm(tempDir, { recursive: true, force: true });
  }
});
