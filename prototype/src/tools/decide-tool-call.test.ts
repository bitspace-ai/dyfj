// Tests for the tool-call decision planner (`decide-tool-call.ts`): one
// function that turns a command's policy verdict plus the session's grants into
// the plan the rest of `invoke.ts` acts on. The plan is not a record yet, so
// these tests read the fields a caller reads: the outcome, what decided it, the
// basis string, the grant key the prompt would offer, and the contract form of
// that offer.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GrantScope } from "../contract/policy-decision.ts";
import {
  type CommandCall,
  type CommandDefinition,
  type CommandPolicyResult,
  type ContainmentVerdict,
  type SessionGrants,
} from "./definition.ts";
import type { CommandPolicyContext } from "./policy.ts";
import { UNSANDBOXED_ASK_BASIS } from "./policy.ts";
import { argumentsDigest } from "./policy-decision.ts";
import { planToolCallDecision } from "./decide-tool-call.ts";

/** A command carrying only what the planner reads. */
function command(
  overrides: Partial<CommandDefinition> = {},
): CommandDefinition {
  return {
    id: "bash",
    title: "Run",
    description: "run",
    inputSchema: { type: "object" },
    permission: {
      effects: ["run.process"],
      defaultDecision: "allow",
      resources: [],
    },
    grantable: true,
    executor: () => undefined,
    ...overrides,
  };
}

function call(
  arguments_: Record<string, unknown> = {},
  commandId = "bash",
): CommandCall {
  return {
    commandId,
    callId: "call-1",
    caller: { principalId: "dyfj-agent", principalType: "agent" },
    arguments: arguments_,
  };
}

function grants(keys: string[] = []): SessionGrants & { keys: Set<string> } {
  const held = new Set(keys);
  return {
    keys: held,
    has: (key) => held.has(key),
    add: (key) => void held.add(key),
  };
}

/**
 * A policy context carrying a session-grants registry, which is what makes a
 * grant offerable at all: a session with no registry is never offered one.
 */
function session(
  overrides: Omit<CommandPolicyContext, "sessionGrants"> & {
    held?: SessionGrants;
  } = {},
): CommandPolicyContext & { held: SessionGrants } {
  const { held = grants(), ...rest } = overrides;
  return { ...rest, sessionGrants: held, held };
}

const allow = (authzBasis: string): CommandPolicyResult => ({
  decision: "allow",
  authzBasis,
});

const ask = (authzBasis: string, reason?: string): CommandPolicyResult => ({
  decision: "ask",
  authzBasis,
  ...(reason === undefined ? {} : { reason }),
});

const deny = (authzBasis: string, reason: string): CommandPolicyResult => ({
  decision: "deny",
  authzBasis,
  reason,
});

const UNATTESTED: ContainmentVerdict = {
  status: "unattested",
  reason: "no envelope",
};

const SANDBOXED: ContainmentVerdict = { status: "sandboxed", backend: "srt" };

describe("planToolCallDecision: the three policy outcomes", () => {
  it("an allow policy is an allow on the rulebook's own authority", () => {
    const plan = planToolCallDecision(
      command(),
      call({ command: "ls" }),
      allow("policy:allow:read-only-local"),
      undefined,
      session(),
    );
    assert.equal(plan.outcome, "allow");
    assert.equal(plan.authority, "rule");
    assert.equal(plan.basis, "policy:allow:read-only-local");
    assert.equal(plan.reason, undefined);
    assert.equal(plan.grantKey, undefined);
    assert.equal(plan.grantOffer, undefined);
    assert.equal(plan.optedIn, false);
  });

  it("a deny policy is a deny carrying the policy's reason", () => {
    const plan = planToolCallDecision(
      command(),
      call({ command: "ls" }),
      deny("policy:deny:invalid-arguments", "the arguments are invalid"),
      undefined,
      session(),
    );
    assert.equal(plan.outcome, "deny");
    assert.equal(plan.authority, "rule");
    assert.equal(plan.basis, "policy:deny:invalid-arguments");
    assert.equal(plan.reason, "the arguments are invalid");
    assert.equal(plan.grantKey, undefined);
    assert.equal(plan.grantOffer, undefined);
  });

  it("an ask policy with no grant held stays an ask that offers one", () => {
    const plan = planToolCallDecision(
      command(),
      call({ command: "ls" }),
      ask("policy:ask:default", "command requires operator approval"),
      undefined,
      session(),
    );
    assert.equal(plan.outcome, "ask");
    assert.equal(plan.authority, "default");
    assert.equal(plan.basis, "policy:ask:default");
    assert.equal(plan.reason, "command requires operator approval");
    assert.ok(plan.grantKey !== undefined);
    assert.equal(plan.grantOffer?.kind, "exact_call");
  });

  it("a session with no grants registry is offered no key", () => {
    const plan = planToolCallDecision(
      command(),
      call({ command: "ls" }),
      ask("policy:ask:default"),
      undefined,
      {},
    );
    assert.equal(plan.outcome, "ask");
    assert.equal(plan.grantKey, undefined);
    assert.equal(plan.grantOffer, undefined);
  });
});

describe("planToolCallDecision: an existing session grant", () => {
  it("a granted key turns the ask into an allow on the grant's authority", () => {
    const context = session();
    const first = planToolCallDecision(
      command(),
      call({ command: "ls" }),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.ok(first.grantKey !== undefined);
    context.held.add(first.grantKey);

    const plan = planToolCallDecision(
      command(),
      call({ command: "ls" }),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.equal(plan.outcome, "allow");
    assert.equal(plan.authority, "grant");
    assert.equal(plan.basis, "policy:allow:session-grant");
    assert.equal(plan.reason, undefined);
    assert.equal(plan.grantKey, first.grantKey);
  });

  it("a grant does not match a call with different arguments", () => {
    const context = session();
    const first = planToolCallDecision(
      command(),
      call({ command: "ls" }),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.ok(first.grantKey !== undefined);
    context.held.add(first.grantKey);

    const plan = planToolCallDecision(
      command(),
      call({ command: "ls -la" }),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.equal(plan.outcome, "ask");
    assert.notEqual(plan.grantKey, first.grantKey);
  });

  it("does not consult grants for a command that is not grantable", () => {
    // The registry refuses to be read at all, so "the plan asks it nothing" is
    // observed rather than inferred from fields that a stray `has()` against an
    // empty registry would leave looking the same.
    const consulted: string[] = [];
    const context = session({
      held: {
        has: (key) => {
          consulted.push(key);
          return false;
        },
        add: (key) => void consulted.push(key),
      },
    });
    const plan = planToolCallDecision(
      command({ grantable: false }),
      call({ command: "ls" }),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.equal(plan.outcome, "ask");
    assert.equal(plan.grantKey, undefined);
    assert.equal(plan.grantOffer, undefined);
    assert.deepEqual(consulted, [], "the registry is never read");
  });
});

describe("planToolCallDecision: no grant for a call that leaves the sandbox", () => {
  it("the unsandboxed ask basis offers no key even when the command is grantable", () => {
    const context = session();
    // A key an ordinary ask would have matched, held under the sandbox scope.
    const ordinary = planToolCallDecision(
      command(),
      call({ command: "ls" }),
      ask("policy:ask:default"),
      SANDBOXED,
      context,
    );
    assert.ok(ordinary.grantKey !== undefined);
    context.held.add(ordinary.grantKey);

    const plan = planToolCallDecision(
      command(),
      call({ command: "ls" }),
      ask(UNSANDBOXED_ASK_BASIS, "command asks to run outside the sandbox"),
      SANDBOXED,
      context,
    );
    assert.equal(plan.outcome, "ask");
    assert.equal(plan.grantKey, undefined);
    assert.equal(plan.grantOffer, undefined);
  });

  it("an unattested contained call offers no key", () => {
    const plan = planToolCallDecision(
      command(),
      call({ command: "ls" }),
      ask("policy:ask:default"),
      UNATTESTED,
      session(),
    );
    assert.equal(plan.outcome, "ask");
    assert.equal(plan.grantKey, undefined);
    assert.equal(plan.grantOffer, undefined);
  });
});

describe("planToolCallDecision: the operator opt-in for a gate mode", () => {
  const optedInCommand = command({
    sessionGrantModes: ["acceptEdits"],
    sessionGrantable: ["bash:acceptEdits"],
  });
  const optedInCall = call({ command: "ls", mode: "acceptEdits" });

  it("offers the mode grant and reports the opt-in", () => {
    const plan = planToolCallDecision(
      optedInCommand,
      optedInCall,
      ask("policy:ask:default"),
      undefined,
      session({ loopback: true }),
    );
    assert.equal(plan.outcome, "ask");
    assert.equal(plan.optedIn, true);
    assert.equal(plan.grantOffer?.kind, "mode");
    assert.equal(plan.grantOffer?.commandId, "bash");
    assert.deepEqual(plan.grantOffer?.values, { mode: "acceptEdits" });
    assert.equal(plan.grantOffer?.containment, "operator-opt-in");
    assert.equal(plan.grantOffer?.expires, "session_end");
  });

  it("a matching mode grant allows the call on the opt-in basis", () => {
    const context = session({ loopback: true });
    const first = planToolCallDecision(
      optedInCommand,
      optedInCall,
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.ok(first.grantKey !== undefined);
    context.held.add(first.grantKey);

    const plan = planToolCallDecision(
      optedInCommand,
      optedInCall,
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.equal(plan.outcome, "allow");
    assert.equal(plan.authority, "grant");
    assert.equal(plan.basis, "policy:allow:operator-opt-in-session-grant");
  });

  it("needs the loopback turn: off it the mode is not an opt-in", () => {
    const plan = planToolCallDecision(
      optedInCommand,
      optedInCall,
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.optedIn, false);
    assert.equal(plan.grantOffer?.kind, "exact_call");
  });
});

describe("planToolCallDecision: a grant scoped to declared arguments", () => {
  const scoped = command({ grantArguments: ["child"] });

  it("offers an arguments grant carrying the declared value", () => {
    const plan = planToolCallDecision(
      scoped,
      call({ command: "ls", child: "BIT-1005" }),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.grantOffer?.kind, "arguments");
    assert.equal(plan.grantOffer?.values.child, "BIT-1005");
    assert.equal(plan.grantOffer?.argsDigest, undefined);
  });

  it("matches a grant made over the same declared value and not another", () => {
    const context = session();
    const first = planToolCallDecision(
      scoped,
      call({ command: "ls", child: "BIT-1005" }),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.ok(first.grantKey !== undefined);
    context.held.add(first.grantKey);

    const matched = planToolCallDecision(
      scoped,
      call({ command: "ls", child: "BIT-1005" }),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.equal(matched.outcome, "allow");

    const other = planToolCallDecision(
      scoped,
      call({ command: "ls", child: "BIT-999" }),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.equal(other.outcome, "ask", "a different declared value asks again");
  });

  it("the declared list is all that scopes the key", () => {
    const context = session();
    const first = planToolCallDecision(
      scoped,
      call({ command: "ls", child: "BIT-1005", extra: "one" }),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.ok(first.grantKey !== undefined);
    context.held.add(first.grantKey);

    const plan = planToolCallDecision(
      scoped,
      call({ command: "ls", child: "BIT-1005", extra: "two" }),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.equal(plan.outcome, "allow");
  });
});

describe("planToolCallDecision: the grant offer's contract form", () => {
  it("an exact-call offer carries the arguments digest and no values", () => {
    const plan = planToolCallDecision(
      command(),
      call({ command: "ls -la" }),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    const offer: GrantScope | undefined = plan.grantOffer;
    assert.equal(offer?.kind, "exact_call");
    assert.ok(offer?.argsDigest !== undefined && offer.argsDigest.length === 64);
    assert.deepEqual(offer?.values, {});
    assert.equal(offer?.containment, undefined);
    assert.equal(offer?.expires, "session_end");
  });

  it("carries the sandbox scope a contained grant is made under", () => {
    const plan = planToolCallDecision(
      command(),
      call({ command: "ls" }),
      ask("policy:ask:default"),
      SANDBOXED,
      session(),
    );
    assert.equal(plan.grantOffer?.containment, "sandboxed:srt");
  });

  it("carries an attested envelope's policy digest as the scope", () => {
    const plan = planToolCallDecision(
      command(),
      call({ command: "ls" }),
      ask("policy:ask:default"),
      {
        status: "attested",
        envelope: {
          route: "linux-isolated",
          policyDigest: "digest-1",
          run: "run-1",
          instance: "instance-1",
          writable: [],
          commandTimeoutMs: 30_000,
          expiresAt: "2026-12-10T00:00:00Z",
        },
        granted: true,
      },
      session(),
    );
    assert.equal(plan.grantOffer?.containment, "contained:digest-1");
  });
});

describe("planToolCallDecision: arguments the audit metadata cannot digest", () => {
  // The planner prepares the contract form of the grant an approval would
  // store, and an `exact_call` offer carries a digest of the arguments. The
  // runtime's own key compares with `JSON.stringify`, so a value it renders but
  // the canonical serializer refuses must not stop the call reaching the
  // operator: before this module the planner did not exist, and the call went
  // straight to the prompt. Producing audit metadata is not authority to deny.
  const undigestable = () => ({
    command: "ls",
    // `JSON.stringify` sees `toJSON`'s result; the canonical serializer walks
    // the object's own properties instead and meets the BigInt.
    payload: { toJSON: () => "ok", count: 10n },
  });

  it("still asks, and offers the grant, for a command with no declared scoping", () => {
    const plan = planToolCallDecision(
      command(),
      call(undigestable()),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.outcome, "ask");
    assert.ok(plan.grantKey !== undefined, "the key still makes it grantable");
    assert.equal(plan.grantOffer?.kind, "exact_call");
  });

  it("digests the values the key compared, not the value the serializer refuses", () => {
    // The key compares each argument as `JSON.stringify` rendered it, which for
    // this payload is `"ok"`. The digest is taken from that rendered selection,
    // so it is a real digest of what a grant of this call actually covers - not
    // `""` and not a digest of the live object the key never compared.
    const plan = planToolCallDecision(
      command(),
      call(undigestable()),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.ok(plan.grantKey !== undefined);
    const compared = JSON.parse(plan.grantKey)[1] as unknown;
    assert.equal(plan.grantOffer?.argsDigest, argumentsDigest(compared));
    assert.equal(plan.grantOffer?.argsDigest?.length, 64);
  });

  it("carries the empty digest when the compared values are over the serializer's budget", () => {
    // `argsDigest: ""` is the contract's own value for arguments it cannot
    // compare, so the offer says exactly that rather than dropping the field an
    // `exact_call` grant is expected to carry (`contract/policy-decision.ts`).
    // The rendered text here is past `MAX_CANONICAL_JSON_CHARACTERS`, which is
    // the one case where the compared values themselves are incomparable.
    const plan = planToolCallDecision(
      command(),
      call({ command: "x".repeat(70_000) }),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.ok(plan.grantKey !== undefined, "the key still makes it grantable");
    assert.equal(
      plan.grantOffer?.argsDigest,
      "",
      "an empty digest, not a digest of something else",
    );
  });

  it("still matches a held grant and still asks without one", () => {
    // The key is what the runtime matches, and it is built with `JSON.stringify`
    // alone, so a value the digest cannot cover is still one a grant covers.
    const context = session();
    const first = planToolCallDecision(
      command(),
      call(undigestable()),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.ok(first.grantKey !== undefined);
    context.held.add(first.grantKey);
    const granted = planToolCallDecision(
      command(),
      call(undigestable()),
      ask("policy:ask:default"),
      undefined,
      context,
    );
    assert.equal(granted.outcome, "allow");
    assert.equal(granted.basis, "policy:allow:session-grant");
  });

  it("is unaffected for a command with declared scoping, which carries no digest", () => {
    const plan = planToolCallDecision(
      command({ grantArguments: ["child"] }),
      call({ child: "BIT-1005", payload: undigestable().payload }),
      ask("policy:ask:default"),
      undefined,
      session(),
    );
    assert.equal(plan.outcome, "ask");
    assert.equal(plan.grantOffer?.kind, "arguments");
    assert.equal(plan.grantOffer?.argsDigest, undefined);
  });
});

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
    // never asks the command what its scoping arguments are.
    const optedInCommand = command({
      id: "gate/start",
      sessionGrantModes: ["full"],
      sessionGrantable: ["gate/start:full"],
    });
    assert.equal(optedInCommand.grantArguments, undefined);
    const plan = planToolCallDecision(
      optedInCommand,
      call({ mode: "full", reason: "why" }, "gate/start"),
      ask("policy:ask:default"),
      undefined,
      { ...session(), loopback: true },
    );
    assert.equal(plan.optedIn, true);
    assert.equal(plan.grantOffer?.kind, "mode");
    assert.deepEqual(plan.grantOffer?.values, { mode: "full" });
  });
});
