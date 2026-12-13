// The stateful inputs a plan reads once (`decide-tool-call.ts`): the command's
// scoping declaration, the names inside it, the call's id, and the render of the
// grant tuple that carries them all. A second read is what lets the evidence
// describe a different value than the key it is evidence for. What is pinned
// here is planning's own reading of those; a declaration naming an argument
// twice, or two arguments sharing a nested object, is still read once per
// occurrence.
//
// The decision itself is in `decide-tool-call.test.ts`, and the offer's
// contract form in `decide-tool-call-evidence.test.ts`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CommandCall, CommandDefinition } from "./definition.ts";
import type { CommandPolicyContext } from "./policy.ts";
import {
  ask,
  call,
  command,
  deny,
  session,
  UNATTESTED,
} from "../../testing/builders/tool-call.ts";
import { planToolCallDecision } from "./decide-tool-call.ts";
import { argumentsDigest } from "./policy-decision.ts";

describe("planToolCallDecision: argument values read once", () => {
  // The key and the offer beside it are two statements about one grant. Reading
  // the call's arguments once means a value cannot change between them, and a
  // property cannot succeed for the key and throw for the offer, which would
  // either make the evidence describe a grant nobody was shown or stop the call
  // reaching the operator at all.
  const scoped = command({ grantArguments: ["child"] });

  /** An arguments object whose `child` answers `answers` in order, one per read. */
  function childGetter(answers: readonly unknown[]) {
    let reads = 0;
    const arguments_: Record<string, unknown> = { command: "ls" };
    Object.defineProperty(arguments_, "child", {
      enumerable: true,
      configurable: true,
      get: () => {
        const answer = answers[Math.min(reads, answers.length - 1)];
        reads += 1;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    return { arguments_, reads: () => reads };
  }

  it("the key and the offer describe the same value", () => {
    const scoped_ = childGetter(["one", "two"]);
    const plan = planToolCallDecision(
      scoped,
      call(scoped_.arguments_),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(scoped_.reads(), 1, "the value is read once");
    assert.ok(plan.grantKey?.includes('"child":"one"'));
    assert.equal(plan.grantOffer?.values.child, "one");
  });

  it("a value that throws on a second read still reaches the operator", () => {
    const scoped_ = childGetter(["one", new RangeError("second read")]);
    const plan = planToolCallDecision(
      scoped,
      call(scoped_.arguments_),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.outcome, "ask");
    assert.ok(plan.grantKey !== undefined);
    assert.equal(plan.grantOffer?.values.child, "one");
  });

  it("an own __proto__ argument keeps its place in the key", () => {
    // The selection is `Object.fromEntries`, which defines own data properties:
    // an argument named `__proto__` is an ordinary entry, not the result's
    // prototype, so the key still covers it.
    const arguments_: Record<string, unknown> = { command: "ls" };
    Object.defineProperty(arguments_, "__proto__", {
      value: "P",
      enumerable: true,
      writable: true,
      configurable: true,
    });
    const plan = planToolCallDecision(
      command(),
      call(arguments_),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.grantKey, '["bash",{"__proto__":"P","command":"ls"}]');
  });

  /** A payload whose `inner` answers `answers` in order, one per read. */
  function nestedGetter(answers: readonly unknown[]) {
    let reads = 0;
    const payload: Record<string, unknown> = {};
    Object.defineProperty(payload, "inner", {
      enumerable: true,
      configurable: true,
      get: () => {
        const answer = answers[Math.min(reads, answers.length - 1)];
        reads += 1;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    return { arguments_: { command: "ls", payload }, reads: () => reads };
  }

  it("digests the values the key rendered, even when a nested accessor changes", () => {
    // The digest is prepared after the key, so a nested accessor read again
    // would answer for the digest what it did not answer for the key. The
    // digest is taken from the text the key was built over instead: one render,
    // and the evidence describes the grant the key names.
    const nested = nestedGetter(["one", "two"]);
    const plan = planToolCallDecision(
      command(),
      call(nested.arguments_),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.ok(plan.grantKey !== undefined);
    const compared = JSON.parse(plan.grantKey)[1] as unknown;
    assert.equal(plan.grantOffer?.argsDigest, argumentsDigest(compared));
    assert.ok(plan.grantOffer?.argsDigest?.length === 64, "a real digest");
  });

  it("asks, and digests the key's values, when a nested read throws on the second", () => {
    const nested = nestedGetter(["one", new RangeError("second read")]);
    const plan = planToolCallDecision(
      command(),
      call(nested.arguments_),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.outcome, "ask");
    assert.ok(plan.grantKey !== undefined);
    assert.equal(
      plan.grantOffer?.argsDigest,
      argumentsDigest(JSON.parse(plan.grantKey)[1]),
    );
  });

  it("reads no argument at all when there is no key to build", () => {
    // `mode` is the one read planning always made, for the opt-in check. With
    // no registry, and with an unattested containment under a registry, the
    // call is offered no key, so nothing else is read: values are captured at
    // the key, not before it.
    const reads: string[] = [];
    const watchedArguments = new Proxy({} as Record<string, unknown>, {
      getOwnPropertyDescriptor: (target, key) => {
        reads.push(String(key));
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
      ownKeys: () => {
        reads.push("(own keys)");
        return [];
      },
      get: (_target, key) => {
        if (key === "mode") return undefined;
        throw new Error(`argument ${String(key)} was read`);
      },
    });
    for (
      const [containment, context] of [
        [undefined, {}],
        [UNATTESTED, session()],
      ] as const
    ) {
      reads.length = 0;
      const plan = planToolCallDecision(
        scoped,
        call(watchedArguments),
        ask("policy:ask:default"),
        containment,
        context as CommandPolicyContext,
      );
      assert.equal(plan.grantKey, undefined);
      assert.deepEqual(reads, [], "no argument value is read");
    }
  });
});

describe("planToolCallDecision: one read of the command's scoping declaration", () => {
  // The key's scope and the offer's kind and values both come from
  // `grantArguments`. Reading it twice lets a declaration that changed, or threw
  // on the second read, decide two different things about one grant - or refuse
  // a call the operator could still have answered.
  function commandWithDeclaration(
    declaration: () => readonly string[] | undefined,
  ): CommandDefinition {
    let reads = 0;
    const definition = command();
    Object.defineProperty(definition, "grantArguments", {
      enumerable: true,
      configurable: true,
      get: () => {
        reads += 1;
        return declaration instanceof Function ? declaration() : declaration;
      },
    });
    Object.defineProperty(definition, "reads", { value: () => reads });
    return definition;
  }

  it("reads the declaration once and uses it for the kind and values", () => {
    let reads = 0;
    const scoped = commandWithDeclaration(() => {
      reads += 1;
      if (reads > 1) throw new RangeError("declaration re-read");
      return ["child"];
    });
    const plan = planToolCallDecision(
      scoped,
      call({ command: "ls", child: "BIT-1005" }),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(reads, 1, "the declaration is read once");
    assert.equal(plan.grantOffer?.kind, "arguments");
    assert.deepEqual(plan.grantOffer?.values, { child: "BIT-1005" });
    assert.ok(plan.grantKey?.includes('"child":"BIT-1005"'));
  });

  it("reads no declaration when the call is opted in", () => {
    // An opted-in call scopes on `mode`; its offer is a `mode` grant, so it
    // never asks the command what its scoping arguments are. The getter is the
    // observation: the command declares no list, so a plan that read the
    // property anyway would leave an undefined value looking identical.
    let declarationReads = 0;
    const optedInCommand = command({
      id: "gate/start",
      sessionGrantModes: ["full"],
      sessionGrantable: ["gate/start:full"],
    });
    Object.defineProperty(optedInCommand, "grantArguments", {
      enumerable: true,
      configurable: true,
      get: () => {
        declarationReads += 1;
        throw new Error("the scoping declaration was read");
      },
    });
    const plan = planToolCallDecision(
      optedInCommand,
      call({ mode: "full", reason: "why" }, "gate/start"),
      ask("policy:ask:default"),
      undefined,
      { ...session(), loopback: true },
    );
    assert.equal(declarationReads, 0, "the declaration is never read");
    assert.equal(plan.optedIn, true);
    assert.equal(plan.grantOffer?.kind, "mode");
    assert.deepEqual(plan.grantOffer?.values, { mode: "full" });
  });
});

describe("planToolCallDecision: one read of the declaration's names", () => {
  // The property holding the declaration is not the only thing the planner
  // reads: the names inside it are iterated once to select the key's values and
  // again to state the offer's. An element that answers once and throws after
  // stops a valid ask before the operator is asked, so the names are copied
  // once and both uses read that copy.
  function countingDeclaration(): { declaration: string[]; reads: () => number } {
    let reads = 0;
    const declaration: string[] = ["child"];
    Object.defineProperty(declaration, 0, {
      enumerable: true,
      configurable: true,
      get: () => {
        reads += 1;
        if (reads > 1) throw new RangeError("declaration name re-read");
        return "child";
      },
    });
    return { declaration, reads: () => reads };
  }

  it("reads each declared name once, for selection and evidence alike", () => {
    const counted = countingDeclaration();
    const plan = planToolCallDecision(
      command({ grantArguments: counted.declaration }),
      call({ command: "ls", child: "BIT-1005" }),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(counted.reads(), 1, "the name is read once");
    assert.equal(plan.outcome, "ask");
    assert.equal(plan.grantKey, '["bash",{"child":"BIT-1005"}]');
    assert.equal(plan.grantOffer?.kind, "arguments");
    assert.deepEqual(plan.grantOffer?.values, { child: "BIT-1005" });
  });

  it("reads no declared name when the call is not eligible for a grant", () => {
    const counted = countingDeclaration();
    const plan = planToolCallDecision(
      command({ grantable: false, grantArguments: counted.declaration }),
      call({ command: "ls", child: "BIT-1005" }),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(counted.reads(), 0, "an ineligible call reads no name");
    assert.equal(plan.grantKey, undefined);
    assert.equal(plan.grantOffer, undefined);
  });
});

describe("planToolCallDecision: the key names the id the call declared", () => {
  // The runtime's own key is built from `call.commandId`, the id the caller
  // sent and the registry resolved. A registry may answer a lookup with a
  // command that carries another id - an alias, a projection, a future
  // dispatcher - and building the key from `command.id` then names a different
  // call than the one to be run: the grant recorded for the alias would match
  // the aliased id, and two different calls would share one approval.
  const aliased = command({ id: "bash" });
  const aliasCall = call({ command: "ls" }, "run-shell");

  it("builds the key and the offer from the id the call declared", () => {
    const plan = planToolCallDecision(
      aliased,
      aliasCall,
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.grantKey, '["run-shell",{"command":"ls"}]');
    assert.equal(plan.grantOffer?.commandId, "run-shell");
  });

  it("does not let an alias's grant cover the id it aliases", () => {
    const context = session();
    const aliasPlan = planToolCallDecision(
      aliased,
      aliasCall,
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.ok(aliasPlan.grantKey !== undefined);
    context.held.add(aliasPlan.grantKey);

    const named = planToolCallDecision(
      aliased,
      call({ command: "ls" }, "bash"),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.equal(named.outcome, "ask", "the aliased id asks on its own");
    assert.equal(named.grantKey, '["bash",{"command":"ls"}]');
  });
});

describe("planToolCallDecision: a denied call reads nothing else", () => {
  // A `deny` stands on the policy's verdict, so the plan has nothing to look
  // up: no argument value (the opt-in check reads `mode`), no registry, no
  // containment scope and no scoping declaration. A deny that reached for any
  // of them could throw where the inline flow simply refused the call.
  it("reads no argument, registry, containment scope or declaration", () => {
    let argumentReads = 0;
    const watchedArguments = new Proxy({} as Record<string, unknown>, {
      get: (_target, key) => {
        argumentReads += 1;
        throw new Error(`argument ${String(key)} was read`);
      },
      ownKeys: () => {
        argumentReads += 1;
        throw new Error("the argument keys were read");
      },
      getOwnPropertyDescriptor: () => {
        argumentReads += 1;
        throw new Error("an argument descriptor was read");
      },
    });
    const consulted: string[] = [];
    const context = session({
      held: {
        has: (key) => {
          consulted.push(key);
          return true;
        },
        add: (key) => void consulted.push(key),
      },
    });
    let declarationReads = 0;
    const declared = command();
    Object.defineProperty(declared, "grantArguments", {
      enumerable: true,
      configurable: true,
      get: () => {
        declarationReads += 1;
        throw new Error("the scoping declaration was read");
      },
    });
    const escapingContainment = new Proxy(
      { status: "sandboxed", backend: "srt" } as Record<string, unknown>,
      {
        get: () => {
          throw new Error("the containment verdict was read");
        },
      },
    );

    const plan = planToolCallDecision(
      declared,
      call(watchedArguments),
      deny("policy:deny:invalid-arguments", "the arguments are invalid"),
      escapingContainment as never,
      context,
    );

    assert.equal(plan.outcome, "deny");
    assert.equal(plan.basis, "policy:deny:invalid-arguments");
    assert.equal(plan.reason, "the arguments are invalid");
    assert.equal(plan.authority, "rule");
    assert.equal(plan.optedIn, false);
    assert.equal(plan.grantKey, undefined);
    assert.equal(plan.grantOffer, undefined);
    assert.equal(plan.grantRegistry, undefined);
    assert.equal(argumentReads, 0, "no argument value is read for a deny");
    assert.deepEqual(consulted, [], "the registry is never read for a deny");
    assert.equal(declarationReads, 0, "no declaration is read for a deny");
  });
});

describe("planToolCallDecision: the call's id is read once", () => {
  // The key and the offer are two statements about one grant, and both name the
  // call's id. Reading `call.commandId` once per statement lets an accessor
  // answer differently for the offer than for the key, so the evidence would
  // describe a grant the key does not name - or throw after the key was already
  // built.
  function callWithId(answer: () => string): {
    call: CommandCall;
    reads: () => number;
  } {
    let reads = 0;
    const built: CommandCall = {
      commandId: "placeholder",
      callId: "call-1",
      caller: { principalId: "dyfj-agent", principalType: "agent" },
      arguments: { command: "ls" },
    };
    Object.defineProperty(built, "commandId", {
      enumerable: true,
      configurable: true,
      get: () => {
        reads += 1;
        return answer();
      },
    });
    return { call: built, reads: () => reads };
  }

  it("names the same id in the key and the offer", () => {
    const scoped = callWithId(() => "run-shell");
    const plan = planToolCallDecision(
      command({ id: "bash" }),
      scoped.call,
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(scoped.reads(), 1, "the id is read once");
    assert.equal(plan.grantKey, '["run-shell",{"command":"ls"}]');
    assert.equal(plan.grantOffer?.commandId, "run-shell");
  });

  it("keeps the key's id when a second read would answer differently", () => {
    let answers = 0;
    const shifty = callWithId(() => {
      answers += 1;
      return answers === 1 ? "run-shell" : "bash";
    });
    const plan = planToolCallDecision(
      command({ id: "bash" }),
      shifty.call,
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(shifty.reads(), 1, "the id is read once");
    assert.equal(plan.grantKey, '["run-shell",{"command":"ls"}]');
    assert.equal(plan.grantOffer?.commandId, "run-shell");
  });

  it("does not read the id at all when the call cannot be granted", () => {
    const shifty = callWithId(() => {
      throw new Error("the call's id was read");
    });
    const plan = planToolCallDecision(
      command({ grantable: false }),
      shifty.call,
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(shifty.reads(), 0, "an ineligible call reads no id");
    assert.equal(plan.grantKey, undefined);
    assert.equal(plan.grantOffer, undefined);
  });
});
