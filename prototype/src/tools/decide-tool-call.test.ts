// Tests for the tool-call decision planner (`decide-tool-call.ts`): one
// function that turns a command's policy verdict plus the session's grants into
// the plan the rest of `invoke.ts` acts on. The plan is not a record yet, so
// these tests read the fields a caller reads: the outcome, what decided it, the
// basis string, the grant key the prompt would offer, and the contract form of
// that offer.
//
// This file covers the decision itself. The evidence prepared beside it is in
// `decide-tool-call-evidence.test.ts`, and the stateful inputs it must read
// only once are in `decide-tool-call-once.test.ts`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { GrantScope } from "../contract/policy-decision.ts";
import {
  allow,
  ask,
  call,
  command,
  deny,
  SANDBOXED,
  session,
  UNATTESTED,
} from "../../testing/builders/tool-call.ts";
import { UNSANDBOXED_ASK_BASIS } from "./policy.ts";
import { planToolCallDecision } from "./decide-tool-call.ts";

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
    // Both faces of the read are watched: the registry itself (a stray `has()`
    // against an empty registry would leave the fields looking the same), and
    // the context's `sessionGrants` property, so an eager read of the registry
    // followed by no lookup cannot pass.
    const consulted: string[] = [];
    const registryReads: string[] = [];
    const held = {
      has: (key: string) => {
        consulted.push(key);
        return false;
      },
      add: (key: string) => void consulted.push(key),
    };
    const context = {
      get sessionGrants() {
        registryReads.push("read");
        return held;
      },
    };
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
    assert.equal(plan.grantRegistry, undefined);
    assert.deepEqual(consulted, [], "the registry is never queried");
    assert.deepEqual(registryReads, [], "nor is the property read at all");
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
