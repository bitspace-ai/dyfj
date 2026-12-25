import assert from "node:assert/strict";
import { test } from "node:test";
import { toApprovalVerdict } from "./approval.ts";

test("toApprovalVerdict approves only an explicit approve", () => {
  // A parsed answer is a person's, so it carries `source: "operator"`.
  assert.deepStrictEqual(toApprovalVerdict({ decision: "approve" }), {
    decision: "approve",
    source: "operator",
  });
  assert.deepStrictEqual(
    toApprovalVerdict({ decision: "deny", reason: "no" }),
    {
      decision: "deny",
      reason: "no",
      source: "operator",
    },
  );
  for (const response of [undefined, null, "approve", { decision: "yes" }]) {
    assert.deepStrictEqual(toApprovalVerdict(response), {
      decision: "deny",
      reason: "operator denied the tool call",
      source: "operator",
    });
  }
});

test("toApprovalVerdict carries a session scope only on an approval", () => {
  assert.deepStrictEqual(
    toApprovalVerdict({ decision: "approve", scope: "session" }),
    { decision: "approve", scope: "session", source: "operator" },
  );
  for (const scope of ["forever", "SESSION", 1, null, { session: true }]) {
    assert.deepStrictEqual(toApprovalVerdict({ decision: "approve", scope }), {
      decision: "approve",
      source: "operator",
    });
  }
  assert.deepStrictEqual(
    toApprovalVerdict({
      decision: "approve",
      scope: "session",
      grantDescriptionDisplayed: true,
    }),
    {
      decision: "approve",
      scope: "session",
      grantDescriptionDisplayed: true,
      source: "operator",
    },
  );
  // Non-boolean true or single-use approve never sets grantDescriptionDisplayed.
  assert.deepStrictEqual(
    toApprovalVerdict({
      decision: "approve",
      scope: "session",
      grantDescriptionDisplayed: "true",
    }),
    { decision: "approve", scope: "session", source: "operator" },
  );
  assert.deepStrictEqual(
    toApprovalVerdict({
      decision: "approve",
      grantDescriptionDisplayed: true,
    }),
    { decision: "approve", source: "operator" },
  );
  assert.deepStrictEqual(
    toApprovalVerdict({ decision: "deny", scope: "session" }),
    {
      decision: "deny",
      reason: "operator denied the tool call",
      source: "operator",
    },
  );
});
