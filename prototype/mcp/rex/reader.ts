import { Buffer } from "node:buffer";
import { z } from "zod";
import { sanitizeBoundaryText, stripAnsiEscapes } from "../../src/kernel/mod.ts";

export const SESSION_ID = /^session:[0-9A-HJKMNP-TV-Z]{26}$/;
export const PANE_ID = /^block:[0-9A-HJKMNP-TV-Z]{26}$/;
const WINDOW_ID = /^window:[0-9A-HJKMNP-TV-Z]{26}$/;
export const MAX_CAPTURE_LINES = 100;
export const MAX_CAPTURE_BYTES = 16 * 1024;

export class RexReadError extends Error {}

export type RexRun = (
  args: readonly string[],
  options?: { tailBytes?: number; signal?: AbortSignal },
) => Promise<string>;

const label = z.string().optional();
const session = z.object({ session_id: z.string().regex(SESSION_ID), label });
const window = z.object({
  window_id: z.string().regex(WINDOW_ID),
  focused_block_id: z.string().regex(PANE_ID).optional(),
  label,
});
const layout = session.extend({
  active_window_id: z.string().regex(WINDOW_ID).optional(),
  windows: z.array(window).nullish(),
});
const panes = z.array(z.object({
  block_id: z.string().regex(PANE_ID),
  window_id: z.string().regex(WINDOW_ID).optional(),
  label,
})).nullable();

function parseOutput<T>(stdout: string, schema: z.ZodType<T>): T {
  let decoded: unknown;
  try {
    decoded = JSON.parse(stdout);
  } catch {
    throw new RexReadError("Rex returned an unreadable response");
  }
  const parsed = schema.safeParse(decoded);
  if (!parsed.success) throw new RexReadError("Rex returned an unexpected response");
  return parsed.data;
}

function cleanLabel(value: string | undefined): string {
  return sanitizeBoundaryText(stripAnsiEscapes(value ?? ""), 256);
}

function capturedText(output: string, lines: number): string {
  const text = stripAnsiEscapes(output)
    .replace(/\r\n/g, "\n")
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "")
    .replace(/\n$/, "")
    .split("\n")
    .slice(-lines)
    .join("\n");
  const bytes = Buffer.from(text);
  let start = Math.max(0, bytes.length - MAX_CAPTURE_BYTES);
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
  return bytes.subarray(start).toString("utf8");
}

export function createRexReader({
  sessions,
  run,
}: {
  sessions: ReadonlyMap<string, ReadonlySet<string>>;
  run: RexRun;
}) {
  function exposedPanes(sessionId: string) {
    const configured = SESSION_ID.test(sessionId) ? sessions.get(sessionId) : undefined;
    if (configured === undefined) throw new RexReadError("Rex session is outside the configured sessions");
    return configured;
  }

  async function sessionPanes(sessionId: string, signal?: AbortSignal) {
    return parseOutput(
      await run(["block", "ls", "--session", sessionId, "--json"], { signal }),
      panes,
    ) ?? [];
  }

  return {
    async listSessions(signal?: AbortSignal) {
      const result = parseOutput(
        await run(["ls", "--json", "--short=false"], { signal }),
        z.array(session).nullable(),
      ) ?? [];
      return result.filter((entry) => sessions.has(entry.session_id)).map((entry) => ({
        session_id: entry.session_id,
        label: cleanLabel(entry.label),
      }));
    },
    async inspectSession(sessionId: string, signal?: AbortSignal) {
      exposedPanes(sessionId);
      const result = parseOutput(
        await run(["session", "inspect", sessionId, "--json"], { signal }),
        layout,
      );
      if (result.session_id !== sessionId) throw new RexReadError("Rex returned a different session");
      const blocks = await sessionPanes(sessionId, signal);
      return {
        session_id: result.session_id,
        label: cleanLabel(result.label),
        active_window_id: result.active_window_id,
        windows: (result.windows ?? []).map((entry) => ({
          window_id: entry.window_id,
          label: cleanLabel(entry.label),
          focused_block_id: entry.focused_block_id,
        })),
        panes: blocks.map((entry) => ({
          block_id: entry.block_id,
          label: cleanLabel(entry.label),
          window_id: entry.window_id,
        })),
      };
    },
    async capturePane(
      sessionId: string,
      paneId: string,
      lines: number,
      designated: boolean,
      signal?: AbortSignal,
    ) {
      const configured = exposedPanes(sessionId);
      if (!PANE_ID.test(paneId)) throw new RexReadError("Rex capture requires a full pane ID");
      if (designated && !configured.has(paneId)) throw new RexReadError("Rex pane is not a designated work pane");
      if (!Number.isInteger(lines) || lines < 1 || lines > MAX_CAPTURE_LINES) {
        throw new RexReadError("Rex capture line limit must be between 1 and 100");
      }
      const blocks = await sessionPanes(sessionId, signal);
      if (!blocks.some((entry) => entry.block_id === paneId)) {
        throw new RexReadError("Rex pane does not belong to the selected session");
      }
      return capturedText(
        await run(["capture", "--session", sessionId, "--block", paneId, "--format", "text", "--trim"], {
          signal,
          tailBytes: MAX_CAPTURE_BYTES,
        }),
        lines,
      );
    },
  };
}
