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
-- pass over one hook point. One enum value, no new table: a table is a
-- projection of this log.
--
-- What this migration enforces is that a row of this type exists at all: the
-- enum value, and nothing else. Every `events` column the table already
-- requires stays required, `resource` among them, so a row that cannot say
-- where a gate was asked is refused. `content` is not one of those columns: it
-- stays nullable here, and only the builder requires it, at compile time, so a
-- caller that gets past the type and omits it stores a row with no evaluation
-- record. The column and payload conventions below are not checked here or by
-- the store. They are what a producer owes, and a caller that breaks one gets a
-- row the log keeps.
--
-- By convention the typed columns carry what a reader queries without parsing
-- `content`: the hook point as `resource` (`pre_turn` or `post_tool`), the
-- backend as `provider` and `api`, the model that answered as `model_id`, and
-- on success the token and cost figures and the duration, with those figures
-- NULL on a failure beside the classified error in `provider_error_class`.
-- `content` holds the compact evaluation record: by convention the mode, the
-- hook point, a content-addressed version per question, the state packet's
-- digest and size, and the answers, or the error class instead of answers -
-- never a raw prompt, a transcript or an unredacted tool result.
--
-- `content` may also carry an optional `decisionId`, by convention the
-- `requestId` of the `policy_decision` event the gate judged. A `pre_turn` or
-- `post_tool` evaluation judges a turn rather than a particular permission
-- request, so a producer leaves the link out of one; there is no reference and
-- no check that the link resolves, and the field is optional JSON, not a
-- column that is always set.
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
