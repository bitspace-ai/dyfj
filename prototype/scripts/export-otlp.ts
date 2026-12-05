#!/usr/bin/env node
/**
 * Batch OTLP/HTTP JSON trace exporter for DYFJ Dolt `events`.
 *
 * Reads persisted events from Dolt strictly through a read-only `DoltSelect`
 * handle, projects them with the pure `otlp-mapper.ts` module into standard
 * OpenTelemetry GenAI semantic conventions (`gen_ai.*` + `dyfj.*`), and either
 * POSTs bounded OTLP/HTTP JSON batches to a collector/viewer (default local
 * Arize Phoenix at `http://127.0.0.1:6006/v1/traces`), writes `--out <file>`,
 * or prints a `--dry-run` summary.
 *
 * Privacy posture (fail closed):
 * - Default is metadata-only: content, thinking, tool arguments/results, and
 *   workspace paths are omitted at the SQL query and mapper layers.
 * - `--include-content` includes bounded content and tool I/O and is permitted
 *   only for canonical loopback HTTP endpoints or `--out` local files.
 * - Non-loopback HTTP endpoints require `https://` and reject credentials.
 */

import { writeFile } from "node:fs/promises";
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
import { assertOtlpEndpoint, postOtlpTraces } from "./otlp-transport.ts";

export const DEFAULT_OTLP_ENDPOINT = "http://127.0.0.1:6006/v1/traces";
export const DEFAULT_BATCH_SIZE = 200;
export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_LIMIT = 20_000;
export const MAX_LIMIT = 200_000;
const MAX_CHILD_DISCOVERY_DEPTH = 4;
const MAX_DISCOVERED_SESSIONS = 256;

export interface ExportOtlpCliOptions {
  help: boolean;
  sessions: string[];
  since?: Date;
  until?: Date;
  includeChildren: boolean;
  endpoint: string;
  endpointExplicit: boolean;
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

export interface ExportOtlpResult {
  stats: OtlpMapStats;
  batchesSent: number;
  sessionCount: number;
  outputPath?: string;
}

const USAGE = `Usage: node prototype/scripts/export-otlp.ts [selectors] [options]

Selectors (at least one required):
  --session <id>           Export a specific session ID (repeatable)
  --since <iso|duration>   Export events at/after ISO timestamp or relative window (e.g. 30m, 24h, 7d)
  --until <iso>            Upper bound ISO timestamp (optional)
  --include-children       Follow dispatched child sessions when --session is used (default with --session)
  --no-include-children    Do not follow child sessions

Destination (defaults to local Phoenix OTLP/HTTP endpoint):
  --endpoint <url>         OTLP/HTTP JSON URL (default: ${DEFAULT_OTLP_ENDPOINT})
  --out <path>             Write combined OTLP JSON to a local file (skips HTTP unless --endpoint given)
  --dry-run                Query and map only; print summary without writing or sending

Resource & privacy options:
  --service-name <name>    OTel resource service.name (default: dyfj-workbench)
  --env <name>             OTel deployment.environment.name (default: local)
  --node <name>            Optional dyfj.node resource label (e.g. workstation, cluster-node-1)
  --include-content        Include bounded reply content & tool args/results (loopback or --out only)
  --batch-size <N>         Max spans per HTTP POST (default: ${DEFAULT_BATCH_SIZE})
  --timeout-ms <N>         Per-request HTTP timeout in ms (default: ${DEFAULT_TIMEOUT_MS})
  --limit <N>              Max Dolt event rows to read (default: ${DEFAULT_LIMIT}, max: ${MAX_LIMIT})
  --help                   Show this help text
`;

/** Parse a relative duration (`30m`, `24h`, `7d`) or ISO-8601 timestamp. */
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
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) {
    throw new Error(
      `--since must be an ISO-8601 timestamp or relative duration (e.g. 30m, 24h, 7d): ${raw}`,
    );
  }
  return new Date(parsed);
}

function parsePositiveInt(flag: string, raw: string, max?: number): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || (max !== undefined && n > max)) {
    const bound = max !== undefined ? ` between 1 and ${max}` : "";
    throw new Error(`${flag} must be a positive integer${bound}: ${raw}`);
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
      case "--until": {
        const raw = nextValue(argv, i, arg);
        const ms = Date.parse(raw);
        if (Number.isNaN(ms)) {
          throw new Error(`--until must be a valid ISO-8601 timestamp: ${raw}`);
        }
        until = new Date(ms);
        i += 1;
        break;
      }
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
        batchSize = parsePositiveInt(arg, nextValue(argv, i, arg));
        i += 1;
        break;
      case "--timeout-ms":
        timeoutMs = parsePositiveInt(arg, nextValue(argv, i, arg));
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
  "content",
  "CAST(tool_arguments AS CHAR) AS tool_arguments",
  "tool_result",
] as const;

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

async function discoverDescendantSessions(
  reader: DoltSelect,
  seeds: readonly string[],
): Promise<string[]> {
  const discovered = new Set<string>(seeds);
  let frontier = [...discovered];

  for (let depth = 0; depth < MAX_CHILD_DISCOVERY_DEPTH; depth += 1) {
    if (frontier.length === 0 || discovered.size >= MAX_DISCOVERED_SESSIONS) {
      break;
    }
    const ph = placeholders(frontier.length);
    const [byParent, byDispatch] = await Promise.all([
      reader.select(
        `SELECT DISTINCT session_id FROM events WHERE parent_session_id IN (${ph})`,
        frontier,
      ),
      reader.select(
        `SELECT DISTINCT resource AS session_id FROM events ` +
          `WHERE event_type = 'dispatch_started' AND session_id IN (${ph})`,
        frontier,
      ),
    ]);
    const next: string[] = [];
    for (const row of [...byParent, ...byDispatch]) {
      const id = typeof row.session_id === "string" ? row.session_id.trim() : "";
      if (id.length === 0 || discovered.has(id)) continue;
      if (discovered.size >= MAX_DISCOVERED_SESSIONS) break;
      discovered.add(id);
      next.push(id);
    }
    frontier = next;
  }
  return [...discovered];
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
    thinking: null,
    duration_ms: numOrStr("duration_ms"),
  };
}

/** Read events from Dolt using a single parameterized read-only SELECT. */
export async function queryEventsForExport(
  reader: DoltSelect,
  query: ExportQuery,
): Promise<DoltEventRow[]> {
  const columns = query.includeContent
    ? [...METADATA_EVENT_COLUMNS, ...CONTENT_EVENT_COLUMNS]
    : [...METADATA_EVENT_COLUMNS];

  const where: string[] = [];
  const params: unknown[] = [];

  if (query.sessions.length > 0) {
    const targetSessions = query.includeChildren
      ? await discoverDescendantSessions(reader, query.sessions)
      : [...new Set(query.sessions)];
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
    `ORDER BY created_at ASC, event_id ASC LIMIT ${limit}`;

  const rows = await reader.select(sql, params);
  return rows.map(toDoltEventRow);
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

  const rows = await queryEventsForExport(deps.reader, {
    sessions: options.sessions,
    since: options.since,
    until: options.until,
    includeChildren: options.includeChildren,
    includeContent: options.includeContent,
    limit: options.limit,
  });

  const mapped = mapEventsToOtlp(rows, {
    serviceName: options.serviceName,
    environment: options.environment,
    node: options.node,
    includeContent: options.includeContent,
  });

  const sessionIds = new Set(rows.map((r) => r.session_id).filter(Boolean));
  let batchesSent = 0;

  if (!options.dryRun && options.outPath !== undefined) {
    await writeFile(
      options.outPath,
      JSON.stringify(mapped.request, null, 2) + "\n",
      "utf8",
    );
  }
  if (shouldPost && mapped.stats.spanCount > 0) {
    const batches = chunkOtlpSpans(mapped.request, options.batchSize);
    const posted = await postOtlpTraces(options.endpoint, batches, {
      includeContent: options.includeContent,
      timeoutMs: options.timeoutMs,
    });
    batchesSent = posted.batchesSent;
  }

  return {
    stats: mapped.stats,
    batchesSent,
    sessionCount: sessionIds.size,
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
