-- DYFJ - Record one shadow decision-gate evaluation on the event log.
--
-- A decision gate asks a fast, non-generative model a fixed set of typed
-- questions about a turn - whether it needs a frontier model, whether the spec
-- is missing, how far a change reaches - and gets calibrated numbers back. In
-- shadow mode the answers are recorded and change nothing, so thresholds can be
-- calibrated against real session receipts before any answer is allowed to
-- route a turn.
--
-- This adds the event type that records one evaluation, which is one forward
-- pass over one hook point. The typed columns carry what a reader queries
-- without parsing `content`: the hook point as `resource` (`pre_turn` or
-- `post_tool`), the backend as `provider` and `api`, the model that answered as
-- `model_id`, and on success the token and cost figures and the duration. On
-- failure those figures are NULL and `provider_error_class` carries the
-- classified error. `content` carries the compact evaluation record: the mode,
-- the hook point, a content-addressed version per question, the state packet's
-- digest and size, and the answers, or the error class instead of answers.
-- `content` never holds a raw prompt, a transcript or an unredacted tool
-- result. One enum value, no new table: a table is a projection of this log.
--
-- `decision_evaluated.content` may carry an optional `decisionId`: the
-- `requestId` of the `policy_decision` event the gate judged. It is absent for
-- a `pre_turn` or `post_tool` evaluation, which judges a turn rather than a
-- particular permission request, so the field is a link a producer adds and not
-- a column that is always set.
--
-- The ENUM list is copied from 031_events_policy_decision.sql, the newest
-- migration that alters `events.event_type`, and `'decision_evaluated'` is
-- appended. Copying an older list would drop `policy_decision`.
--
-- Nothing writes one yet; the engine hooks that evaluate a gate land
-- separately.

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
    'policy_decision',
    'decision_evaluated'
  ) NOT NULL;
