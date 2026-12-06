-- DYFJ - Record a permission decision on the event log.
--
-- Workbench decides whether an operation may run in three places: a native
-- tool call, a tool call bridged from Codex, and an ACP permission request from
-- an external agent. Each records its own outcome, so no row holds a common
-- decision record: what was asked, what decided it, and whether the operator
-- was asked and what they answered. The existing `approval_parked` and
-- `approval_resolved` events are unchanged.
--
-- This adds the event type that records one decision in one shape, whichever
-- path made it. `content` carries the decision record (request, result and
-- resolution); the typed columns carry the resource, the final basis, the
-- verdict, the tool name and call id, and, for an agent-permission request, the
-- runner evidence. One enum value, no new table: a table is a projection of
-- this log.
--
-- The 16 KiB limit on a `content` value belongs to the projection helper
-- (prototype/src/tools/policy-decision.ts), not to the column: it returns the
-- whole canonical JSON, retries past the limit with `request.scope` empty, and
-- throws rather than truncating when the fitted copy is still over or the
-- serializer refuses the record.
--
-- Nothing writes one yet; the code that records a decision lands separately.

ALTER TABLE events
  MODIFY COLUMN event_type ENUM(
    'model_response',
    'tool_call',
    'error',
    'session_start',
    'session_end',
    'model_selected',
    'budget_summary',
    'context_compressed',
    'provider_call',
    'runner_selected',
    'agent_permission',
    'agent_response',
    'approval_parked',
    'approval_resolved',
    'dispatch_started',
    'step_budget',
    'policy_decision'
  ) NOT NULL;
