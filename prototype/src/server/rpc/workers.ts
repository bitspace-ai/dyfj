// The `workers` namespace: a read-only runtime-socket method (not registered
// as an agent tool) listing dispatched child workers belonging to one
// coordinator session (`BIT-1042`).
//
// Each entry reports live state (`running`, `awaiting_approval`, or settled
// `idle` / `failed` / `cancelled`), model/route metadata, pending-approval
// count, and up to 3 recent bounded activity lines projected from persisted
// events. Parked-approval events, tool results, and body/command arguments are
// omitted; only tool names, allowlisted locator keys (such as `path`), response
// outcomes, and error classes appear here. Operators review and answer parked
// prompts through `approvals/pending` and `approvals/answer`.

import type { WorkbenchSessionEvent } from "../../contract/mod.ts";
import {
  sanitizeBoundaryText,
  scrubSensitiveShapes,
  stripAnsiEscapes,
} from "../../kernel/mod.ts";
import { REDACTED } from "../../tools/mod.ts";
import {
  asRecord,
  RpcError,
  RpcErrorCode,
  type RpcHandlers,
} from "../../transport/mod.ts";
import type { DispatchedChildSnapshot } from "../dispatch-plan.ts";

export interface WorkerSnapshot extends DispatchedChildSnapshot {
  recentActivity: string[];
}

export interface WorkersHandlerDeps {
  listChildren: (parentSessionId: string) => readonly DispatchedChildSnapshot[];
  fetchSessionEvents: (input: {
    sessionId: string;
    limit?: number;
    order?: "asc" | "desc";
  }) => Promise<WorkbenchSessionEvent[]>;
}

const MAX_ID_LENGTH = 128;
const MAX_RECENT_ACTIVITY = 3;
const MAX_TOOL_NAME_BYTES = 48;
const MAX_SUBJECT_BYTES = 80;
const EVENT_SCAN_LIMIT = 40;
const MAX_ACTIVITY_FETCHES = 16;
const MAX_ACTIVITY_CONCURRENCY = 4;

// Fixed-priority allowlist of non-body locator keys. Never reads body or
// command fields (`content`, `command`, `new_string`, `prompt`, etc.)
// regardless of model-emitted JSON key order.
const SAFE_LOCATOR_KEYS = [
  "path",
  "file",
  "directory",
  "dir",
  "pattern",
  "query",
  "label",
  "subcommand",
] as const;

function requiredSessionId(params: Record<string, unknown>): string {
  const value = params.sessionId;
  if (
    typeof value !== "string" || value.length === 0 ||
    value.length > MAX_ID_LENGTH
  ) {
    throw new RpcError(
      RpcErrorCode.invalidParams,
      "sessionId must be a non-empty string",
    );
  }
  return value;
}

function safeLocatorSubject(
  args: Record<string, unknown> | null,
): string | undefined {
  if (args === null) return undefined;
  for (const key of SAFE_LOCATOR_KEYS) {
    const value = args[key];
    if (typeof value !== "string" || value === REDACTED) continue;
    const cleaned = sanitizeBoundaryText(
      scrubSensitiveShapes(stripAnsiEscapes(value.slice(0, 4 * MAX_SUBJECT_BYTES))),
      MAX_SUBJECT_BYTES,
    ).trim();
    if (cleaned.length > 0) return cleaned;
  }
  return undefined;
}

function summarizeEvent(event: WorkbenchSessionEvent): string | null {
  switch (event.eventType) {
    case "tool_call": {
      const name = sanitizeBoundaryText(
        stripAnsiEscapes(event.toolName ?? "tool"),
        MAX_TOOL_NAME_BYTES,
      ).trim() || "tool";
      const mark = event.toolIsError === true ? "✗" : "✓";
      const subject = safeLocatorSubject(event.toolArguments);
      return subject === undefined ? `${mark} ${name}` : `${mark} ${name} ${subject}`;
    }
    case "model_response":
    case "agent_response": {
      if (event.stopReason === "aborted") return "stopped (cancelled)";
      if (event.stopReason === "error") return "stopped (error)";
      return "responded";
    }
    case "error": {
      const cls = event.providerErrorClass;
      if (typeof cls === "string" && cls.length > 0) {
        return `error (${sanitizeBoundaryText(stripAnsiEscapes(cls), 48)})`;
      }
      return "error";
    }
    default:
      // Explicitly omit approval_parked / approval_resolved and bookkeeping
      // events so parked approval payloads never enter workers/list.
      return null;
  }
}

export function recentWorkerActivity(
  events: readonly WorkbenchSessionEvent[],
): string[] {
  const lines: string[] = [];
  for (const event of events) {
    const line = summarizeEvent(event);
    if (line !== null) lines.push(line);
  }
  return lines.slice(-MAX_RECENT_ACTIVITY);
}

function selectActivityIndices(
  children: readonly DispatchedChildSnapshot[],
): Set<number> {
  if (children.length <= MAX_ACTIVITY_FETCHES) {
    return new Set(children.map((_, index) => index));
  }
  const active: number[] = [];
  const settled: number[] = [];
  for (let i = 0; i < children.length; i += 1) {
    const state = children[i]!.state;
    if (state === "awaiting_approval" || state === "running") {
      active.push(i);
    } else {
      settled.push(i);
    }
  }
  // Prefer active workers first, then the most recently projected settled ones.
  const selected = [
    ...active,
    ...settled.slice(-Math.max(0, MAX_ACTIVITY_FETCHES - active.length)),
  ].slice(0, MAX_ACTIVITY_FETCHES);
  return new Set(selected);
}

export function buildWorkersHandlers(deps: WorkersHandlerDeps): RpcHandlers {
  return {
    "workers/list": async (params) => {
      const sessionId = requiredSessionId(asRecord(params));
      const children = deps.listChildren(sessionId);
      const workers: WorkerSnapshot[] = children.map((child) => ({
        ...child,
        recentActivity: [],
      }));
      const fetchIndices = [...selectActivityIndices(children)];
      let cursor = 0;
      const runWorker = async (): Promise<void> => {
        while (cursor < fetchIndices.length) {
          const index = fetchIndices[cursor]!;
          cursor += 1;
          const child = children[index]!;
          try {
            const events = await deps.fetchSessionEvents({
              sessionId: child.sessionId,
              limit: EVENT_SCAN_LIMIT,
              order: "desc",
            });
            // `order: "desc"` returns newest-first; reverse to oldest-to-newest.
            workers[index]!.recentActivity = recentWorkerActivity(
              [...events].reverse(),
            );
          } catch {
            workers[index]!.recentActivity = [];
          }
        }
      };
      const poolSize = Math.min(MAX_ACTIVITY_CONCURRENCY, fetchIndices.length);
      await Promise.all(Array.from({ length: poolSize }, () => runWorker()));
      return { workers };
    },
  };
}
