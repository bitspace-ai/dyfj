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
  type TypedEventInsert,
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

test("policyDecisionEvent refuses fields with no content", () => {
  // A decision record is its own evidence: an event row without the record
  // says a decision was made and nothing about what it was. The fields type is
  // what refuses it, so the check is a typecheck: the `@ts-expect-error` below
  // fails `typecheck.tsc` the moment `content` stops being required.
  const withoutContent = {
    ...base,
    resource: "acp:execute",
  };
  // @ts-expect-error - `content` is required on a policy_decision event.
  const built: TypedEventInsert<"policy_decision"> = policyDecisionEvent(withoutContent);
  // Only reached if the pin above stops holding: the type is what refuses it.
  assert.deepStrictEqual(built.event_type, "policy_decision");
});
