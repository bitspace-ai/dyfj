// The `workers` namespace: the operator's read-only view of dispatched child
// workers belonging to one coordinator session (`BIT-1042`). `workers/list` is
// an operator RPC method on the runtime socket, never an agent tool.
//
// Each entry reports live state (`running`, `awaiting_approval`, or settled
// `idle` / `failed` / `cancelled`), model/route metadata, pending-approval
// count, and up to 3 recent bounded activity lines projected from persisted
// events. Pending approval prompts are NEVER included here; the operator
// reviews and answers them through the existing `approvals/pending` and
// `approvals/answer` path bound to the selected child session.

import type { WorkbenchSessionEvent } from "../../contract/mod.ts";
import {
  sanitizeBoundaryText,
  scrubSensitiveShapes,
  stripAnsiEscapes,
} from "../../kernel/mod.ts";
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
const REDACTED_SENTINEL = "[REDACTED]";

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

function firstArgumentSubject(
  args: Record<string, unknown> | null,
): string | undefined {
  if (args === null) return undefined;
  for (const value of Object.values(args)) {
    if (typeof value !== "string" || value === REDACTED_SENTINEL) continue;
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
      const subject = firstArgumentSubject(event.toolArguments);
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
      // events so prompt payloads never enter workers/list.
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

export function buildWorkersHandlers(deps: WorkersHandlerDeps): RpcHandlers {
  return {
    "workers/list": async (params) => {
      const sessionId = requiredSessionId(asRecord(params));
      const children = deps.listChildren(sessionId);
      const workers: WorkerSnapshot[] = await Promise.all(
        children.map(async (child) => {
          let recentActivity: string[] = [];
          try {
            const events = await deps.fetchSessionEvents({
              sessionId: child.sessionId,
              limit: EVENT_SCAN_LIMIT,
              order: "desc",
            });
            // `order: "desc"` returns newest-first; reverse to oldest-to-newest.
            recentActivity = recentWorkerActivity([...events].reverse());
          } catch {
            recentActivity = [];
          }
          return {
            ...child,
            recentActivity,
          };
        }),
      );
      return { workers };
    },
  };
}
