// Tests for the decision contract's types (`contract/policy-decision.ts`).
//
// The shapes are types, so the coverage is a typecheck: the negative pins below
// fail `typecheck.tsc` if a variant is loosened (a deny without a reason, a
// grant offered on an allow), and the positive pins fail it if a valid variant
// stops assigning. The `it` blocks assert the same rules at run time on
// representative records, so a reader sees the intent where the tests run.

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
  basis: "policy:deny:approval-denied",
  reason: "the operator denied the call",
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
    assert.deepEqual(askResult.grantOffer, grant);
    // The offer field exists on `ask` alone. A conditional type cannot show
    // that a literal carrying one is rejected (excess-property checks apply to
    // object literals, not to assignability), so the key sets state it.
    expectType<"grantOffer" extends keyof AskResult ? true : false>();
    expectType<"grantOffer" extends keyof AllowResult ? false : true>();
    expectType<"grantOffer" extends keyof DenyResult ? false : true>();
  });

  it("leaves a reason optional except on deny", () => {
    // A reason is allowed on any outcome; only deny requires it.
    expectType<Assignable<
      { requestId: string; outcome: "allow"; authority: "rule"; basis: string },
      DecisionResult
    > extends true ? true : false>();
    expectType<Assignable<
      { requestId: string; outcome: "ask"; authority: "rule"; basis: string },
      DecisionResult
    > extends true ? true : false>();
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
    expectType<DenyResult["reason"] extends string ? true : false>();
    expectType<AskResult["grantOffer"] extends GrantScope | undefined ? true : false>();
  });

  it("records a result on the record alongside its request and resolution", () => {
    const record = {
      version: 1,
      request: { version: 1 } as OperationRequest,
      result: denyResult,
      resolution: { kind: "answered", verdict: "denied", answeredBy: "operator" },
      finalOutcome: "deny",
      finalBasis: denyResult.basis,
      durationMs: 12,
    } satisfies DecisionRecord;
    assert.equal(record.result.outcome, "deny");
    assert.equal(record.finalBasis, "policy:deny:approval-denied");
  });
});
