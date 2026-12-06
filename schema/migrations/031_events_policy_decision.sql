-- DYFJ - Record a permission decision on the event log.
--
-- Workbench decides whether an operation may run in three places: a native
-- tool call, a tool call bridged from Codex, and an ACP permission request
-- from an external agent. Only the outcome of those decisions is recorded
-- today, differently per path, so the paths cannot be compared with each
-- other and no row says what was asked, what decided it, or whether the
-- operator was asked and what they answered.
--
-- This adds the event type that records one decision in one shape, whichever
-- path made it. The `content` column carries the decision record itself (the
-- request, the result and the resolution); the typed columns carry the parts a
-- reader queries without parsing content: the resource, the final basis, the
-- verdict, the tool name and call id, and, for an agent-permission request, the
-- runner evidence. No new table: a table is a projection of this log.
--
-- The 16 KiB a `content` value is held to is the projection helper's
-- (prototype/src/tools/policy-decision.ts), not a column bound: the helper
-- serializes either the whole record or a copy whose `request.scope` is
-- cleared, keeps whichever fits, and refuses a record neither fits.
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
