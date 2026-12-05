#!/usr/bin/env node
/**
 * Batch OTLP/HTTP trace exporter for DYFJ Dolt `events`.
 *
 * Reads persisted events from Dolt through a read-only `DoltSelect` handle,
 * projects them with the pure `otlp-mapper.ts` module into OpenTelemetry GenAI
 * and OpenInference semantic conventions (`gen_ai.*`, `openinference.*`,
 * `dyfj.*`), and either POSTs OTLP/HTTP
 * batches (protobuf by default, JSON optional; at most `--batch-size` spans
 * per request) to a collector or viewer (default local Arize Phoenix at
 * `http://127.0.0.1:6006/v1/traces`), writes OTLP JSON to `--out <file>` with
 * owner-only permissions (`0600`, refusing a symlink at the output path), or
 * prints a `--dry-run` summary.
 *
 * Privacy and transport boundaries:
 * - Default is metadata-only: `content`, `thinking`, `tool_arguments`,
 *   `tool_result`, and `runner_workspace` are omitted from the SQL SELECT and
 *   mapper.
 * - `--include-content` caps each fetched text column in SQL (`LEFT(...,
 *   16385)`) and trims each emitted attribute to 16 KiB UTF-8 in the mapper.
 *   It is refused for non-loopback HTTP endpoints (permitted only for literal
 *   `127.0.0.0/8`, `::1`, `localhost`, or `--out` local files).
 * - Non-loopback HTTP endpoints require `https://`, reject embedded URL
 *   credentials, and all HTTP POSTs refuse redirects (`redirect: "manual"`).
 */

import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  composeRuntimePolicy,
  type Env,
  processEnv,
  readLauncherEnv,
  readTextFile,
  resolveDoltConnection,
} from "../src/config/mod.ts";
import {
  createDoltPool,
  type DoltSelect,
  selectOnly,
} from "../src/store/mod.ts";
import {
  chunkOtlpSpans,
  type DoltEventRow,
  mapEventsToOtlp,
  type OtlpMapStats,
} from "./otlp-mapper.ts";
import {
  assertOtlpEndpoint,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  type OtlpWireFormat,
  postOtlpTraces,
} from "./otlp-transport.ts";

export const DEFAULT_OTLP_ENDPOINT = "http://127.0.0.1:6006/v1/traces";
export const DEFAULT_BATCH_SIZE = 200;
export const MAX_BATCH_SIZE = 5_000;
export const DEFAULT_LIMIT = 20_000;
export const MAX_LIMIT = 200_000;
const SQL_CONTENT_CHAR_CAP = 16_385;
const MAX_CHILD_DISCOVERY_DEPTH = 4;
const MAX_DISCOVERED_SESSIONS = 256;

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_TZ_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

export interface ExportOtlpCliOptions {
  help: boolean;
  sessions: string[];
  since?: Date;
  until?: Date;
  includeChildren: boolean;
  endpoint: string;
  endpointExplicit: boolean;
  format: OtlpWireFormat;
  outPath?: string;
  dryRun: boolean;
  includeContent: boolean;
  serviceName: string;
  environment: string;
  node?: string;
  batchSize: number;
  timeoutMs: number;
  limit: number;
}

export interface ExportQuery {
  sessions: readonly string[];
  since?: Date;
  until?: Date;
  includeChildren: boolean;
  includeContent: boolean;
  limit: number;
}

export interface ExportQueryResult {
  rows: DoltEventRow[];
  rowsTruncated: boolean;
  childDiscoveryTruncated: boolean;
}

export interface ExportOtlpResult {
  stats: OtlpMapStats;
  batchesSent: number;
  sessionCount: number;
  rowsTruncated: boolean;
  childDiscoveryTruncated: boolean;
  outputPath?: string;
}

const USAGE = `Usage: node prototype/scripts/export-otlp.ts [selectors] [options]

Selectors (at least one required):
  --session <id>           Export a specific session ID (repeatable)
  --since <iso|duration>   ISO-8601 UTC/offset timestamp (e.g. 2026-12-05T00:00:00Z, 2026-12-05)
                           or relative window (e.g. 30m, 24h, 7d)
  --until <iso>            Upper bound ISO-8601 UTC/offset timestamp (optional)
  --include-children       Follow dispatched child sessions when --session is used (default with --session)
  --no-include-children    Do not follow child sessions

Destination (defaults to local Phoenix OTLP/HTTP endpoint):
  --endpoint <url>         OTLP/HTTP URL (default: ${DEFAULT_OTLP_ENDPOINT})
  --format <protobuf|json> HTTP wire encoding (default: protobuf / application/x-protobuf)
  --out <path>             Write combined OTLP JSON to a local file (mode 0600, refuses a symlink
                           at the output path; skips HTTP unless --endpoint is also passed)
  --dry-run                Query and map only; print summary without writing or sending

Resource & privacy options:
  --service-name <name>    OTel resource service.name (default: dyfj-workbench)
  --env <name>             OTel deployment.environment.name (default: local)
  --node <name>            Optional dyfj.node resource label (e.g. workstation, cluster-node-1)
  --include-content        Include bounded prompt/reply, thinking & tool I/O (loopback or --out only)
  --batch-size <N>         Max spans per HTTP POST (default: ${DEFAULT_BATCH_SIZE}, max: ${MAX_BATCH_SIZE})
  --timeout-ms <N>         Per-request HTTP timeout in ms (default: ${DEFAULT_TIMEOUT_MS}, max: ${MAX_TIMEOUT_MS})
  --limit <N>              Max Dolt event rows to read (default: ${DEFAULT_LIMIT}, max: ${MAX_LIMIT})
  --help                   Show this help text
`;

/** Strictly parse ISO-8601 date (`YYYY-MM-DD`, interpreted as UTC) or timestamp with explicit offset. */
export function parseIsoTimestamp(raw: string, flag: string): Date {
  const trimmed = raw.trim();
  const dateOnly = trimmed.match(ISO_DATE_ONLY_RE);
  if (dateOnly !== null) {
    const [year, month, day] = [
      Number(dateOnly[1]),
      Number(dateOnly[2]),
      Number(dateOnly[3]),
    ];
    const parsed = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      throw new Error(`${flag} is not a valid calendar date: ${raw}`);
    }
    return parsed;
  }

  const dt = trimmed.match(ISO_DATETIME_TZ_RE);
  if (dt === null) {
    throw new Error(
      `${flag} must be an ISO-8601 timestamp with explicit timezone (Z or +/-HH:MM) or YYYY-MM-DD: ${raw}`,
    );
  }
  const [year, month, day, hour, minute, second] = [
    Number(dt[1]),
    Number(dt[2]),
    Number(dt[3]),
    Number(dt[4]),
    Number(dt[5]),
    Number(dt[6]),
  ];
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new Error(`${flag} is not a valid ISO-8601 timestamp: ${raw}`);
  }
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) {
    throw new Error(`${flag} is not a valid ISO-8601 timestamp: ${raw}`);
  }
  return new Date(ms);
}

/** Parse a relative duration (`30m`, `24h`, `7d`) or strict ISO-8601 timestamp. */
export function parseSinceValue(raw: string, now: Date = new Date()): Date {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("--since requires a non-empty timestamp or duration");
  }
  const rel = trimmed.match(/^(\d+)([mhd])$/);
  if (rel !== null) {
    const amount = Number(rel[1]);
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new Error(`--since duration must be positive: ${raw}`);
    }
    const unitMs = rel[2] === "m"
      ? 60_000
      : rel[2] === "h"
      ? 3_600_000
      : 86_400_000;
    return new Date(now.getTime() - amount * unitMs);
  }
  return parseIsoTimestamp(trimmed, "--since");
}

function parsePositiveInt(flag: string, raw: string, max: number): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n > max) {
    throw new Error(`${flag} must be an integer between 1 and ${max}: ${raw}`);
  }
  return n;
}

function nextValue(argv: readonly string[], index: number, flag: string): string {
  const val = argv[index + 1];
  if (val === undefined || val.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return val;
}

/** Parse and validate CLI arguments for `export-otlp.ts`. */
export function parseExportOtlpArgs(
  argv: readonly string[],
  now: Date = new Date(),
): ExportOtlpCliOptions {
  const sessions: string[] = [];
  let since: Date | undefined;
  let until: Date | undefined;
  let includeChildrenFlag: boolean | undefined;
  let endpoint = DEFAULT_OTLP_ENDPOINT;
  let endpointExplicit = false;
  let format: OtlpWireFormat = "protobuf";
  let outPath: string | undefined;
  let dryRun = false;
  let includeContent = false;
  let serviceName = "dyfj-workbench";
  let environment = "local";
  let node: string | undefined;
  let batchSize = DEFAULT_BATCH_SIZE;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let limit = DEFAULT_LIMIT;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "--help":
      case "-h":
        help = true;
        break;
      case "--session":
        sessions.push(nextValue(argv, i, arg));
        i += 1;
        break;
      case "--since":
        since = parseSinceValue(nextValue(argv, i, arg), now);
        i += 1;
        break;
      case "--until":
        until = parseIsoTimestamp(nextValue(argv, i, arg), "--until");
        i += 1;
        break;
      case "--include-children":
        includeChildrenFlag = true;
        break;
      case "--no-include-children":
        includeChildrenFlag = false;
        break;
      case "--endpoint":
        endpoint = nextValue(argv, i, arg);
        endpointExplicit = true;
        i += 1;
        break;
      case "--format": {
        const raw = nextValue(argv, i, arg);
        if (raw !== "protobuf" && raw !== "json") {
          throw new Error(`--format must be protobuf or json: ${raw}`);
        }
        format = raw;
        i += 1;
        break;
      }
      case "--out":
        outPath = nextValue(argv, i, arg);
        i += 1;
        break;
      case "--dry-run":
        dryRun = true;
        break;
      case "--include-content":
        includeContent = true;
        break;
      case "--service-name":
        serviceName = nextValue(argv, i, arg);
        i += 1;
        break;
      case "--env":
        environment = nextValue(argv, i, arg);
        i += 1;
        break;
      case "--node":
        node = nextValue(argv, i, arg);
        i += 1;
        break;
      case "--batch-size":
        batchSize = parsePositiveInt(arg, nextValue(argv, i, arg), MAX_BATCH_SIZE);
        i += 1;
        break;
      case "--timeout-ms":
        timeoutMs = parsePositiveInt(arg, nextValue(argv, i, arg), MAX_TIMEOUT_MS);
        i += 1;
        break;
      case "--limit":
        limit = parsePositiveInt(arg, nextValue(argv, i, arg), MAX_LIMIT);
        i += 1;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!help && sessions.length === 0 && since === undefined) {
    throw new Error("Specify at least one selector: --session <id> or --since <iso|duration>");
  }
  if (since !== undefined && until !== undefined && until.getTime() < since.getTime()) {
    throw new Error("--until must not be earlier than --since");
  }

  const includeChildren = includeChildrenFlag ?? sessions.length > 0;
  return {
    help,
    sessions,
    since,
    until,
    includeChildren,
    endpoint,
    endpointExplicit,
    format,
    outPath,
    dryRun,
    includeContent,
    serviceName,
    environment,
    node,
    batchSize,
    timeoutMs,
    limit,
  };
}

const METADATA_EVENT_COLUMNS = [
  "event_id",
  "session_id",
  "event_type",
  "UNIX_TIMESTAMP(created_at) AS created_at",
  "trace_id",
  "span_id",
  "parent_span_id",
  "trace_flags",
  "trace_state",
  "span_kind",
  "parent_is_remote",
  "principal_id",
  "principal_type",
  "action",
  "resource",
  "authz_basis",
  "model_id",
  "provider",
  "api",
  "runner_kind",
  "runner_profile",
  "runner_protocol",
  "runner_protocol_version",
  "runner_stop_reason",
  "runner_external_session_id",
  "runner_agent_name",
  "runner_agent_version",
  "runner_transport",
  "runner_access_route",
  "runner_cost_basis",
  "runner_evidence_scope",
  "runner_auth_type",
  "permission_verdict",
  "parent_session_id",
  "lineage_depth",
  "lineage_label",
  "reasoning_effort",
  "turn_route",
  "model_family",
  "tokens_input",
  "tokens_output",
  "tokens_cache_read",
  "tokens_cache_write",
  "cost_total",
  "cost_basis",
  "stop_reason",
  "provider_call_order",
  "provider_call_purpose",
  "provider_error_class",
  "upstream_provider",
  "provider_generation_id",
  "unparsed_tool_call_count",
  "tool_name",
  "tool_call_id",
  "tool_is_error",
  "duration_ms",
] as const;

const CONTENT_EVENT_COLUMNS = [
  `LEFT(content, ${SQL_CONTENT_CHAR_CAP}) AS content`,
  `LEFT(thinking, ${SQL_CONTENT_CHAR_CAP}) AS thinking`,
  `LEFT(CAST(tool_arguments AS CHAR), ${SQL_CONTENT_CHAR_CAP}) AS tool_arguments`,
  `LEFT(tool_result, ${SQL_CONTENT_CHAR_CAP}) AS tool_result`,
] as const;

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

async function discoverDescendantSessions(
  reader: DoltSelect,
  seeds: readonly string[],
): Promise<{ sessions: string[]; truncated: boolean }> {
  const discovered = new Set<string>(seeds);
  let frontier = [...discovered];
  let truncated = false;
  const discoveryLimit = MAX_DISCOVERED_SESSIONS + 1;

  for (let depth = 0; depth < MAX_CHILD_DISCOVERY_DEPTH; depth += 1) {
    if (frontier.length === 0) break;
    if (discovered.size >= MAX_DISCOVERED_SESSIONS) {
      truncated = true;
      break;
    }
    const ph = placeholders(frontier.length);
    const [byParent, byDispatch] = await Promise.all([
      reader.select(
        `SELECT DISTINCT session_id FROM events WHERE parent_session_id IN (${ph}) LIMIT ${discoveryLimit}`,
        frontier,
      ),
      reader.select(
        `SELECT DISTINCT resource AS session_id FROM events ` +
          `WHERE event_type = 'dispatch_started' AND session_id IN (${ph}) LIMIT ${discoveryLimit}`,
        frontier,
      ),
    ]);
    if (byParent.length > MAX_DISCOVERED_SESSIONS || byDispatch.length > MAX_DISCOVERED_SESSIONS) {
      truncated = true;
    }
    const next: string[] = [];
    for (const row of [...byParent, ...byDispatch]) {
      const id = typeof row.session_id === "string" ? row.session_id.trim() : "";
      if (id.length === 0 || discovered.has(id)) continue;
      if (discovered.size >= MAX_DISCOVERED_SESSIONS) {
        truncated = true;
        break;
      }
      discovered.add(id);
      next.push(id);
    }
    frontier = next;
  }
  if (frontier.length > 0 && discovered.size < MAX_DISCOVERED_SESSIONS) {
    // Reached MAX_CHILD_DISCOVERY_DEPTH with newly discovered children still unexpanded.
    truncated = true;
  }
  return { sessions: [...discovered], truncated };
}

function toDoltEventRow(raw: Record<string, unknown>): DoltEventRow {
  const str = (key: string): string | null =>
    raw[key] === null || raw[key] === undefined ? null : String(raw[key]);
  const numOrStr = (key: string): number | string | null => {
    const val = raw[key];
    if (val === null || val === undefined) return null;
    return typeof val === "number" ? val : String(val);
  };
  return {
    event_id: str("event_id") ?? "",
    session_id: str("session_id") ?? "",
    event_type: str("event_type") ?? "",
    created_at: (raw.created_at as string | number | Date) ?? "",
    trace_id: str("trace_id") ?? "",
    span_id: str("span_id") ?? "",
    parent_span_id: str("parent_span_id"),
    trace_flags: numOrStr("trace_flags"),
    trace_state: str("trace_state"),
    span_kind: str("span_kind"),
    parent_is_remote: numOrStr("parent_is_remote"),
    principal_id: str("principal_id"),
    principal_type: str("principal_type"),
    action: str("action"),
    resource: str("resource"),
    authz_basis: str("authz_basis"),
    model_id: str("model_id"),
    provider: str("provider"),
    api: str("api"),
    runner_kind: str("runner_kind"),
    runner_profile: str("runner_profile"),
    runner_protocol: str("runner_protocol"),
    runner_protocol_version: str("runner_protocol_version"),
    runner_stop_reason: str("runner_stop_reason"),
    runner_external_session_id: str("runner_external_session_id"),
    runner_agent_name: str("runner_agent_name"),
    runner_agent_version: str("runner_agent_version"),
    runner_transport: str("runner_transport"),
    runner_access_route: str("runner_access_route"),
    runner_cost_basis: str("runner_cost_basis"),
    runner_workspace: null,
    runner_evidence_scope: str("runner_evidence_scope"),
    runner_auth_type: str("runner_auth_type"),
    permission_verdict: str("permission_verdict"),
    parent_session_id: str("parent_session_id"),
    lineage_depth: numOrStr("lineage_depth"),
    lineage_label: str("lineage_label"),
    reasoning_effort: str("reasoning_effort"),
    turn_route: str("turn_route"),
    model_family: str("model_family"),
    tokens_input: numOrStr("tokens_input"),
    tokens_output: numOrStr("tokens_output"),
    tokens_cache_read: numOrStr("tokens_cache_read"),
    tokens_cache_write: numOrStr("tokens_cache_write"),
    cost_total: numOrStr("cost_total"),
    cost_basis: str("cost_basis"),
    content: str("content"),
    stop_reason: str("stop_reason"),
    provider_call_order: numOrStr("provider_call_order"),
    provider_call_purpose: str("provider_call_purpose"),
    provider_error_class: str("provider_error_class"),
    upstream_provider: str("upstream_provider"),
    provider_generation_id: str("provider_generation_id"),
    unparsed_tool_call_count: numOrStr("unparsed_tool_call_count"),
    tool_name: str("tool_name"),
    tool_call_id: str("tool_call_id"),
    tool_arguments: str("tool_arguments"),
    tool_result: str("tool_result"),
    tool_is_error: numOrStr("tool_is_error"),
    thinking: str("thinking"),
    duration_ms: numOrStr("duration_ms"),
  };
}

/**
 * Read events from Dolt through read-only parameterized SELECTs (one event
 * SELECT, preceded by up to 8 bounded discovery SELECTs when `includeChildren`
 * is enabled). Reports truncation explicitly when `limit` or discovery caps hit.
 */
export async function queryEventsForExport(
  reader: DoltSelect,
  query: ExportQuery,
): Promise<ExportQueryResult> {
  const columns = query.includeContent
    ? [...METADATA_EVENT_COLUMNS, ...CONTENT_EVENT_COLUMNS]
    : [...METADATA_EVENT_COLUMNS];

  const where: string[] = [];
  const params: unknown[] = [];
  let childDiscoveryTruncated = false;

  if (query.sessions.length > 0) {
    let targetSessions: string[];
    if (query.includeChildren) {
      const discovered = await discoverDescendantSessions(reader, query.sessions);
      targetSessions = discovered.sessions;
      childDiscoveryTruncated = discovered.truncated;
    } else {
      targetSessions = [...new Set(query.sessions)];
    }
    where.push(`session_id IN (${placeholders(targetSessions.length)})`);
    params.push(...targetSessions);
  }
  if (query.since !== undefined) {
    where.push("created_at >= FROM_UNIXTIME(?)");
    params.push(query.since.getTime() / 1000);
  }
  if (query.until !== undefined) {
    where.push("created_at <= FROM_UNIXTIME(?)");
    params.push(query.until.getTime() / 1000);
  }

  const whereSql = where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "";
  const limit = Math.min(Math.max(1, Math.trunc(query.limit)), MAX_LIMIT);
  const sql =
    `SELECT ${columns.join(", ")} FROM events${whereSql} ` +
    `ORDER BY created_at ASC, event_id ASC LIMIT ${limit + 1}`;

  const rawRows = await reader.select(sql, params);
  const rowsTruncated = rawRows.length > limit;
  const rows = (rowsTruncated ? rawRows.slice(0, limit) : rawRows).map(
    toDoltEventRow,
  );
  return { rows, rowsTruncated, childDiscoveryTruncated };
}

/** Write the exported JSON with owner-only mode `0600` without following symlinks. */
export async function writePrivateExportFile(
  outPath: string,
  payload: string,
): Promise<void> {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC |
    (constants.O_NOFOLLOW ?? 0);
  const handle = await open(outPath, flags, 0o600);
  try {
    await handle.chmod(0o600);
    await handle.writeFile(payload, "utf8");
  } finally {
    await handle.close();
  }
}

/** Run the full Dolt -> OTLP export pipeline against an injected read-only reader. */
export async function runExportOtlp(
  options: ExportOtlpCliOptions,
  deps: { reader: DoltSelect },
): Promise<ExportOtlpResult> {
  const shouldPost = !options.dryRun &&
    (options.outPath === undefined || options.endpointExplicit);
  if (shouldPost) {
    assertOtlpEndpoint(options.endpoint, {
      includeContent: options.includeContent,
    });
  }

  const queried = await queryEventsForExport(deps.reader, {
    sessions: options.sessions,
    since: options.since,
    until: options.until,
    includeChildren: options.includeChildren,
    includeContent: options.includeContent,
    limit: options.limit,
  });

  const mapped = mapEventsToOtlp(queried.rows, {
    serviceName: options.serviceName,
    environment: options.environment,
    node: options.node,
    includeContent: options.includeContent,
  });

  const sessionIds = new Set(queried.rows.map((r) => r.session_id).filter(Boolean));
  let batchesSent = 0;

  if (!options.dryRun && options.outPath !== undefined) {
    await writePrivateExportFile(
      options.outPath,
      JSON.stringify(mapped.request, null, 2) + "\n",
    );
  }
  if (shouldPost && mapped.stats.spanCount > 0) {
    const batches = chunkOtlpSpans(mapped.request, options.batchSize);
    const posted = await postOtlpTraces(options.endpoint, batches, {
      format: options.format,
      includeContent: options.includeContent,
      timeoutMs: options.timeoutMs,
    });
    batchesSent = posted.batchesSent;
  }

  return {
    stats: mapped.stats,
    batchesSent,
    sessionCount: sessionIds.size,
    rowsTruncated: queried.rowsTruncated,
    childDiscoveryTruncated: queried.childDiscoveryTruncated,
    ...(options.outPath !== undefined && !options.dryRun
      ? { outputPath: options.outPath }
      : {}),
  };
}

async function resolveExportDoltEnv(): Promise<Env> {
  const prototypeDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  return await readLauncherEnv(prototypeDir, readTextFile, processEnv);
}

async function main(): Promise<void> {
  const options = parseExportOtlpArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }

  const env = await resolveExportDoltEnv();
  const doltConfig = resolveDoltConnection(env);
  const policy = composeRuntimePolicy({ dolt: doltConfig });
  const pool = createDoltPool(doltConfig, policy);

  try {
    const result = await runExportOtlp(options, { reader: selectOnly(pool) });
    const mode = options.dryRun
      ? "dry-run"
      : result.outputPath !== undefined && result.batchesSent > 0
      ? `wrote ${result.outputPath} and sent ${result.batchesSent} batch(es) to ${options.endpoint}`
      : result.outputPath !== undefined
      ? `wrote ${result.outputPath}`
      : result.batchesSent > 0
      ? `sent ${result.batchesSent} batch(es) to ${options.endpoint}`
      : "nothing to send";
    const warnings: string[] = [];
    if (result.rowsTruncated) {
      warnings.push(
        `truncated at --limit ${options.limit} (narrow --since/--until or raise --limit to include newer events)`,
      );
    }
    if (result.childDiscoveryTruncated) {
      warnings.push("child session discovery hit its depth or session cap");
    }
    console.log(
      `otlp-export (${mode}): ${result.stats.traceCount} trace(s), ` +
        `${result.stats.spanCount} span(s), ${result.stats.eventCount} span event(s) ` +
        `from ${result.stats.inputRows} row(s) across ${result.sessionCount} session(s)` +
        (result.stats.skippedInvalidId > 0
          ? ` (skipped ${result.stats.skippedInvalidId} non-canonical id row(s))`
          : "") +
        (result.stats.skippedInvalidTimestamp > 0
          ? ` (skipped ${result.stats.skippedInvalidTimestamp} invalid timestamp row(s))`
          : ""),
    );
    for (const warning of warnings) {
      console.error(`otlp-export warning: ${warning}`);
    }
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`export-otlp error: ${message}`);
    process.exitCode = 1;
  });
}
