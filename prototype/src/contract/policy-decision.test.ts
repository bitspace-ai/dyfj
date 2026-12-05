// Tests for the decision contract's types (`contract/policy-decision.ts`).
//
// The shapes are types, so the coverage is a typecheck. The negative pins below
// fail `typecheck.tsc` if a variant is loosened (a deny without a reason, a
// grant offered on an allow or a deny), and the positive pins fail it if a valid
// variant stops assigning. The structural pins go through a variable on purpose:
// a value named by a variable is compared structurally, so they hold the rule
// even where an object literal's excess-property check would not. The `it`
// blocks build representative values and check their fields, so a reader sees
// what each shape holds where the tests run; no assertion at run time can check
// a type, so what the types require is pinned by `expectType` alone.
//
// Two forms pin a field's type, and the difference matters. `Assignable` is one
// way, which suffices for "this value is accepted" and cannot hold "this field
// is this type": `never` is assignable to everything, so a field narrowed to
// `never` satisfies a one-way pin and a field narrowed to `never` silently
// stops accepting the offers the contract says are there. `Identical` compares
// the two types themselves, so it holds both directions and rejects `any` in
// place of a declared type. It has one hole of its own: an optional property
// reads as `T | undefined`, so on `allow` and `deny`, whose `grantOffer` is
// declared `never`, narrowing the declaration to `undefined` still pins true.
// The exclusion there rests on the two spread pins below, which a real
// `GrantScope` fails.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  DecisionRecord,
  DecisionResult,
  GrantScope,
  OperationRequest,
} from "./policy-decision.ts";

/** `true` only when `Candidate` is assignable to `Target`. */
type Assignable<Candidate, Target> = [Candidate] extends [Target] ? true
  : false;

/**
 * `true` only when the two types are the same type, in both directions.
 *
 * The function-type comparison is what makes this exact rather than one-way:
 * two types that share an assignability direction from `never` (or through
 * `any`) do not produce the same function type, so neither hole opens.
 */
type Identical<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true
    : false;

/** Pins a type-level expectation: the declaration fails to compile when wrong. */
function expectType<Expected extends true>(): Expected | undefined {
  return undefined;
}

/** The variants a reader narrows to. */
type AllowResult = Extract<DecisionResult, { outcome: "allow" }>;
type AskResult = Extract<DecisionResult, { outcome: "ask" }>;
type DenyResult = Extract<DecisionResult, { outcome: "deny" }>;

const grant: GrantScope = {
  kind: "arguments",
  commandId: "mcp.linear.save_comment",
  values: { issueId: "BIT-928" },
  expires: "session_end",
};

const allowResult: AllowResult = {
  requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
  outcome: "allow",
  authority: "rule",
  basis: "policy:allow:read-only-local",
};

const askResult: AskResult = {
  requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
  outcome: "ask",
  authority: "default",
  basis: "policy:ask:default",
  grantOffer: grant,
};

const denyResult: DenyResult = {
  requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
  outcome: "deny",
  authority: "rule",
  // A basis a decision started from, so this fixture is a first decision and
  // not an operator's answer: `policy:deny:approval-denied` is a resolution,
  // which `authorityForBasis` deliberately does not classify, so it would pin
  // `authority: "rule"` against a basis no rule ever produced. The reason is
  // the fixed text that decision gives.
  basis: "policy:deny:unsandboxed-without-reason",
  reason: "unsandboxed: true requires a reason: say why the command cannot " +
    "run in the sandbox",
};

describe("DecisionResult", () => {
  it("keeps the wire fields on every variant", () => {
    for (const result of [allowResult, askResult, denyResult]) {
      assert.equal(typeof result.requestId, "string");
      assert.ok(["rule", "grant", "default"].includes(result.authority));
      assert.equal(typeof result.basis, "string");
    }
  });

  it("requires a reason on deny", () => {
    assert.equal(typeof denyResult.reason, "string");
    // A deny without one is not a DecisionResult: `expectType` is the pin.
    expectType<Assignable<
      { requestId: string; outcome: "deny"; authority: "rule"; basis: string },
      DecisionResult
    > extends false ? true : false>();
  });

  it("offers a grant only on ask", () => {
    // Structural assignability, through a variable: an object literal carrying
    // an excess `grantOffer` is refused by the excess-property check, but a
    // value widened through a variable is only compared structurally, so the
    // union has to exclude the field on `allow` and `deny` on its own. These
    // two pins are what hold that.
    const allowWithOffer = { ...allowResult, grantOffer: grant };
    expectType<Assignable<typeof allowWithOffer, DecisionResult> extends false ? true : false>();
    const denyWithOffer = { ...denyResult, grantOffer: grant };
    expectType<Assignable<typeof denyWithOffer, DecisionResult> extends false ? true : false>();
    assert.deepEqual(askResult.grantOffer, grant);
    // The field is declared on every variant, and only `ask` gives it a type
    // other than `never`, so reading it after the outcome is checked yields
    // the offer or nothing at all. Both pins are exact: one-way, a `never`
    // field would satisfy the `ask` pin (`never` is assignable to
    // `GrantScope | undefined`) and the exclusion above could be bought by
    // narrowing the field to nothing instead of excluding it.
    expectType<Identical<AskResult["grantOffer"], GrantScope | undefined>>();
    expectType<Identical<AllowResult["grantOffer"], undefined>>();
    expectType<Identical<DenyResult["grantOffer"], undefined>>();
  });

  it("leaves a reason optional except on deny", () => {
    // `allow` and `ask` do not require a reason. These two pins carry the
    // reason omitted on purpose: were either variant to require one, an object
    // without it stops assigning.
    expectType<Assignable<
      { requestId: string; outcome: "allow"; authority: "rule"; basis: string },
      DecisionResult
    > extends true ? true : false>();
    expectType<Assignable<
      { requestId: string; outcome: "ask"; authority: "rule"; basis: string },
      DecisionResult
    > extends true ? true : false>();
    // They still *accept* one. Without these pins the test would pass with
    // `reason` removed from `allow` and `ask` altogether, which is the opposite
    // of optional.
    expectType<Assignable<
      {
        requestId: string;
        outcome: "allow";
        authority: "rule";
        basis: string;
        reason: string;
      },
      DecisionResult
    > extends true ? true : false>();
    expectType<Assignable<
      {
        requestId: string;
        outcome: "ask";
        authority: "rule";
        basis: string;
        reason: string;
      },
      DecisionResult
    > extends true ? true : false>();
    // `deny` requires one; the omitted-reason pin for it is in "requires a
    // reason on deny" above, and this one is the reason it must still accept.
    expectType<Assignable<
      {
        requestId: string;
        outcome: "deny";
        authority: "rule";
        basis: string;
        reason: string;
      },
      DecisionResult
    > extends true ? true : false>();
  });

  it("narrows to the variant a reader expects", () => {
    // Exact, not one-way: `never` and `undefined` alone are both assignable to
    // the wider type, so a one-way pin stays true after the field is narrowed
    // to nothing a caller could read. `reason` must hold a string, and a grant
    // on `ask` must hold a `GrantScope` (the optional field reads as
    // `GrantScope | undefined`).
    expectType<Identical<DenyResult["reason"], string>>();
    expectType<Identical<AskResult["grantOffer"], GrantScope | undefined>>();
  });

  it("records an operator's answer resolving the initial ask", () => {
    // One ask, answered by the operator, denied: the result is the initial ask
    // (its basis says the fall-through default asked), the resolution is the
    // answer, and the record's final basis is the denial's, which is a
    // different string from the one the ask carried.
    const request: OperationRequest = {
      version: 1,
      requestId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U4",
      point: "tool_call",
      callId: "call-1",
      actor: {
        principalId: "dyfj-agent",
        principalType: "agent",
        sessionId: "01JDQ4M3Z6Y7N8P9Q0R1S2T3U5",
        route: "native",
        loopback: false,
        posture: "operator",
      },
      effects: ["write.external"],
      effectsSource: "command_declared",
      target: {
        resource: "command:mcp.linear.save_comment",
        commandId: "mcp.linear.save_comment",
        server: "linear",
        tool: "save_comment",
      },
      argsDigest: "9f2c1e6b0d4a7c358e1d0b6a4f2c9e813d5a7b0c4e6f80912a3b4c5d6e7f8091",
      scope: { issueId: "BIT-928" },
    };
    const record: DecisionRecord = {
      version: 1,
      request,
      result: askResult,
      resolution: {
        kind: "answered",
        verdict: "denied",
        answeredBy: "operator",
      },
      finalOutcome: "deny",
      finalBasis: "policy:deny:approval-denied",
      durationMs: 12,
    };
    assert.equal(record.result.basis, "policy:ask:default");
    assert.notEqual(record.finalBasis, record.result.basis);
    assert.equal(record.resolution.kind, "answered");
    assert.equal(record.finalOutcome, "deny");
  });
});
