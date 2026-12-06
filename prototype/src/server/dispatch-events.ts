// Operator-only runtime event builders for dispatched child sessions.
//
// Events emitted here carry the dispatch entry's identifiers and terminal
// state word only — never raw child output, error text, approval prompts, or
// workspace paths. Renderers validate identifiers and state before display.

import type { WorkbenchRuntimeEvent } from "../contract/mod.ts";
import type { DispatchChildState } from "../tools/mod.ts";

export type ChildSettledState = "idle" | "failed" | "cancelled";

export type SessionEventNotifier = (
  sessionId: string,
  event: WorkbenchRuntimeEvent,
) => void;

export function toChildSettledState(
  state: DispatchChildState,
): ChildSettledState | null {
  return state === "idle" || state === "failed" || state === "cancelled"
    ? state
    : null;
}

export function emitChildApprovalParked(
  notify: SessionEventNotifier | undefined,
  closed: boolean,
  entry: {
    readonly parentSessionId: string;
    readonly sessionId: string;
    readonly label: string;
    readonly abandoned: boolean;
  },
): void {
  if (closed || entry.abandoned || notify === undefined) return;
  notify(entry.parentSessionId, {
    type: "childApprovalParked",
    sessionId: entry.parentSessionId,
    childSessionId: entry.sessionId,
    label: entry.label,
  });
}

export function emitChildSettled(
  notify: SessionEventNotifier | undefined,
  closed: boolean,
  entry: {
    readonly parentSessionId: string;
    readonly sessionId: string;
    readonly label: string;
    readonly state: DispatchChildState;
    readonly abandoned: boolean;
  },
): void {
  if (closed || entry.abandoned || notify === undefined) return;
  const state = toChildSettledState(entry.state);
  if (state === null) return;
  notify(entry.parentSessionId, {
    type: "childSettled",
    sessionId: entry.parentSessionId,
    childSessionId: entry.sessionId,
    label: entry.label,
    state,
  });
}
