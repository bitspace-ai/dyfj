// The order in which planning reads the call (`decide-tool-call.ts`).
//
// The runtime's own `sessionGrantKey` read `call.arguments` and `call.commandId`
// in one fixed order, and the planner builds the same key through the same
// steps. Comparing key bytes alone would not notice a read happening in a
// different order or a different number of times - which is exactly what a
// getter can observe, and what lets one value describe two things.
//
// Both functions take a call, and each is watched over its own equivalent
// instrumented call: the planner's reads must be the reads that came before the
// key (the opt-in mode, the scoping declaration) followed by the sequence
// `sessionGrantKey` performs. The helper is the oracle, because it is main's
// own expression. Two separately built calls with the same fixture read alike,
// which is what these cases compare; behaviour that depends on a call's identity
// rather than on its contents is not something they exercise.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CommandCall, CommandDefinition } from "./definition.ts";
import {
  ask,
  call,
  command,
  SANDBOXED,
  session,
} from "../../testing/builders/tool-call.ts";
import { planToolCallDecision, sessionGrantKey } from "./decide-tool-call.ts";

/** A call whose argument accesses and id read all land in one log. */
function watchedCall(
  entries: Record<string, unknown> = { command: "ls", child: "BIT-1005" },
  ids: readonly string[] = ["run-shell"],
): { call: CommandCall; log: string[] } {
  const log: string[] = [];
  const arguments_ = new Proxy({ ...entries }, {
    ownKeys: (target) => {
      log.push("own keys");
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor: (target, key) => {
      log.push(`descriptor:${String(key)}`);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    get: (target, key, receiver) => {
      if (typeof key === "string") log.push(`value:${key}`);
      return Reflect.get(target, key, receiver);
    },
  });
  let idReads = 0;
  const built: CommandCall = {
    commandId: "placeholder",
    callId: "call-1",
    caller: { principalId: "dyfj-agent", principalType: "agent" },
    arguments: arguments_,
  };
  Object.defineProperty(built, "commandId", {
    enumerable: true,
    configurable: true,
    get: () => {
      log.push("id");
      const answer = ids[Math.min(idReads, ids.length - 1)];
      idReads += 1;
      return answer as string;
    },
  });
  return { call: built, log };
}

describe("sessionGrantKey: main's read order over the call", () => {
  // The helper is the oracle the planner is compared with below, so its own
  // sequence is pinned here independently: the own keys first, then each
  // present key's value in sorted order, then the id, exactly once.
  it("reads the own keys, the values in sorted order, then the id once", () => {
    const watched = watchedCall();
    assert.equal(
      sessionGrantKey(watched.call),
      '["run-shell",{"child":"BIT-1005","command":"ls"}]',
    );
    const values = watched.log.filter((entry) => entry.startsWith("value:"));
    assert.deepEqual(values, ["value:child", "value:command"]);
    assert.equal(watched.log[0], "own keys", "the key set is read first");
    assert.equal(watched.log.at(-1), "id", "the id is read last");
    assert.equal(
      watched.log.filter((entry) => entry === "id").length,
      1,
      "the id is read once",
    );
  });

  it("reads a declared list's names instead of the call's own keys", () => {
    const watched = watchedCall();
    assert.equal(
      sessionGrantKey(watched.call, undefined, ["child"]),
      '["run-shell",{"child":"BIT-1005"}]',
    );
    assert.ok(
      !watched.log.includes("own keys"),
      "a declared list is what scopes the selection",
    );
    assert.deepEqual(
      watched.log.filter((entry) => entry.startsWith("value:")),
      ["value:child"],
    );
  });
});

/** A command whose scoping declaration lands in the same log as the reads. */
function watchedCommand(log: string[]): CommandDefinition {
  const declared = command();
  Object.defineProperty(declared, "grantArguments", {
    enumerable: true,
    configurable: true,
    get: () => {
      log.push("declaration");
      return ["child"];
    },
  });
  return declared;
}

describe("planToolCallDecision: the reads main made before the key", () => {
  it("reads the declaration before any argument value", () => {
    // Main read `call.arguments.mode` for the opt-in check and then
    // `command.grantArguments` as an argument to `sessionGrantKey`, so the
    // declaration was read before the selection touched an argument - and main
    // read it exactly once. Both are in one log here: counting the declaration
    // separately from the argument accesses would let the read move after an
    // argument read and still satisfy both assertions.
    const planned = watchedCall();
    const declared = watchedCommand(planned.log);
    planToolCallDecision(
      declared,
      planned.call,
      ask("policy:ask:default"),
      undefined,
      session(),
    );

    assert.deepEqual(
      planned.log.slice(0, 2),
      ["value:mode", "declaration"],
      "the mode, then the declaration, before the key's own reads",
    );
    assert.equal(
      planned.log.filter((entry) => entry === "declaration").length,
      1,
      "the declaration is read once",
    );
    const firstArgumentRead = planned.log.findIndex((entry) =>
      entry !== "value:mode" && entry !== "declaration"
    );
    assert.ok(
      planned.log.indexOf("declaration") < firstArgumentRead,
      "and before any argument access",
    );
  });

  it("does not read the declaration at all when the call is opted in", () => {
    // The planner's reads for an opted-in call are the mode and then the key's
    // own sequence over the selection `["mode"]` - no declaration, because the
    // grant is the mode's.
    let declarationReads = 0;
    const optedIn = command({
      sessionGrantModes: ["full"],
      sessionGrantable: ["bash:full"],
    });
    Object.defineProperty(optedIn, "grantArguments", {
      enumerable: true,
      configurable: true,
      get: () => {
        declarationReads += 1;
        throw new Error("the scoping declaration was read");
      },
    });
    const planned = watchedCall({ command: "x", mode: "full" });
    const plan = planToolCallDecision(
      optedIn,
      planned.call,
      ask("policy:ask:default"),
      undefined,
      { ...session(), loopback: true },
    );
    assert.equal(declarationReads, 0, "an opted-in call scopes on its mode");
    assert.equal(plan.grantOffer?.kind, "mode");
  });

  it("reads the opt-in mode, then does exactly what sessionGrantKey does", () => {
    // Main read `call.arguments.mode` for the opt-in check, then built the key
    // with `sessionGrantKey(call, scope, command.grantArguments)`. Those are the
    // reads: the mode, then the helper's own sequence.
    const planned = watchedCall();
    planToolCallDecision(
      command(),
      planned.call,
      ask("policy:ask:default"),
      undefined,
      session(),
    );

    const held = watchedCall();
    sessionGrantKey(held.call, undefined, command().grantArguments);

    assert.deepEqual(planned.log.slice(0, 1), ["value:mode"]);
    assert.deepEqual(
      planned.log.slice(1),
      held.log,
      "the key's reads, in main's order and count",
    );
  });

  it("reads the declaration's names once, and before the call's arguments", () => {
    let declarationReads = 0;
    const declared = command();
    Object.defineProperty(declared, "grantArguments", {
      enumerable: true,
      configurable: true,
      get: () => {
        declarationReads += 1;
        return ["child"];
      },
    });
    const planned = watchedCall();
    const plan = planToolCallDecision(
      declared,
      planned.call,
      ask("policy:ask:default"),
      undefined,
      session(),
    );

    const held = watchedCall();
    sessionGrantKey(held.call, undefined, ["child"]);

    assert.equal(declarationReads, 1, "the declaration is read once");
    assert.deepEqual(planned.log.slice(0, 1), ["value:mode"]);
    assert.deepEqual(planned.log.slice(1), held.log);
    assert.equal(plan.grantKey, '["run-shell",{"child":"BIT-1005"}]');
    assert.equal(plan.grantOffer?.commandId, "run-shell");
  });

  it("does the same for an opted-in call, whose scope is the opt-in", () => {
    const optedIn = command({
      id: "gate/start",
      sessionGrantModes: ["full"],
      sessionGrantable: ["gate/start:full"],
    });
    const planned = watchedCall({ command: "x", mode: "full" });
    const plan = planToolCallDecision(
      optedIn,
      planned.call,
      ask("policy:ask:default"),
      undefined,
      { ...session(), loopback: true },
    );

    const held = watchedCall({ command: "x", mode: "full" });
    sessionGrantKey(held.call, "operator-opt-in", ["mode"]);

    assert.deepEqual(planned.log.slice(0, 1), ["value:mode"]);
    assert.deepEqual(planned.log.slice(1), held.log);
    assert.equal(plan.grantOffer?.kind, "mode");
    assert.equal(plan.grantOffer?.commandId, "run-shell");
  });

  it("does the same for a contained call, whose scope is the verdict", () => {
    const planned = watchedCall();
    const plan = planToolCallDecision(
      command(),
      planned.call,
      ask("policy:ask:default"),
      SANDBOXED,
      session(),
    );

    const held = watchedCall();
    sessionGrantKey(held.call, "sandboxed:srt", undefined);

    assert.deepEqual(planned.log.slice(0, 1), ["value:mode"]);
    assert.deepEqual(planned.log.slice(1), held.log);
    assert.equal(
      plan.grantKey,
      '["run-shell",{"child":"BIT-1005","command":"ls"},"sandboxed:srt"]',
    );
  });

  it("keeps the id the key read when a later read would answer differently", () => {
    // An id that answers early with one value and late with another must not
    // give the offer a different call than the key names: the id is read once,
    // at the key, and the offer reuses that value.
    const watched = watchedCall(undefined, ["run-shell", "bash", "sh"]);
    const plan = planToolCallDecision(
      command({ id: "bash" }),
      watched.call,
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(
      watched.log.filter((entry) => entry === "id").length,
      1,
      "the id is read once",
    );
    assert.equal(plan.grantKey, '["run-shell",{"child":"BIT-1005","command":"ls"}]');
    assert.equal(plan.grantOffer?.commandId, "run-shell");
  });

  it("reads no argument or id for a call it cannot grant, as main did", () => {
    const watched = watchedCall();
    const plan = planToolCallDecision(
      command({ grantable: false }),
      watched.call,
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.deepEqual(watched.log, ["value:mode"]);
    assert.equal(plan.grantKey, undefined);
    assert.equal(plan.grantOffer, undefined);
  });
});
