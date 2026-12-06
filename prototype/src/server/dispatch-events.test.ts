import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorkbenchRuntimeEvent } from "../contract/mod.ts";
import {
  emitChildApprovalParked,
  emitChildSettled,
  toChildSettledState,
} from "./dispatch-events.ts";

describe("dispatch-events", () => {
  it("maps only terminal states to ChildSettledState", () => {
    assert.strictEqual(toChildSettledState("idle"), "idle");
    assert.strictEqual(toChildSettledState("failed"), "failed");
    assert.strictEqual(toChildSettledState("cancelled"), "cancelled");
    assert.strictEqual(toChildSettledState("running"), null);
    assert.strictEqual(toChildSettledState("awaiting_approval"), null);
  });

  it("emits structured childSettled metadata and suppresses closed, abandoned, and non-terminal states", () => {
    const sent: Array<{ sessionId: string; event: WorkbenchRuntimeEvent }> = [];
    const notify = (sessionId: string, event: WorkbenchRuntimeEvent) => {
      sent.push({ sessionId, event });
    };
    for (const state of ["idle", "failed", "cancelled"] as const) {
      emitChildSettled(notify, false, {
        parentSessionId: "01J00000000000000000000000",
        sessionId: "01J00000000000000000000001",
        label: "worker-a",
        state,
        abandoned: false,
      });
    }
    assert.deepStrictEqual(sent, [
      {
        sessionId: "01J00000000000000000000000",
        event: {
          type: "childSettled",
          sessionId: "01J00000000000000000000000",
          childSessionId: "01J00000000000000000000001",
          label: "worker-a",
          state: "idle",
        },
      },
      {
        sessionId: "01J00000000000000000000000",
        event: {
          type: "childSettled",
          sessionId: "01J00000000000000000000000",
          childSessionId: "01J00000000000000000000001",
          label: "worker-a",
          state: "failed",
        },
      },
      {
        sessionId: "01J00000000000000000000000",
        event: {
          type: "childSettled",
          sessionId: "01J00000000000000000000000",
          childSessionId: "01J00000000000000000000001",
          label: "worker-a",
          state: "cancelled",
        },
      },
    ]);

    sent.length = 0;
    emitChildSettled(notify, true, {
      parentSessionId: "01J00000000000000000000000",
      sessionId: "01J00000000000000000000001",
      label: "worker-a",
      state: "idle",
      abandoned: false,
    });
    emitChildSettled(notify, false, {
      parentSessionId: "01J00000000000000000000000",
      sessionId: "01J00000000000000000000001",
      label: "worker-a",
      state: "cancelled",
      abandoned: true,
    });
    emitChildSettled(notify, false, {
      parentSessionId: "01J00000000000000000000000",
      sessionId: "01J00000000000000000000001",
      label: "worker-a",
      state: "running",
      abandoned: false,
    });
    emitChildApprovalParked(notify, false, {
      parentSessionId: "01J00000000000000000000000",
      sessionId: "01J00000000000000000000001",
      label: "worker-a",
      abandoned: true,
    });
    assert.deepStrictEqual(sent, []);
  });
});
