import assert from "node:assert/strict";
import { test } from "node:test";
import { createRexReader } from "./reader.ts";

const sessionId = "session:01934567-89ab-7cde-8000-000000000001";
const paneId = "block:01934567-89ab-7cde-8000-000000000011";
const otherPaneId = "block:01934567-89ab-7cde-8000-000000000012";
const otherSessionId = "session:01934567-89ab-7cde-8000-000000000002";

test("designated capture rejects unknown targets before invoking Rex", async () => {
  const calls: string[][] = [];
  const reader = createRexReader({
    sessions: new Map([[sessionId, new Set([paneId])]]),
    run: async (args) => {
      calls.push([...args]);
      return "";
    },
  });
  await assert.rejects(reader.inspectSession(otherSessionId), /outside the configured sessions/);
  await assert.rejects(reader.capturePane(sessionId, otherPaneId, 10, true), /designated work pane/);
  assert.deepEqual(calls, []);
});

test("capture checks pane membership before requesting terminal output", async () => {
  const calls: string[][] = [];
  const reader = createRexReader({
    sessions: new Map([[sessionId, new Set([paneId])]]),
    run: async (args) => {
      calls.push([...args]);
      return '{"blocks":[]}';
    },
  });
  await assert.rejects(reader.capturePane(sessionId, paneId, 10, true), /does not belong to the selected session/);
  assert.deepEqual(calls, [["block", "ls", "--session", sessionId, "--json"]]);
});

test("list and inspect return only exposed session and layout metadata", async () => {
  const windowId = "window:01934567-89ab-7cde-8000-000000000021";
  const calls: string[][] = [];
  const reader = createRexReader({
    sessions: new Map([[sessionId, new Set([paneId])]]),
    run: async (args) => {
      calls.push([...args]);
      switch (args[0]) {
        case "ls": return JSON.stringify({ sessions: [
          { session_id: sessionId, label: "Synthetic session", path: "omitted" },
          { session_id: otherSessionId, label: "Hidden" },
          { session_id: "unrecognized-hidden-id", label: null },
        ] });
        case "session": return JSON.stringify({
          session_id: sessionId,
          active_window_id: windowId,
          windows: [{ window_id: windowId, focused_block_id: paneId }],
        });
        default: return JSON.stringify({ blocks: [{ block_id: paneId, window_id: windowId }] });
      }
    },
  });
  assert.deepEqual(await reader.listSessions(), [{ session_id: sessionId, label: "Synthetic session" }]);
  assert.deepEqual(await reader.inspectSession(sessionId), {
    session_id: sessionId,
    label: "",
    active_window_id: windowId,
    windows: [{ window_id: windowId, focused_block_id: paneId, label: "" }],
    panes: [{ block_id: paneId, window_id: windowId, label: "" }],
  });
  assert.deepEqual(calls, [
    ["ls", "--json", "--short=false"],
    ["session", "inspect", sessionId, "--json"],
    ["block", "ls", "--session", sessionId, "--json"],
  ]);
});

test("inspection accepts null and omitted focus fields", async () => {
  const windowId = "window:01934567-89ab-7cde-8000-000000000021";
  const nullFocus = createRexReader({
    sessions: new Map([[sessionId, new Set()]]),
    run: async (args) => args[0] === "session"
      ? JSON.stringify({
        session_id: sessionId,
        active_window_id: null,
        windows: [{ window_id: windowId, focused_block_id: null }],
      })
      : JSON.stringify({ blocks: [] }),
  });
  assert.deepEqual(await nullFocus.inspectSession(sessionId), {
    session_id: sessionId,
    label: "",
    active_window_id: undefined,
    windows: [{ window_id: windowId, label: "", focused_block_id: undefined }],
    panes: [],
  });
  const omittedFocus = createRexReader({
    sessions: new Map([[sessionId, new Set()]]),
    run: async (args) => args[0] === "session"
      ? JSON.stringify({
        session_id: sessionId,
        windows: [{ window_id: windowId }],
      })
      : JSON.stringify({ blocks: [] }),
  });
  assert.deepEqual(await omittedFocus.inspectSession(sessionId), {
    session_id: sessionId,
    label: "",
    active_window_id: undefined,
    windows: [{ window_id: windowId, label: "", focused_block_id: undefined }],
    panes: [],
  });
});

test("inspection keeps placed and detached Rex panes and rejects mismatched placement", async () => {
  const windowId = "window:01934567-89ab-7cde-8000-000000000021";
  const reader = createRexReader({
    sessions: new Map([[sessionId, new Set()]]),
    run: async (args) => args[0] === "session"
      ? JSON.stringify({
        session_id: sessionId,
        active_window_id: windowId,
        windows: [{ window_id: windowId, focused_block_id: paneId }],
      })
      : JSON.stringify({
        blocks: [
          { block_id: paneId, placement: "placed", window_id: windowId },
          { block_id: otherPaneId, placement: "detached", window_id: null },
        ],
      }),
  });
  assert.deepEqual(await reader.inspectSession(sessionId), {
    session_id: sessionId,
    label: "",
    active_window_id: windowId,
    windows: [{ window_id: windowId, label: "", focused_block_id: paneId }],
    panes: [
      { block_id: paneId, label: "", placement: "placed", window_id: windowId },
      { block_id: otherPaneId, label: "", placement: "detached", window_id: undefined },
    ],
  });
  for (const invalidBlock of [
    { block_id: paneId, placement: "placed", window_id: null },
    { block_id: paneId, placement: "detached", window_id: windowId },
    { block_id: paneId, window_id: null },
  ]) {
    const mismatched = createRexReader({
      sessions: new Map([[sessionId, new Set()]]),
      run: async (args) => args[0] === "session"
        ? JSON.stringify({ session_id: sessionId, windows: [] })
        : JSON.stringify({ blocks: [invalidBlock] }),
    });
    await assert.rejects(mismatched.inspectSession(sessionId), /unexpected response/);
  }
});

test("capture requests a bounded plain-text tail and clips output to lines and UTF-8 bytes", async () => {
  const reader = createRexReader({
    sessions: new Map([[sessionId, new Set([paneId])]]),
    run: async (args, options) => {
      if (args[0] === "block") return JSON.stringify({ blocks: [{ block_id: paneId }] });
      assert.deepEqual(args, ["capture", "--session", sessionId, "--block", paneId, "--format", "text", "--trim"]);
      assert.equal(options?.tailBytes, 16 * 1024);
      return "omitted\n\u001b[31mfirst\u001b[0m\nsecond\n";
    },
  });
  assert.equal(await reader.capturePane(sessionId, paneId, 2, true), "first\nsecond");
  const multibyte = createRexReader({
    sessions: new Map([[sessionId, new Set([paneId])]]),
    run: async (args) => args[0] === "block"
      ? JSON.stringify({ blocks: [{ block_id: paneId }] })
      : "🙂".repeat(5000) + "\n",
  });
  const result = await multibyte.capturePane(sessionId, paneId, 1, true);
  assert.equal(Buffer.byteLength(result), 16 * 1024);
  assert.doesNotMatch(result, /�/);
});
