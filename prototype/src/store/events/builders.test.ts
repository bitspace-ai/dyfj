import assert from "node:assert/strict";
import { test } from "node:test";
import { EVENT_TYPE_VALUES, type EventType } from "../generated/rows.ts";
import {
  EVENT_BUILDERS,
  type EventFields,
  modelSelectedEvent,
  policyDecisionEvent,
  sessionStartEvent,
  toolCallEvent,
} from "./builders.ts";

const base: EventFields = {
  event_id: "EV1",
  session_id: "S1",
  trace_id: "trace",
  span_id: "span",
  principal_id: "operator",
  principal_type: "human",
  action: "start",
  resource: "workbench_session",
  authz_basis: "test",
};

test("every event type has exactly one builder", () => {
  assert.deepStrictEqual(
    Object.keys(EVENT_BUILDERS).sort(),
    [...EVENT_TYPE_VALUES].sort(),
  );
});

test("each builder sets its own event_type", () => {
  for (const eventType of EVENT_TYPE_VALUES) {
    const build = EVENT_BUILDERS[eventType] as unknown as (
      fields: EventFields,
    ) => { event_type: EventType };
    const built = build({
      ...base,
      content: "c",
      model_id: "m",
      provider_call_order: 1,
      provider_call_purpose: "initial",
      tool_name: "t",
      tool_call_id: "tc",
      runner_kind: "external_agent",
      runner_profile: "fixture",
      permission_verdict: "approved",
    });
    assert.deepStrictEqual(built.event_type, eventType);
  }
});

test("a builder writes exactly the fields it was given, nulls included", () => {
  const fields = {
    ...base,
    parent_span_id: null,
    content: "prompt",
    duration_ms: undefined,
  };
  assert.deepStrictEqual(sessionStartEvent(fields), {
    ...fields,
    event_type: "session_start",
  });
});

test("a builder's event_type wins over a stray one in the fields", () => {
  // Not a fresh literal, so the stray column passes the compile-time check.
  const stray = { ...base, event_type: "error", content: "{}" };
  assert.deepStrictEqual(
    modelSelectedEvent(stray).event_type,
    "model_selected",
  );
  assert.deepStrictEqual(
    toolCallEvent({ ...base, tool_name: "read_file", tool_call_id: "c1" })
      .event_type,
    "tool_call",
  );
});

test("policyDecisionEvent sets event_type = policy_decision", () => {
  const built = policyDecisionEvent({
    ...base,
    content: "{}",
    resource: "command:mcp.linear.save_comment",
    authz_basis: "policy:ask:default",
  });
  assert.deepStrictEqual(built.event_type, "policy_decision");
  assert.deepStrictEqual(built.resource, "command:mcp.linear.save_comment");
  assert.deepStrictEqual(built.content, "{}");
});

/** `true` only when `Candidate` is assignable to `Target`. */
type Assignable<Candidate, Target> = [Candidate] extends [Target] ? true
  : false;

/** Pins a type-level expectation: the declaration fails to compile when wrong. */
function expectType<Expected extends true>(): void {}

test("policyDecisionEvent refuses fields with no content", () => {
  // A decision record is its own evidence: an event row without the record
  // says a decision was made and nothing about what it was. The fields type is
  // what refuses it, so the check is a type pin, in the form
  // `contract/policy-decision.test.ts` already uses: `base` plus every other
  // required column, and no `content`, must not be assignable to the builder's
  // parameter. The declaration below fails `typecheck.tsc` the moment `content`
  // stops being required, and there is nothing to assert at run time, since a
  // type cannot be checked there.
  const withoutContent = {
    ...base,
    resource: "acp:execute",
    authz_basis: "policy:ask:default",
  };
  expectType<
    Assignable<
      typeof withoutContent,
      Parameters<typeof policyDecisionEvent>[0]
    > extends false ? true : false
  >();
});
