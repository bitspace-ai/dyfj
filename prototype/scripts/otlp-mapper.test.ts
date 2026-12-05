import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  chunkOtlpSpans,
  type DoltEventRow,
  mapEventsToOtlp,
  type OtlpKeyValue,
  type OtlpSpan,
  parseTimestampToUnixNano,
} from "./otlp-mapper.ts";

const TRACE_A = "4bf92f3577b34da6a3ce929d0e0e4736";
const TRACE_B = "9af92f3577b34da6a3ce929d0e0e4737";
const TRACE_CHILD = "11223344556677889900aabbccddeeff";

const SPAN_ROOT = "00f067aa0ba902b7";
const SPAN_CALL_1 = "11f067aa0ba902b1";
const SPAN_TOOL_1 = "22f067aa0ba902b2";
const SPAN_TOOL_2 = "33f067aa0ba902b3";
const SPAN_PARKED = "44f067aa0ba902b4";
const SPAN_RESOLVED = "55f067aa0ba902b5";
const SPAN_DISPATCH = "66f067aa0ba902b6";
const SPAN_CHILD_ROOT = "77f067aa0ba902b7";
const SPAN_ROOT_2 = "88f067aa0ba902b8";

function baseRow(overrides: Partial<DoltEventRow>): DoltEventRow {
  return {
    event_id: "01TESTEVENT000000000000000",
    session_id: "01SESSIONPARENT00000000000",
    event_type: "session_start",
    created_at: "2026-12-05T15:00:00.000000Z",
    trace_id: TRACE_A,
    span_id: SPAN_ROOT,
    parent_span_id: null,
    trace_flags: 1,
    trace_state: null,
    span_kind: null,
    parent_is_remote: null,
    principal_id: "user",
    principal_type: "human",
    action: "start",
    resource: "workbench_session",
    authz_basis: "operator_local",
    model_id: null,
    provider: null,
    api: null,
    runner_kind: null,
    runner_profile: null,
    runner_protocol: null,
    runner_protocol_version: null,
    runner_stop_reason: null,
    runner_external_session_id: null,
    runner_agent_name: null,
    runner_agent_version: null,
    runner_transport: null,
    runner_access_route: null,
    runner_cost_basis: null,
    runner_workspace: null,
    runner_evidence_scope: null,
    runner_auth_type: null,
    permission_verdict: null,
    parent_session_id: null,
    lineage_depth: null,
    lineage_label: null,
    reasoning_effort: null,
    turn_route: null,
    model_family: null,
    tokens_input: null,
    tokens_output: null,
    tokens_cache_read: null,
    tokens_cache_write: null,
    cost_total: null,
    cost_basis: null,
    content: null,
    stop_reason: null,
    provider_call_order: null,
    provider_call_purpose: null,
    provider_error_class: null,
    upstream_provider: null,
    provider_generation_id: null,
    unparsed_tool_call_count: null,
    tool_name: null,
    tool_call_id: null,
    tool_arguments: null,
    tool_result: null,
    tool_is_error: null,
    thinking: null,
    duration_ms: null,
    ...overrides,
  };
}

function attrMap(
  attributes: readonly OtlpKeyValue[] | undefined,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const kv of attributes ?? []) {
    if ("stringValue" in kv.value) out[kv.key] = kv.value.stringValue;
    else if ("intValue" in kv.value) out[kv.key] = kv.value.intValue;
    else if ("doubleValue" in kv.value) out[kv.key] = kv.value.doubleValue;
    else if ("boolValue" in kv.value) out[kv.key] = kv.value.boolValue;
  }
  return out;
}

function spansOf(
  result: ReturnType<typeof mapEventsToOtlp>,
): OtlpSpan[] {
  return result.request.resourceSpans.flatMap((rs) =>
    rs.scopeSpans.flatMap((ss) => ss.spans)
  );
}

describe("parseTimestampToUnixNano", () => {
  it("parses ISO-8601 strings with microsecond precision", () => {
    const ns = parseTimestampToUnixNano("2026-12-05T15:00:00.123456Z");
    assert.equal(ns, 1796482800123456000n);
  });

  it("parses decimal Unix epoch seconds from Dolt UNIX_TIMESTAMP(created_at)", () => {
    const ns = parseTimestampToUnixNano("1796482800.123456");
    assert.equal(ns, 1796482800123456000n);
  });

  it("parses Dolt space-separated UTC timestamps and Date instances", () => {
    const fromSql = parseTimestampToUnixNano("2026-12-05 15:00:00.500000");
    const fromDate = parseTimestampToUnixNano(
      new Date("2026-12-05T15:00:00.500Z"),
    );
    assert.equal(fromSql, 1796482800500000000n);
    assert.equal(fromDate, 1796482800500000000n);
  });

  it("returns null for invalid timestamps", () => {
    assert.equal(parseTimestampToUnixNano("not-a-date"), null);
    assert.equal(parseTimestampToUnixNano(""), null);
  });
});

describe("mapEventsToOtlp", () => {
  it("maps a native turn into invoke_agent -> chat -> execute_tool spans with GenAI attributes", () => {
    const rows: DoltEventRow[] = [
      baseRow({
        event_id: "E1",
        event_type: "session_start",
        created_at: "2026-12-05T15:00:00.000000Z",
        span_id: SPAN_ROOT,
        turn_route: "native",
        model_id: "deepseek/deepseek-v4.1-flash-1017",
        reasoning_effort: "medium",
        content: "Private user prompt",
      }),
      baseRow({
        event_id: "E2",
        event_type: "model_selected",
        created_at: "2026-12-05T15:00:00.050000Z",
        span_id: "aaa067aa0ba902a1",
        parent_span_id: SPAN_ROOT,
        model_id: "deepseek/deepseek-v4.1-flash-1017",
        provider: "openrouter",
      }),
      baseRow({
        event_id: "E3",
        event_type: "provider_call",
        created_at: "2026-12-05T15:00:02.000000Z",
        span_id: SPAN_CALL_1,
        parent_span_id: SPAN_ROOT,
        model_id: "deepseek/deepseek-v4.1-flash-1017",
        provider: "openrouter",
        upstream_provider: "DeepSeek",
        provider_generation_id: "gen-123",
        provider_call_order: 1,
        provider_call_purpose: "initial",
        reasoning_effort: "medium",
        tokens_input: 1200,
        tokens_output: 300,
        tokens_cache_read: 800,
        tokens_cache_write: 100,
        cost_total: 0.00125,
        cost_basis: "provider_billed",
        stop_reason: "tool_use",
        duration_ms: 1500,
      }),
      baseRow({
        event_id: "E4",
        event_type: "tool_call",
        created_at: "2026-12-05T15:00:02.250000Z",
        span_id: SPAN_TOOL_1,
        parent_span_id: SPAN_CALL_1,
        span_kind: "client",
        tool_name: "mcp.linear.get_issue",
        tool_call_id: "call_1",
        tool_arguments: '{"id":"BIT-1044"}',
        tool_result: '{"title":"secret private text"}',
        tool_is_error: false,
        permission_verdict: "approved",
        authz_basis: "policy:allow:read",
        duration_ms: 200,
      }),
      baseRow({
        event_id: "E5",
        event_type: "tool_call",
        created_at: "2026-12-05T15:00:02.400000Z",
        span_id: SPAN_TOOL_2,
        parent_span_id: SPAN_CALL_1,
        tool_name: "bash",
        tool_call_id: "call_2",
        tool_arguments: '{"command":"false"}',
        tool_result: "exit 1",
        tool_is_error: true,
        permission_verdict: "approved",
        authz_basis: "policy:allow:sandboxed",
        duration_ms: 100,
      }),
      baseRow({
        event_id: "E6",
        event_type: "model_response",
        created_at: "2026-12-05T15:00:03.000000Z",
        span_id: "bbb067aa0ba902b1",
        parent_span_id: SPAN_ROOT,
        model_id: "deepseek/deepseek-v4.1-flash-1017",
        provider: "openrouter",
        tokens_input: 1200,
        tokens_output: 300,
        cost_total: 0.00125,
        cost_basis: "provider_billed",
        stop_reason: "stop",
        content: "Private assistant reply",
        thinking: "Private chain of thought",
        duration_ms: 3000,
      }),
      baseRow({
        event_id: "E7",
        event_type: "session_end",
        created_at: "2026-12-05T15:00:03.010000Z",
        span_id: "ccc067aa0ba902c1",
        parent_span_id: SPAN_ROOT,
      }),
    ];

    const res = mapEventsToOtlp(rows, {
      serviceName: "dyfj-workbench",
      environment: "local",
      node: "workstation",
      includeContent: false,
    });

    assert.equal(res.stats.traceCount, 1);
    assert.equal(res.stats.skippedInvalidId, 0);

    const resourceAttrs = attrMap(
      res.request.resourceSpans[0].resource.attributes,
    );
    assert.equal(resourceAttrs["service.name"], "dyfj-workbench");
    assert.equal(resourceAttrs["deployment.environment.name"], "local");
    assert.equal(resourceAttrs["dyfj.node"], "workstation");

    const spans = spansOf(res);
    const root = spans.find((s) => s.spanId === SPAN_ROOT)!;
    const call = spans.find((s) => s.spanId === SPAN_CALL_1)!;
    const tool1 = spans.find((s) => s.spanId === SPAN_TOOL_1)!;
    const tool2 = spans.find((s) => s.spanId === SPAN_TOOL_2)!;

    assert.ok(root);
    assert.equal(root.name, "invoke_agent workbench");
    assert.equal(root.startTimeUnixNano, "1796482800000000000");
    assert.equal(root.endTimeUnixNano, "1796482803010000000");
    const rootAttrs = attrMap(root.attributes);
    assert.equal(rootAttrs["openinference.span.kind"], "AGENT");
    assert.equal(rootAttrs["session.id"], "01SESSIONPARENT00000000000");
    assert.equal(rootAttrs["gen_ai.operation.name"], "invoke_agent");
    assert.equal(
      rootAttrs["gen_ai.conversation.id"],
      "01SESSIONPARENT00000000000",
    );
    assert.equal(rootAttrs["llm.model_name"], "deepseek/deepseek-v4.1-flash-1017");
    assert.equal(rootAttrs["llm.provider"], "openrouter");
    // OpenInference token counts live on per-call LLM child spans when present
    // so viewers that roll up descendant spans do not double-count.
    assert.equal(rootAttrs["llm.token_count.prompt"], undefined);
    assert.equal(rootAttrs["llm.token_count.completion"], undefined);
    assert.equal(rootAttrs["llm.token_count.total"], undefined);
    assert.equal(rootAttrs["dyfj.turn_route"], "native");
    assert.equal(rootAttrs["dyfj.cost_total"], 0.00125);
    assert.equal(rootAttrs["dyfj.stop_reason"], "stop");
    assert.equal(rootAttrs["gen_ai.output.messages"], undefined);
    assert.equal(rootAttrs["input.value"], undefined);
    assert.equal(rootAttrs["output.value"], undefined);
    assert.equal(rootAttrs["dyfj.thinking"], undefined);
    assert.ok(root.events?.some((e) => e.name === "model_selected"));

    assert.ok(call);
    assert.equal(call.parentSpanId, SPAN_ROOT);
    assert.equal(call.kind, 3); // CLIENT
    assert.equal(call.startTimeUnixNano, "1796482800500000000");
    assert.equal(call.endTimeUnixNano, "1796482802000000000");
    const callAttrs = attrMap(call.attributes);
    assert.equal(callAttrs["openinference.span.kind"], "LLM");
    assert.equal(callAttrs["session.id"], "01SESSIONPARENT00000000000");
    assert.equal(callAttrs["gen_ai.operation.name"], "chat");
    assert.equal(callAttrs["gen_ai.provider.name"], "openrouter");
    assert.equal(callAttrs["llm.provider"], "openrouter");
    assert.equal(
      callAttrs["gen_ai.request.model"],
      "deepseek/deepseek-v4.1-flash-1017",
    );
    assert.equal(
      callAttrs["llm.model_name"],
      "deepseek/deepseek-v4.1-flash-1017",
    );
    assert.equal(callAttrs["gen_ai.usage.input_tokens"], "1200");
    assert.equal(callAttrs["gen_ai.usage.output_tokens"], "300");
    assert.equal(callAttrs["gen_ai.usage.cache_read.input_tokens"], "800");
    assert.equal(callAttrs["gen_ai.usage.cache_creation.input_tokens"], "100");
    assert.equal(callAttrs["llm.token_count.prompt"], "1200");
    assert.equal(callAttrs["llm.token_count.completion"], "300");
    assert.equal(callAttrs["llm.token_count.total"], "1500");
    assert.equal(callAttrs["llm.token_count.prompt_details.cache_read"], "800");
    assert.equal(callAttrs["llm.token_count.prompt_details.cache_write"], "100");
    assert.equal(callAttrs["dyfj.thinking"], undefined);
    assert.equal(callAttrs["output.value"], undefined);
    assert.equal(callAttrs["dyfj.upstream_provider"], "DeepSeek");
    assert.equal(callAttrs["dyfj.provider_call.order"], "1");
    assert.equal(callAttrs["dyfj.provider_call.purpose"], "initial");

    assert.ok(tool1);
    assert.equal(tool1.parentSpanId, SPAN_CALL_1);
    assert.equal(tool1.kind, 3); // CLIENT from span_kind='client'
    const tool1Attrs = attrMap(tool1.attributes);
    assert.equal(tool1Attrs["openinference.span.kind"], "TOOL");
    assert.equal(tool1Attrs["session.id"], "01SESSIONPARENT00000000000");
    assert.equal(tool1Attrs["gen_ai.operation.name"], "execute_tool");
    assert.equal(tool1Attrs["gen_ai.tool.name"], "mcp.linear.get_issue");
    assert.equal(tool1Attrs["tool.name"], "mcp.linear.get_issue");
    assert.equal(tool1Attrs["gen_ai.tool.call.id"], "call_1");
    assert.equal(tool1Attrs["dyfj.permission_verdict"], "approved");
    assert.equal(tool1Attrs["gen_ai.tool.call.arguments"], undefined);
    assert.equal(tool1Attrs["gen_ai.tool.call.result"], undefined);
    assert.equal(tool1Attrs["tool.parameters"], undefined);
    assert.equal(tool1Attrs["input.value"], undefined);
    assert.equal(tool1Attrs["output.value"], undefined);

    assert.ok(tool2);
    assert.equal(tool2.kind, 1); // INTERNAL
    assert.equal(tool2.status?.code, 2); // ERROR

    // Metadata-only check across serialized JSON
    const wire = JSON.stringify(res.request);
    assert.equal(wire.includes("Private user prompt"), false);
    assert.equal(wire.includes("Private assistant reply"), false);
    assert.equal(wire.includes("Private chain of thought"), false);
    assert.equal(wire.includes("secret private text"), false);
  });

  it("includes bounded content, thinking, and OpenInference I/O only when includeContent is true", () => {
    const bigResult = "x".repeat(20_000);
    const rows: DoltEventRow[] = [
      baseRow({
        event_id: "E1",
        event_type: "session_start",
        span_id: SPAN_ROOT,
        content: "Please read README.md",
      }),
      baseRow({
        event_id: "E1B",
        event_type: "provider_call",
        created_at: "2026-12-05T15:00:00.800000Z",
        span_id: SPAN_CALL_1,
        parent_span_id: SPAN_ROOT,
        model_id: "deepseek/deepseek-v4.1-flash-1017",
        provider: "openrouter",
        thinking: "Step 1 reasoning before read_file",
        duration_ms: 400,
      }),
      baseRow({
        event_id: "E2",
        event_type: "tool_call",
        created_at: "2026-12-05T15:00:01.000000Z",
        span_id: SPAN_TOOL_1,
        parent_span_id: SPAN_ROOT,
        tool_name: "read_file",
        tool_call_id: "call_r",
        tool_arguments: '{"path":"README.md"}',
        tool_result: bigResult,
        duration_ms: 15,
      }),
      baseRow({
        event_id: "E3",
        event_type: "model_response",
        created_at: "2026-12-05T15:00:02.000000Z",
        span_id: "bbb067aa0ba902b1",
        parent_span_id: SPAN_ROOT,
        content: "Done reading README.",
      }),
    ];

    const res = mapEventsToOtlp(rows, { includeContent: true });
    const spans = spansOf(res);
    const rootAttrs = attrMap(spans.find((s) => s.spanId === SPAN_ROOT)!.attributes);
    const callAttrs = attrMap(spans.find((s) => s.spanId === SPAN_CALL_1)!.attributes);
    const toolAttrs = attrMap(spans.find((s) => s.spanId === SPAN_TOOL_1)!.attributes);

    assert.equal(rootAttrs["gen_ai.input.messages"], "Please read README.md");
    assert.equal(rootAttrs["input.value"], "Please read README.md");
    assert.equal(rootAttrs["gen_ai.output.messages"], "Done reading README.");
    assert.equal(rootAttrs["output.value"], "Done reading README.");
    assert.equal(callAttrs["dyfj.thinking"], "Step 1 reasoning before read_file");
    assert.equal(callAttrs["output.value"], undefined);
    assert.equal(toolAttrs["gen_ai.tool.call.arguments"], '{"path":"README.md"}');
    assert.equal(toolAttrs["tool.parameters"], '{"path":"README.md"}');
    assert.equal(toolAttrs["input.value"], '{"path":"README.md"}');
    assert.equal(toolAttrs["input.mime_type"], "application/json");
    const resultStr = String(toolAttrs["gen_ai.tool.call.result"]);
    assert.ok(resultStr.length < 17_000);
    assert.ok(resultStr.endsWith("…[truncated]"));
    assert.equal(toolAttrs["output.value"], resultStr);

    // Truncated JSON tool arguments fall back to text/plain mime_type rather
    // than labeling truncated output as valid JSON.
    const truncatedRes = mapEventsToOtlp([
      baseRow({
        event_id: "E_TRUNC",
        event_type: "tool_call",
        span_id: SPAN_TOOL_2,
        tool_name: "write_file",
        tool_call_id: "call_w",
        tool_arguments: JSON.stringify({ content: "z".repeat(20_000) }),
        duration_ms: 5,
      }),
    ], { includeContent: true });
    const truncAttrs = attrMap(
      spansOf(truncatedRes).find((s) => s.spanId === SPAN_TOOL_2)!.attributes,
    );
    assert.equal(truncAttrs["input.mime_type"], "text/plain");
  });

  it("synthesizes timed approval.wait spans and handles ACP external-agent turns without leaking workspace paths", () => {
    const rows: DoltEventRow[] = [
      baseRow({
        event_id: "E1",
        event_type: "session_start",
        created_at: "2026-12-05T15:00:00.000000Z",
        span_id: SPAN_ROOT,
        turn_route: "acp",
      }),
      baseRow({
        event_id: "E2",
        event_type: "runner_selected",
        created_at: "2026-12-05T15:00:00.100000Z",
        span_id: "1234567890abcdef",
        parent_span_id: SPAN_ROOT,
        runner_kind: "external_agent",
        runner_profile: "codex-chatgpt",
        runner_protocol: "acp",
        runner_access_route: "subscription_oauth",
        runner_cost_basis: "subscription_quota",
        runner_workspace: "/srv/private/secret/repo",
      }),
      baseRow({
        event_id: "E3",
        event_type: "approval_parked",
        created_at: "2026-12-05T15:00:01.000000Z",
        span_id: SPAN_PARKED,
        resource: "approval-uuid-1",
        tool_name: "bash",
      }),
      baseRow({
        event_id: "E4",
        event_type: "approval_resolved",
        created_at: "2026-12-05T15:00:11.000000Z",
        span_id: SPAN_RESOLVED,
        resource: "approval-uuid-1",
        tool_name: "bash",
        principal_type: "human",
        principal_id: "user",
        permission_verdict: "approved",
      }),
      baseRow({
        event_id: "E5",
        event_type: "agent_permission",
        created_at: "2026-12-05T15:00:12.000000Z",
        span_id: "fedcba0987654321",
        parent_span_id: SPAN_ROOT,
        permission_verdict: "approved",
      }),
      baseRow({
        event_id: "E6",
        event_type: "agent_response",
        created_at: "2026-12-05T15:00:15.000000Z",
        span_id: "abcdef1234567890",
        parent_span_id: SPAN_ROOT,
        model_id: "codex-chatgpt/gpt-6.2-sol",
        runner_profile: "codex-chatgpt",
        runner_protocol: "acp",
        runner_stop_reason: "end_turn",
        runner_access_route: "subscription_oauth",
        runner_cost_basis: "subscription_quota",
        runner_evidence_scope: "outer_only",
        runner_workspace: "/srv/private/secret/repo",
        tokens_input: 5000,
        tokens_output: 400,
        duration_ms: 15000,
      }),
    ];

    const res = mapEventsToOtlp(rows, { includeContent: false });
    const spans = spansOf(res);
    const root = spans.find((s) => s.spanId === SPAN_ROOT)!;
    const wait = spans.find((s) => s.name === "approval.wait bash")!;

    assert.ok(wait);
    assert.equal(wait.parentSpanId, SPAN_ROOT);
    assert.equal(wait.startTimeUnixNano, "1796482801000000000");
    assert.equal(wait.endTimeUnixNano, "1796482811000000000");
    const waitAttrs = attrMap(wait.attributes);
    assert.equal(waitAttrs["dyfj.permission_verdict"], "approved");
    assert.equal(waitAttrs["dyfj.approval.id"], "approval-uuid-1");

    const rootAttrs = attrMap(root.attributes);
    assert.equal(rootAttrs["gen_ai.request.model"], "codex-chatgpt/gpt-6.2-sol");
    assert.equal(rootAttrs["dyfj.runner.profile"], "codex-chatgpt");
    assert.equal(rootAttrs["dyfj.runner.evidence_scope"], "outer_only");
    assert.equal(rootAttrs["gen_ai.usage.input_tokens"], "5000");
    assert.ok(root.events?.some((e) => e.name === "agent_permission"));

    // Absolute workspace path never leaks
    assert.equal(JSON.stringify(res.request).includes("/srv/private"), false);
  });

  it("links dispatched child sessions to coordinator dispatch_started and chains multi-turn traces", () => {
    const rows: DoltEventRow[] = [
      // Coordinator turn 1 dispatches child
      baseRow({
        event_id: "E1",
        session_id: "S_PARENT",
        trace_id: TRACE_A,
        span_id: SPAN_ROOT,
        event_type: "session_start",
        created_at: "2026-12-05T15:00:00.000000Z",
      }),
      baseRow({
        event_id: "E2",
        session_id: "S_PARENT",
        trace_id: TRACE_A,
        span_id: SPAN_DISPATCH,
        parent_span_id: SPAN_ROOT,
        event_type: "dispatch_started",
        resource: "S_CHILD",
        lineage_label: "alpha",
        lineage_depth: 1,
        model_id: "deepseek/deepseek-v4.1-flash-1017",
        created_at: "2026-12-05T15:00:01.000000Z",
      }),
      // Child session turn 1
      baseRow({
        event_id: "E3",
        session_id: "S_CHILD",
        parent_session_id: "S_PARENT",
        lineage_depth: 1,
        lineage_label: "alpha",
        trace_id: TRACE_CHILD,
        span_id: SPAN_CHILD_ROOT,
        event_type: "session_start",
        created_at: "2026-12-05T15:00:02.000000Z",
      }),
      // Coordinator turn 2
      baseRow({
        event_id: "E4",
        session_id: "S_PARENT",
        trace_id: TRACE_B,
        span_id: SPAN_ROOT_2,
        event_type: "session_start",
        created_at: "2026-12-05T15:01:00.000000Z",
      }),
    ];

    const res = mapEventsToOtlp(rows);
    const spans = spansOf(res);

    const dispatchSpan = spans.find((s) => s.spanId === SPAN_DISPATCH)!;
    assert.equal(dispatchSpan.kind, 4); // PRODUCER
    assert.equal(attrMap(dispatchSpan.attributes)["dyfj.child_session_id"], "S_CHILD");

    const childRoot = spans.find((s) => s.spanId === SPAN_CHILD_ROOT)!;
    assert.equal(childRoot.name, "invoke_agent alpha");
    assert.equal(childRoot.links?.length, 1);
    assert.equal(childRoot.links![0].traceId, TRACE_A);
    assert.equal(childRoot.links![0].spanId, SPAN_DISPATCH);
    assert.equal(attrMap(childRoot.links![0].attributes)["dyfj.link.type"], "dispatch");

    const parentTurn2 = spans.find((s) => s.spanId === SPAN_ROOT_2)!;
    assert.equal(parentTurn2.links?.length, 1);
    assert.equal(parentTurn2.links![0].traceId, TRACE_A);
    assert.equal(parentTurn2.links![0].spanId, SPAN_ROOT);
    assert.equal(
      attrMap(parentTurn2.links![0].attributes)["dyfj.link.type"],
      "previous_turn",
    );
  });

  it("synthesizes a distinct root spanId when session_start is missing and the first row has no parent", () => {
    const rows: DoltEventRow[] = [
      baseRow({
        event_id: "E1",
        event_type: "approval_parked",
        created_at: "2026-12-05T15:00:01.000000Z",
        span_id: SPAN_PARKED,
        parent_span_id: null,
        resource: "approval-uuid-2",
        tool_name: "bash",
      }),
      baseRow({
        event_id: "E2",
        event_type: "approval_resolved",
        created_at: "2026-12-05T15:00:05.000000Z",
        span_id: SPAN_RESOLVED,
        parent_span_id: null,
        resource: "approval-uuid-2",
        tool_name: "bash",
        permission_verdict: "approved",
      }),
    ];

    const res = mapEventsToOtlp(rows);
    const spans = spansOf(res);
    assert.equal(spans.length, 2);
    const root = spans.find((s) => s.name === "invoke_agent workbench")!;
    const wait = spans.find((s) => s.name === "approval.wait bash")!;
    assert.ok(root);
    assert.ok(wait);
    assert.notEqual(root.spanId, wait.spanId);
    assert.equal(wait.parentSpanId, root.spanId);
    assert.notEqual(wait.parentSpanId, wait.spanId);
  });

  it("skips rows with non-canonical trace/span IDs and reports counts explicitly", () => {
    const rows: DoltEventRow[] = [
      baseRow({
        event_id: "BAD1",
        trace_id: "legacy-non-hex-trace",
        span_id: SPAN_ROOT,
      }),
      baseRow({
        event_id: "BAD2",
        trace_id: "00000000000000000000000000000000",
        span_id: SPAN_ROOT,
      }),
      baseRow({
        event_id: "GOOD1",
        trace_id: TRACE_A,
        span_id: SPAN_ROOT,
      }),
    ];

    const res = mapEventsToOtlp(rows);
    assert.equal(res.stats.skippedInvalidId, 2);
    assert.equal(res.stats.traceCount, 1);
    assert.equal(spansOf(res).length, 1);
  });

  it("chunks OTLP spans into bounded batches preserving resource and scope", () => {
    const rows: DoltEventRow[] = [
      baseRow({ event_id: "E1", span_id: SPAN_ROOT, event_type: "session_start" }),
      baseRow({
        event_id: "E2",
        span_id: SPAN_CALL_1,
        parent_span_id: SPAN_ROOT,
        event_type: "provider_call",
        created_at: "2026-12-05T15:00:01.000000Z",
        duration_ms: 500,
      }),
      baseRow({
        event_id: "E3",
        span_id: SPAN_TOOL_1,
        parent_span_id: SPAN_CALL_1,
        event_type: "tool_call",
        tool_name: "read_file",
        created_at: "2026-12-05T15:00:01.200000Z",
        duration_ms: 100,
      }),
    ];
    const mapped = mapEventsToOtlp(rows);
    const batches = chunkOtlpSpans(mapped.request, 2);
    assert.equal(batches.length, 2);
    assert.equal(batches[0].resourceSpans[0].scopeSpans[0].spans.length, 2);
    assert.equal(batches[1].resourceSpans[0].scopeSpans[0].spans.length, 1);
  });
});
