import { createHash } from "node:crypto";

/**
 * Pure projection from DYFJ Dolt `events` rows into OTLP/HTTP JSON
 * (`opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest`) using
 * OpenTelemetry GenAI semantic conventions (`gen_ai.*`) plus `dyfj.*`
 * attributes.
 *
 * Zero database, filesystem, network, or OTel SDK coupling: the batch CLI
 * (`export-otlp.ts`) and any future continuous tailer or cluster forwarder
 * share this module directly.
 */

export interface DoltEventRow {
  event_id: string;
  session_id: string;
  event_type: string;
  created_at: string | number | Date;
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  trace_flags: number | string | null;
  trace_state: string | null;
  span_kind: string | null;
  parent_is_remote: boolean | number | string | null;
  principal_id: string | null;
  principal_type: string | null;
  action: string | null;
  resource: string | null;
  authz_basis: string | null;
  model_id: string | null;
  provider: string | null;
  api: string | null;
  runner_kind: string | null;
  runner_profile: string | null;
  runner_protocol: string | null;
  runner_protocol_version: string | null;
  runner_stop_reason: string | null;
  runner_external_session_id: string | null;
  runner_agent_name: string | null;
  runner_agent_version: string | null;
  runner_transport: string | null;
  runner_access_route: string | null;
  runner_cost_basis: string | null;
  runner_workspace: string | null;
  runner_evidence_scope: string | null;
  runner_auth_type: string | null;
  permission_verdict: string | null;
  parent_session_id: string | null;
  lineage_depth: number | string | null;
  lineage_label: string | null;
  reasoning_effort: string | null;
  turn_route: string | null;
  model_family: string | null;
  tokens_input: number | string | null;
  tokens_output: number | string | null;
  tokens_cache_read: number | string | null;
  tokens_cache_write: number | string | null;
  cost_total: number | string | null;
  cost_basis: string | null;
  content: string | null;
  stop_reason: string | null;
  provider_call_order: number | string | null;
  provider_call_purpose: string | null;
  provider_error_class: string | null;
  upstream_provider: string | null;
  provider_generation_id: string | null;
  unparsed_tool_call_count: number | string | null;
  tool_name: string | null;
  tool_call_id: string | null;
  tool_arguments: string | null;
  tool_result: string | null;
  tool_is_error: boolean | number | string | null;
  thinking: string | null;
  duration_ms: number | string | null;
}

export type OtlpAnyValue =
  | { stringValue: string }
  | { intValue: string }
  | { doubleValue: number }
  | { boolValue: boolean }
  | { arrayValue: { values: OtlpAnyValue[] } };

export interface OtlpKeyValue {
  key: string;
  value: OtlpAnyValue;
}

export interface OtlpSpanEvent {
  timeUnixNano: string;
  name: string;
  attributes?: OtlpKeyValue[];
}

export interface OtlpSpanLink {
  traceId: string;
  spanId: string;
  traceState?: string;
  attributes?: OtlpKeyValue[];
}

export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  traceState?: string;
  flags?: number;
  name: string;
  kind: 0 | 1 | 2 | 3 | 4 | 5;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtlpKeyValue[];
  events?: OtlpSpanEvent[];
  links?: OtlpSpanLink[];
  status?: { code: 0 | 1 | 2; message?: string };
}

export interface OtlpExportTraceServiceRequest {
  resourceSpans: Array<{
    resource: { attributes: OtlpKeyValue[] };
    scopeSpans: Array<{
      scope: { name: string; version: string };
      spans: OtlpSpan[];
    }>;
  }>;
}

export interface OtlpMapOptions {
  serviceName?: string;
  environment?: string;
  node?: string;
  includeContent?: boolean;
  maxContentBytes?: number;
}

export interface OtlpMapStats {
  inputRows: number;
  traceCount: number;
  spanCount: number;
  eventCount: number;
  skippedInvalidId: number;
  skippedInvalidTimestamp: number;
}

export interface OtlpMapResult {
  request: OtlpExportTraceServiceRequest;
  stats: OtlpMapStats;
}

const TRACE_ID_RE = /^[0-9a-f]{32}$/;
const SPAN_ID_RE = /^[0-9a-f]{16}$/;
const ALL_ZERO_RE = /^0+$/;
const DEFAULT_MAX_CONTENT_BYTES = 16_384;
const TRUNCATION_SUFFIX = "…[truncated]";
const SCOPE_NAME = "dyfj.otlp-exporter";
const SCOPE_VERSION = "0.1.0";

const SPAN_KIND_MAP: Record<string, 1 | 2 | 3 | 4 | 5> = {
  internal: 1,
  server: 2,
  client: 3,
  producer: 4,
  consumer: 5,
};

function normalizeHexId(
  value: string | null | undefined,
  pattern: RegExp,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (!pattern.test(trimmed) || ALL_ZERO_RE.test(trimmed)) return null;
  return trimmed;
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asInt(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isInteger(n) ? n : null;
}

function asFloat(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function asBool(value: boolean | number | string | null | undefined): boolean {
  return value === true || value === 1 || value === "1" || value === "true";
}

function mapSpanKind(
  kind: string | null | undefined,
  fallback: 1 | 2 | 3 | 4 | 5,
): 1 | 2 | 3 | 4 | 5 {
  if (typeof kind !== "string") return fallback;
  return SPAN_KIND_MAP[kind.toLowerCase()] ?? fallback;
}

/**
 * Parse an ISO-8601 timestamp, MySQL/Dolt `YYYY-MM-DD HH:MM:SS[.ffffff]`
 * timestamp, decimal Unix seconds (`UNIX_TIMESTAMP(created_at)`), numeric ms,
 * or `Date` into UTC nanoseconds since Unix epoch.
 */
export function parseTimestampToUnixNano(
  value: string | number | Date | null | undefined,
): bigint | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? null : BigInt(ms) * 1_000_000n;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    if (Math.abs(value) >= 1e12) {
      return BigInt(Math.trunc(value)) * 1_000_000n;
    }
    return parseTimestampToUnixNano(value.toFixed(6));
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;

  const epochMatch = trimmed.match(/^(\d+)(?:\.(\d+))?$/);
  if (epochMatch !== null) {
    const secs = BigInt(epochMatch[1]);
    const frac = (epochMatch[2] ?? "").padEnd(9, "0").slice(0, 9);
    return secs * 1_000_000_000n + BigInt(frac);
  }

  const isoMatch = trimmed.match(
    /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/,
  );
  if (isoMatch !== null) {
    const tz = isoMatch[4] ?? "Z";
    const baseMs = Date.parse(`${isoMatch[1]}T${isoMatch[2]}${tz}`);
    if (Number.isNaN(baseMs)) return null;
    const fracNs = BigInt((isoMatch[3] ?? "").padEnd(9, "0").slice(0, 9));
    return BigInt(baseMs) * 1_000_000n + fracNs;
  }

  const fallbackMs = Date.parse(trimmed);
  return Number.isNaN(fallbackMs) ? null : BigInt(fallbackMs) * 1_000_000n;
}

function boundText(value: string, maxBytes: number): string {
  const buf = Buffer.from(value, "utf8");
  if (buf.byteLength <= maxBytes) return value;
  const suffixBytes = Buffer.byteLength(TRUNCATION_SUFFIX, "utf8");
  const keep = Math.max(0, maxBytes - suffixBytes);
  // Slice by code points so multi-byte UTF-8 characters are never split.
  let out = "";
  let used = 0;
  for (const ch of value) {
    const len = Buffer.byteLength(ch, "utf8");
    if (used + len > keep) break;
    out += ch;
    used += len;
  }
  return out + TRUNCATION_SUFFIX;
}

class AttrBuilder {
  readonly #byKey = new Map<string, OtlpAnyValue>();

  str(key: string, value: string | null | undefined): void {
    const clean = asNonEmptyString(value);
    if (clean !== null) this.#byKey.set(key, { stringValue: clean });
  }

  rawStr(key: string, value: string | null | undefined): void {
    if (typeof value === "string" && value.length > 0) {
      this.#byKey.set(key, { stringValue: value });
    }
  }

  int(key: string, value: number | string | null | undefined): void {
    const n = asInt(value);
    if (n !== null) this.#byKey.set(key, { intValue: String(n) });
  }

  double(key: string, value: number | string | null | undefined): void {
    const n = asFloat(value);
    if (n !== null) this.#byKey.set(key, { doubleValue: n });
  }

  bool(key: string, value: boolean): void {
    this.#byKey.set(key, { boolValue: value });
  }

  strArray(key: string, values: readonly string[]): void {
    if (values.length === 0) return;
    this.#byKey.set(key, {
      arrayValue: { values: values.map((v) => ({ stringValue: v })) },
    });
  }

  build(): OtlpKeyValue[] {
    return Array.from(this.#byKey.entries(), ([key, value]) => ({
      key,
      value,
    }));
  }
}

interface ParsedRow {
  row: DoltEventRow;
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  tsNano: bigint;
}

interface TraceWork {
  traceId: string;
  sessionId: string;
  rows: ParsedRow[];
  firstTs: bigint;
  rootSpanId: string;
}

function durationRange(
  endNano: bigint,
  durationMs: number | string | null | undefined,
): { start: bigint; end: bigint } {
  const ms = asFloat(durationMs);
  if (ms === null || ms < 0) return { start: endNano, end: endNano };
  const deltaNs = BigInt(Math.round(ms * 1_000_000));
  const start = endNano > deltaNs ? endNano - deltaNs : 0n;
  return { start, end: endNano };
}

function buildResourceAttributes(options: OtlpMapOptions): OtlpKeyValue[] {
  const attrs = new AttrBuilder();
  attrs.str("service.name", options.serviceName ?? "dyfj-workbench");
  attrs.str("deployment.environment.name", options.environment ?? "local");
  attrs.str("dyfj.node", options.node);
  return attrs.build();
}

function isValidJsonText(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function addOpenInferenceTokenCounts(
  attrs: AttrBuilder,
  row: DoltEventRow,
): void {
  const input = asInt(row.tokens_input);
  const output = asInt(row.tokens_output);
  if (input !== null) attrs.int("llm.token_count.prompt", input);
  if (output !== null) attrs.int("llm.token_count.completion", output);
  if (input !== null && output !== null) {
    attrs.int("llm.token_count.total", input + output);
  }
  attrs.int("llm.token_count.prompt_details.cache_read", row.tokens_cache_read);
  attrs.int(
    "llm.token_count.prompt_details.cache_write",
    row.tokens_cache_write,
  );
}

function buildProviderCallSpan(
  entry: ParsedRow,
  rootSpanId: string,
  includeContent: boolean,
  maxContentBytes: number,
): OtlpSpan {
  const { row } = entry;
  const { start, end } = durationRange(entry.tsNano, row.duration_ms);
  const attrs = new AttrBuilder();
  attrs.str("openinference.span.kind", "LLM");
  attrs.str("session.id", row.session_id);
  attrs.str("gen_ai.operation.name", "chat");
  attrs.str("gen_ai.conversation.id", row.session_id);
  attrs.str("gen_ai.provider.name", row.provider);
  attrs.str("gen_ai.request.model", row.model_id);
  attrs.str("llm.provider", row.provider);
  attrs.str("llm.model_name", row.model_id);
  attrs.str("gen_ai.response.id", row.provider_generation_id);
  attrs.int("gen_ai.usage.input_tokens", row.tokens_input);
  attrs.int("gen_ai.usage.output_tokens", row.tokens_output);
  attrs.int("gen_ai.usage.cache_read.input_tokens", row.tokens_cache_read);
  attrs.int("gen_ai.usage.cache_creation.input_tokens", row.tokens_cache_write);
  addOpenInferenceTokenCounts(attrs, row);
  if (asNonEmptyString(row.stop_reason) !== null) {
    attrs.strArray("gen_ai.response.finish_reasons", [row.stop_reason!.trim()]);
    attrs.str("dyfj.stop_reason", row.stop_reason);
  }
  attrs.str("dyfj.upstream_provider", row.upstream_provider);
  attrs.double("dyfj.cost_total", row.cost_total);
  attrs.str("dyfj.cost_basis", row.cost_basis);
  attrs.int("dyfj.provider_call.order", row.provider_call_order);
  attrs.str("dyfj.provider_call.purpose", row.provider_call_purpose);
  attrs.str("dyfj.reasoning_effort", row.reasoning_effort);
  attrs.int("dyfj.unparsed_tool_call_count", row.unparsed_tool_call_count);

  if (includeContent && typeof row.thinking === "string" && row.thinking.length > 0) {
    attrs.rawStr("dyfj.thinking", boundText(row.thinking, maxContentBytes));
  }

  const errClass = asNonEmptyString(row.provider_error_class);
  if (errClass !== null) attrs.str("error.type", errClass);

  const model = asNonEmptyString(row.model_id);
  return {
    traceId: entry.traceId,
    spanId: entry.spanId,
    parentSpanId: entry.parentSpanId ?? rootSpanId,
    ...(asNonEmptyString(row.trace_state) !== null
      ? { traceState: row.trace_state!.trim() }
      : {}),
    ...(asInt(row.trace_flags) !== null ? { flags: asInt(row.trace_flags)! } : {}),
    name: model !== null ? `chat ${model}` : "chat",
    kind: mapSpanKind(row.span_kind, 3),
    startTimeUnixNano: start.toString(),
    endTimeUnixNano: end.toString(),
    attributes: attrs.build(),
    ...(errClass !== null
      ? { status: { code: 2 as const, message: errClass } }
      : {}),
  };
}

function buildToolCallSpan(
  entry: ParsedRow,
  rootSpanId: string,
  includeContent: boolean,
  maxContentBytes: number,
): OtlpSpan {
  const { row } = entry;
  const { start, end } = durationRange(entry.tsNano, row.duration_ms);
  const attrs = new AttrBuilder();
  attrs.str("openinference.span.kind", "TOOL");
  attrs.str("session.id", row.session_id);
  attrs.str("gen_ai.operation.name", "execute_tool");
  attrs.str("gen_ai.conversation.id", row.session_id);
  attrs.str("gen_ai.tool.name", row.tool_name);
  attrs.str("tool.name", row.tool_name);
  attrs.str("gen_ai.tool.call.id", row.tool_call_id);
  attrs.str("dyfj.permission_verdict", row.permission_verdict);
  attrs.str("dyfj.authz_basis", row.authz_basis);

  const isError = asBool(row.tool_is_error);
  if (isError) attrs.bool("dyfj.tool.is_error", true);

  if (includeContent) {
    if (typeof row.tool_arguments === "string" && row.tool_arguments.length > 0) {
      const boundedArgs = boundText(row.tool_arguments, maxContentBytes);
      attrs.rawStr("gen_ai.tool.call.arguments", boundedArgs);
      attrs.rawStr("tool.parameters", boundedArgs);
      attrs.rawStr("input.value", boundedArgs);
      attrs.str(
        "input.mime_type",
        isValidJsonText(boundedArgs) ? "application/json" : "text/plain",
      );
    }
    if (typeof row.tool_result === "string" && row.tool_result.length > 0) {
      const boundedResult = boundText(row.tool_result, maxContentBytes);
      attrs.rawStr("gen_ai.tool.call.result", boundedResult);
      attrs.rawStr("output.value", boundedResult);
      attrs.str("output.mime_type", "text/plain");
    }
  }

  const toolName = asNonEmptyString(row.tool_name);
  return {
    traceId: entry.traceId,
    spanId: entry.spanId,
    parentSpanId: entry.parentSpanId ?? rootSpanId,
    ...(asNonEmptyString(row.trace_state) !== null
      ? { traceState: row.trace_state!.trim() }
      : {}),
    ...(asInt(row.trace_flags) !== null ? { flags: asInt(row.trace_flags)! } : {}),
    name: toolName !== null ? `execute_tool ${toolName}` : "execute_tool",
    kind: mapSpanKind(row.span_kind, 1),
    startTimeUnixNano: start.toString(),
    endTimeUnixNano: end.toString(),
    attributes: attrs.build(),
    ...(isError ? { status: { code: 2 as const, message: "tool_error" } } : {}),
  };
}

function buildDispatchSpan(entry: ParsedRow, rootSpanId: string): OtlpSpan {
  const { row } = entry;
  const attrs = new AttrBuilder();
  attrs.str("openinference.span.kind", "CHAIN");
  attrs.str("session.id", row.session_id);
  attrs.str("dyfj.event.type", "dispatch_started");
  attrs.str("gen_ai.conversation.id", row.session_id);
  attrs.str("dyfj.child_session_id", row.resource);
  attrs.str("dyfj.lineage_label", row.lineage_label);
  attrs.int("dyfj.lineage_depth", row.lineage_depth);
  attrs.str("gen_ai.request.model", row.model_id);
  attrs.str("dyfj.reasoning_effort", row.reasoning_effort);
  attrs.str("dyfj.turn_route", row.turn_route);
  const label = asNonEmptyString(row.lineage_label) ??
    asNonEmptyString(row.resource) ?? "child";
  return {
    traceId: entry.traceId,
    spanId: entry.spanId,
    parentSpanId: entry.parentSpanId ?? rootSpanId,
    name: `dispatch ${label}`,
    kind: 4, // PRODUCER
    startTimeUnixNano: entry.tsNano.toString(),
    endTimeUnixNano: entry.tsNano.toString(),
    attributes: attrs.build(),
  };
}

function buildApprovalSpansAndEvents(
  entries: readonly ParsedRow[],
  rootSpanId: string,
): { spans: OtlpSpan[]; events: OtlpSpanEvent[] } {
  const parkedById = new Map<string, ParsedRow[]>();
  const spans: OtlpSpan[] = [];
  const events: OtlpSpanEvent[] = [];

  for (const entry of entries) {
    const approvalId = asNonEmptyString(entry.row.resource);
    if (entry.row.event_type === "approval_parked") {
      if (approvalId === null) {
        events.push(lifecycleEvent(entry));
        continue;
      }
      const list = parkedById.get(approvalId) ?? [];
      list.push(entry);
      parkedById.set(approvalId, list);
    } else if (entry.row.event_type === "approval_resolved") {
      const queue = approvalId !== null ? parkedById.get(approvalId) : undefined;
      const parked = queue?.shift();
      if (parked === undefined) {
        events.push(lifecycleEvent(entry));
        continue;
      }
      const end = entry.tsNano >= parked.tsNano ? entry.tsNano : parked.tsNano;
      const attrs = new AttrBuilder();
      attrs.str("openinference.span.kind", "CHAIN");
      attrs.str("session.id", entry.row.session_id);
      attrs.str("dyfj.event.type", "approval_wait");
      attrs.str("gen_ai.conversation.id", entry.row.session_id);
      attrs.str("dyfj.approval.id", approvalId);
      attrs.str("gen_ai.tool.name", entry.row.tool_name ?? parked.row.tool_name);
      attrs.str("dyfj.permission_verdict", entry.row.permission_verdict);
      attrs.str("dyfj.principal_type", entry.row.principal_type);
      attrs.str("dyfj.principal_id", entry.row.principal_id);
      const tool = asNonEmptyString(entry.row.tool_name ?? parked.row.tool_name);
      spans.push({
        traceId: parked.traceId,
        spanId: parked.spanId,
        parentSpanId: rootSpanId,
        name: tool !== null ? `approval.wait ${tool}` : "approval.wait",
        kind: 1,
        startTimeUnixNano: parked.tsNano.toString(),
        endTimeUnixNano: end.toString(),
        attributes: attrs.build(),
      });
    }
  }

  for (const remaining of parkedById.values()) {
    for (const unmatched of remaining) events.push(lifecycleEvent(unmatched));
  }
  return { spans, events };
}

function lifecycleEvent(entry: ParsedRow): OtlpSpanEvent {
  const { row } = entry;
  const attrs = new AttrBuilder();
  attrs.str("dyfj.event.id", row.event_id);
  attrs.str("gen_ai.request.model", row.model_id);
  attrs.str("gen_ai.provider.name", row.provider);
  attrs.str("gen_ai.tool.name", row.tool_name);
  attrs.str("dyfj.permission_verdict", row.permission_verdict);
  attrs.str("dyfj.runner.profile", row.runner_profile);
  attrs.str("dyfj.runner.protocol", row.runner_protocol);
  attrs.str("dyfj.stop_reason", row.stop_reason);
  attrs.str("error.type", row.provider_error_class);
  attrs.double("dyfj.cost_total", row.cost_total);
  attrs.int("gen_ai.usage.input_tokens", row.tokens_input);
  attrs.int("gen_ai.usage.output_tokens", row.tokens_output);
  const built = attrs.build();
  return {
    timeUnixNano: entry.tsNano.toString(),
    name: row.event_type,
    ...(built.length > 0 ? { attributes: built } : {}),
  };
}

function buildTraceSpans(
  trace: TraceWork,
  links: OtlpSpanLink[],
  includeContent: boolean,
  maxContentBytes: number,
): { spans: OtlpSpan[]; eventCount: number } {
  const startEntry = trace.rows.find((e) => e.row.event_type === "session_start");
  const rootSpanId = trace.rootSpanId;
  const rootAttrs = new AttrBuilder();
  rootAttrs.str("openinference.span.kind", "AGENT");
  rootAttrs.str("session.id", trace.sessionId);
  rootAttrs.str("gen_ai.operation.name", "invoke_agent");
  rootAttrs.str("gen_ai.conversation.id", trace.sessionId);

  const label = asNonEmptyString(startEntry?.row.lineage_label) ?? "workbench";
  rootAttrs.str("gen_ai.agent.name", label);

  if (startEntry !== undefined) {
    const r = startEntry.row;
    rootAttrs.str("dyfj.turn_route", r.turn_route);
    rootAttrs.str("dyfj.parent_session_id", r.parent_session_id);
    rootAttrs.int("dyfj.lineage_depth", r.lineage_depth);
    rootAttrs.str("dyfj.lineage_label", r.lineage_label);
    rootAttrs.str("gen_ai.request.model", r.model_id);
    rootAttrs.str("llm.model_name", r.model_id);
    rootAttrs.str("dyfj.reasoning_effort", r.reasoning_effort);
    rootAttrs.str("dyfj.model_family", r.model_family);
    rootAttrs.str("dyfj.principal_type", r.principal_type);
    if (includeContent && typeof r.content === "string" && r.content.length > 0) {
      const boundedInput = boundText(r.content, maxContentBytes);
      rootAttrs.rawStr("gen_ai.input.messages", boundedInput);
      rootAttrs.rawStr("input.value", boundedInput);
      rootAttrs.str("input.mime_type", "text/plain");
    }
  }

  const childSpans: OtlpSpan[] = [];
  const rootEvents: OtlpSpanEvent[] = [];
  const approvalRows: ParsedRow[] = [];
  const hasProviderCallUsage = trace.rows.some(
    (e) =>
      e.row.event_type === "provider_call" &&
      (asInt(e.row.tokens_input) !== null ||
        asInt(e.row.tokens_output) !== null),
  );
  let rootStart = startEntry?.tsNano ?? trace.firstTs;
  let rootEnd = rootStart;
  let rootError: string | null = null;

  for (const entry of trace.rows) {
    const { row } = entry;
    if (entry.tsNano > rootEnd) rootEnd = entry.tsNano;
    if (entry.tsNano < rootStart) rootStart = entry.tsNano;

    if (row.event_type === "session_start") continue;
    if (row.event_type === "provider_call") {
      const span = buildProviderCallSpan(
        entry,
        rootSpanId,
        includeContent,
        maxContentBytes,
      );
      const sStart = BigInt(span.startTimeUnixNano);
      if (sStart < rootStart) rootStart = sStart;
      childSpans.push(span);
      continue;
    }
    if (row.event_type === "tool_call") {
      const span = buildToolCallSpan(
        entry,
        rootSpanId,
        includeContent,
        maxContentBytes,
      );
      const sStart = BigInt(span.startTimeUnixNano);
      if (sStart < rootStart) rootStart = sStart;
      childSpans.push(span);
      continue;
    }
    if (row.event_type === "dispatch_started") {
      childSpans.push(buildDispatchSpan(entry, rootSpanId));
      continue;
    }
    if (
      row.event_type === "approval_parked" ||
      row.event_type === "approval_resolved"
    ) {
      approvalRows.push(entry);
      continue;
    }

    // Aggregate turn-level rollups onto the root span without leaking
    // private workspace paths or raw content unless explicitly requested.
    if (row.event_type === "model_response" || row.event_type === "agent_response") {
      rootAttrs.str("gen_ai.request.model", row.model_id);
      rootAttrs.str("llm.model_name", row.model_id);
      rootAttrs.str("gen_ai.provider.name", row.provider ?? row.runner_profile);
      rootAttrs.str("llm.provider", row.provider ?? row.runner_profile);
      rootAttrs.int("gen_ai.usage.input_tokens", row.tokens_input);
      rootAttrs.int("gen_ai.usage.output_tokens", row.tokens_output);
      rootAttrs.int("gen_ai.usage.cache_read.input_tokens", row.tokens_cache_read);
      rootAttrs.int("gen_ai.usage.cache_creation.input_tokens", row.tokens_cache_write);
      // Deduplicate only OpenInference llm.token_count.* on the AGENT root when
      // token-bearing LLM child spans exist (gen_ai.usage.* stays on the root
      // as a turn-level rollup).
      if (!hasProviderCallUsage) {
        addOpenInferenceTokenCounts(rootAttrs, row);
      }
      rootAttrs.double("dyfj.cost_total", row.cost_total);
      rootAttrs.str("dyfj.cost_basis", row.cost_basis ?? row.runner_cost_basis);
      rootAttrs.str("dyfj.stop_reason", row.stop_reason ?? row.runner_stop_reason);
      rootAttrs.str("dyfj.runner.profile", row.runner_profile);
      rootAttrs.str("dyfj.runner.protocol", row.runner_protocol);
      rootAttrs.str("dyfj.runner.access_route", row.runner_access_route);
      rootAttrs.str("dyfj.runner.evidence_scope", row.runner_evidence_scope);
      if (row.stop_reason === "error") rootError ??= "stop_reason:error";
      if (includeContent) {
        if (typeof row.content === "string" && row.content.length > 0) {
          const boundedOutput = boundText(row.content, maxContentBytes);
          rootAttrs.rawStr("gen_ai.output.messages", boundedOutput);
          rootAttrs.rawStr("output.value", boundedOutput);
          rootAttrs.str("output.mime_type", "text/plain");
        }
        if (typeof row.thinking === "string" && row.thinking.length > 0) {
          rootAttrs.rawStr(
            "dyfj.thinking",
            boundText(row.thinking, maxContentBytes),
          );
        }
      }
    } else if (row.event_type === "runner_selected") {
      rootAttrs.str("dyfj.runner.profile", row.runner_profile);
      rootAttrs.str("dyfj.runner.protocol", row.runner_protocol);
      rootAttrs.str("dyfj.runner.access_route", row.runner_access_route);
      rootAttrs.str("dyfj.runner.cost_basis", row.runner_cost_basis);
    } else if (row.event_type === "error") {
      rootError = asNonEmptyString(row.provider_error_class) ??
        asNonEmptyString(row.stop_reason) ?? "turn_error";
    }

    rootEvents.push(lifecycleEvent(entry));
  }

  const approvals = buildApprovalSpansAndEvents(approvalRows, rootSpanId);
  childSpans.push(...approvals.spans);
  rootEvents.push(...approvals.events);

  const rootSpan: OtlpSpan = {
    traceId: trace.traceId,
    spanId: rootSpanId,
    ...(startEntry?.parentSpanId !== null && startEntry?.parentSpanId !== undefined
      ? { parentSpanId: startEntry.parentSpanId }
      : {}),
    ...(asNonEmptyString(startEntry?.row.trace_state) !== null
      ? { traceState: startEntry!.row.trace_state!.trim() }
      : {}),
    ...(asInt(startEntry?.row.trace_flags) !== null
      ? { flags: asInt(startEntry!.row.trace_flags)! }
      : {}),
    name: `invoke_agent ${label}`,
    kind: mapSpanKind(startEntry?.row.span_kind, 1),
    startTimeUnixNano: rootStart.toString(),
    endTimeUnixNano: rootEnd.toString(),
    attributes: rootAttrs.build(),
    ...(rootEvents.length > 0 ? { events: rootEvents } : {}),
    ...(links.length > 0 ? { links } : {}),
    ...(rootError !== null
      ? { status: { code: 2 as const, message: rootError } }
      : {}),
  };

  return {
    spans: [rootSpan, ...childSpans],
    eventCount: rootEvents.length,
  };
}

function synthesizeRootSpanId(
  traceId: string,
  usedSpanIds: ReadonlySet<string>,
): string {
  for (let nonce = 0; nonce < 16; nonce += 1) {
    const candidate = createHash("sha256")
      .update(`dyfj:synthetic-root:${traceId}:${nonce}`)
      .digest("hex")
      .slice(0, 16);
    if (!ALL_ZERO_RE.test(candidate) && !usedSpanIds.has(candidate)) {
      return candidate;
    }
  }
  return "ffffffffffffffff";
}

function buildTraceWorkList(byTrace: Map<string, ParsedRow[]>): TraceWork[] {
  const traces: TraceWork[] = [];
  for (const [traceId, traceRows] of byTrace.entries()) {
    traceRows.sort((a, b) =>
      a.tsNano < b.tsNano
        ? -1
        : a.tsNano > b.tsNano
        ? 1
        : a.row.event_id.localeCompare(b.row.event_id)
    );
    const startEntry = traceRows.find((e) => e.row.event_type === "session_start");
    const usedSpanIds = new Set(traceRows.map((e) => e.spanId));
    const candidateParent = traceRows[0].parentSpanId;
    const rootSpanId = startEntry?.spanId ??
      (candidateParent !== null && !usedSpanIds.has(candidateParent)
        ? candidateParent
        : synthesizeRootSpanId(traceId, usedSpanIds));
    traces.push({
      traceId,
      sessionId: startEntry?.row.session_id ?? traceRows[0].row.session_id,
      rows: traceRows,
      firstTs: traceRows[0].tsNano,
      rootSpanId,
    });
  }
  traces.sort((a, b) =>
    a.firstTs < b.firstTs
      ? -1
      : a.firstTs > b.firstTs
      ? 1
      : a.traceId.localeCompare(b.traceId)
  );
  return traces;
}

/**
 * Project ordered Dolt `events` rows into a single OTLP/HTTP JSON
 * `ExportTraceServiceRequest`.
 */
export function mapEventsToOtlp(
  rows: readonly DoltEventRow[],
  options: OtlpMapOptions = {},
): OtlpMapResult {
  const includeContent = options.includeContent === true;
  const maxContentBytes = options.maxContentBytes ?? DEFAULT_MAX_CONTENT_BYTES;

  let skippedInvalidId = 0;
  let skippedInvalidTimestamp = 0;
  const byTrace = new Map<string, ParsedRow[]>();
  const dispatchByChildSession = new Map<
    string,
    { traceId: string; spanId: string }
  >();

  for (const row of rows) {
    const traceId = normalizeHexId(row.trace_id, TRACE_ID_RE);
    const spanId = normalizeHexId(row.span_id, SPAN_ID_RE);
    if (traceId === null || spanId === null) {
      skippedInvalidId += 1;
      continue;
    }
    const tsNano = parseTimestampToUnixNano(row.created_at);
    if (tsNano === null) {
      skippedInvalidTimestamp += 1;
      continue;
    }
    const rawParent = normalizeHexId(row.parent_span_id, SPAN_ID_RE);
    const parentSpanId = rawParent !== null && rawParent !== spanId
      ? rawParent
      : null;
    const parsed: ParsedRow = { row, traceId, spanId, parentSpanId, tsNano };
    const list = byTrace.get(traceId) ?? [];
    list.push(parsed);
    byTrace.set(traceId, list);

    if (row.event_type === "dispatch_started") {
      const childSessionId = asNonEmptyString(row.resource);
      if (childSessionId !== null && !dispatchByChildSession.has(childSessionId)) {
        dispatchByChildSession.set(childSessionId, { traceId, spanId });
      }
    }
  }

  const traces = buildTraceWorkList(byTrace);

  const prevTurnBySession = new Map<
    string,
    { traceId: string; spanId: string }
  >();
  const allSpans: OtlpSpan[] = [];
  let totalEvents = 0;

  for (const trace of traces) {
    const links: OtlpSpanLink[] = [];
    const prev = prevTurnBySession.get(trace.sessionId);
    if (prev !== undefined) {
      links.push({
        traceId: prev.traceId,
        spanId: prev.spanId,
        attributes: [{
          key: "dyfj.link.type",
          value: { stringValue: "previous_turn" },
        }],
      });
    } else {
      const dispatch = dispatchByChildSession.get(trace.sessionId);
      if (dispatch !== undefined && dispatch.traceId !== trace.traceId) {
        links.push({
          traceId: dispatch.traceId,
          spanId: dispatch.spanId,
          attributes: [{
            key: "dyfj.link.type",
            value: { stringValue: "dispatch" },
          }],
        });
      }
    }
    prevTurnBySession.set(trace.sessionId, {
      traceId: trace.traceId,
      spanId: trace.rootSpanId,
    });

    const built = buildTraceSpans(trace, links, includeContent, maxContentBytes);
    allSpans.push(...built.spans);
    totalEvents += built.eventCount;
  }

  return {
    request: {
      resourceSpans: [{
        resource: { attributes: buildResourceAttributes(options) },
        scopeSpans: [{
          scope: { name: SCOPE_NAME, version: SCOPE_VERSION },
          spans: allSpans,
        }],
      }],
    },
    stats: {
      inputRows: rows.length,
      traceCount: traces.length,
      spanCount: allSpans.length,
      eventCount: totalEvents,
      skippedInvalidId,
      skippedInvalidTimestamp,
    },
  };
}

/**
 * Split one `ExportTraceServiceRequest` into bounded per-POST requests
 * carrying at most `maxSpansPerBatch` spans each.
 */
export function chunkOtlpSpans(
  request: OtlpExportTraceServiceRequest,
  maxSpansPerBatch: number,
): OtlpExportTraceServiceRequest[] {
  if (!Number.isInteger(maxSpansPerBatch) || maxSpansPerBatch <= 0) {
    throw new Error("maxSpansPerBatch must be a positive integer");
  }
  const rs = request.resourceSpans[0];
  const ss = rs?.scopeSpans[0];
  if (rs === undefined || ss === undefined || ss.spans.length === 0) {
    return [];
  }
  const batches: OtlpExportTraceServiceRequest[] = [];
  for (let i = 0; i < ss.spans.length; i += maxSpansPerBatch) {
    batches.push({
      resourceSpans: [{
        resource: rs.resource,
        scopeSpans: [{
          scope: ss.scope,
          spans: ss.spans.slice(i, i + maxSpansPerBatch),
        }],
      }],
    });
  }
  return batches;
}
