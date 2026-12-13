# ADR-0002: One decision contract for Workbench permissions

- Status: accepted (2026-11-29)
- Implementation: partial. This record fixes the contract and its record
  shape. `prototype/src/contract/policy-decision.ts` declares the types,
  `prototype/src/tools/policy-decision.ts` the deterministic mappings onto them
  and the projection of a finished record onto a `policy_decision` event row,
  and the schema has that event type
  (`schema/migrations/031_events_policy_decision.sql`, folded into the current
  baseline). Nothing builds a request, a result or a record yet, so no decision
  is recorded. Two pieces of this work have a caller today, and neither builds a
  record. `terminalAcpToolKind` is an existing display helper that moved into
  the mappings module and kept the caller it already had in
  `server/rpc/approval.ts`, which labels that module's approval prompt.
  `planToolCallDecision` (`prototype/src/tools/decide-tool-call.ts`) plans a
  tool call's pre-approval outcome - the grant lookup, its key, and the contract
  form of the grant an approval would offer - and `invoke.ts` acts on it. Every
  call the policy decided and that reached the planner carries a plan: a known
  command whose verdict is `allow`, `ask` or `deny`, and a denial's plan stands
  on the policy's own verdict with nothing else read for it. A pre-flight check
  still runs before the plan on an `allow` or `ask`, so a failed pre-check and an
  unknown command return before the planner runs at all and carry no plan, as
  they did when the computation sat inline. It writes nothing, and leaves the
  operator's answer and the final basis to the approval path. The rest lands in
  later changes.
- Tracker: BIT-1001

## Context

Workbench decides whether an operation may run in three places, and they are
not alike.

1. **Native tool calls.** The model calls a tool in the native loop. The
   command's declared permission envelope and the operator posture are read by
   `evaluateCommandPolicy` (`prototype/src/tools/policy.ts`), which returns
   `allow`, `ask` or `deny`. Arguments are validated there but never read as
   justification: the verdict is on call shape.
2. **Bridged tool calls.** Codex calls a Workbench tool through the Workbench
   tool bridge. These calls share the native rulebook and the native approval
   path, including session grants.
3. **ACP permission requests.** An external agent asks for permission over the
   ACP protocol. There is no rulebook for these: the decision is "is an
   approver attached to answer", and nothing else.

The outcome of a decision is recorded today, differently per path. A native or
bridged tool call records a final `authz_basis` in that call's event, and those
two paths share one rulebook and one basis vocabulary. An ACP permission
request records an `agent_permission` event carrying its verdict and whether an
operator or the policy answered. What no path records is one shape for all
three: the initial policy basis, what was asked, and the resolution, together
in a record the paths can be compared in. The ask basis can survive as free
text in `tool_call` content, except when a command provides its own event
content; `authz_basis` keeps the final basis.
A final basis alone also does not prove an operator answered, because a
policy-denied or unavailable approval can carry the same final basis. Nor does
any path record what a grant covered, so decisions from the three paths cannot
be compared with each other.

## Decision

Workbench adopts one decision contract for all three paths, and records every
decision in one shape.

1. **One decision function per decision point, one record shape for all of
   them.** Each path produces an `OperationRequest` and a `DecisionResult`, and
   every decision is written as one `policy_decision` event. The request says
   what was asked: the actor and its route, the normalized operation effects and
   who declared them, the target resource, a digest of the arguments, and the
   declared scoping values. The result says what was decided: the
   outcome, whether a rule, a grant or the fall-through default decided it, the
   basis string, a fixed reason when the outcome is `deny`, and the grant on
   offer when a prompt may create one. What happened afterwards is the same
   event's resolution field: `none`, an operator or policy answer, or a
   cancellation.
2. **A strangler, not a rewrite.** `evaluateCommandPolicy` remains the rulebook
   for tool calls. The new code wraps it, converts its verdict into the
   contract, and moves the session-grant lookup next to it. Every existing
   `authz_basis` string is kept byte for byte, because the runtime receipt and
   the recorded event history key on them.
3. **Rules decide. Arguments can loosen a decision only through a grant the
   operator made, and rules over arguments may only tighten.** A command may
   declare up to four identifier-shaped arguments that scope an operator's
   session grant, such as the issue an MCP write tool acts on. A grant made with
   them covers later calls in the same session whose declared values match
   exactly. A scoping argument never makes a call allowed by itself, and a rule
   that reads an argument may only tighten a decision, never loosen it, except
   for the read-only `bash` allowlist already declared in README Section 1,
   which reads the `command` to skip a prompt and fails closed.
   `dispatch/send`'s `child` argument is the first such declaration; configured
   MCP write tools may declare their own. (The four-argument cap and the
   identifier check on a declared list are requirements on a declaration
   validation that does not exist yet: what exists today is `grantArguments` on
   a command definition, which nothing caps.)
4. **A model never clears a flag.** A model-based classifier may add a prompt,
   or label an operation whose effect is unknown so the operator sees that. It
   may never turn `ask` or `deny` into `allow`. The deterministic read-only
   `bash` allowlist above is a rule; this principle governs model-based
   classifiers.
5. **Raw arguments never enter the contract or the record.** The record carries
   a digest of the arguments and the values of the declared scoping
   arguments only, and each of those values must match an identifier pattern. A
   value that does not match makes the call not grantable rather than trusted.
6. **Grants live in memory for one session and never reach a child session.**
   This is unchanged from today. The record says a grant was made; replaying
   the log does not restore one. Existing exact-call grants remain available
   for eligible commands without declared scoping arguments; their scope covers
   all arguments.

Asks keep surfacing through the surfaces that already exist: the approval RPC,
the REPL prompt and parked approvals. The contract adds no new place to answer
one. ACP permission requests gain no session grants until the records show
repeated identical asks, because nothing yet justifies one.

## Alternatives considered

**Give ACP permission requests their own rulebook.** An evaluator beside the
tool-call one, reading the agent's declared tool kind. Declined: it would be a
second policy surface to keep correct, and the decision it would make is the
same three-way outcome under a different name. The declared kind is a hint from
the external agent, so it can raise a prompt but not lower one.

**Record the raw arguments alongside the decision.** It would make the log
readable without the call. Declined: file bodies, comment text and command
lines would be copied into each decision record, and the record would become
a new place policy could accidentally read arguments from. A digest plus declared scoping values
answers the questions the record exists for.

**Let a model-based classifier auto-approve the calls it is confident about.**
That is the cheap way to cut prompts. Declined: the prompt is the only place a
person can disagree, and a model that removes it also removes the disagreement.
A model-based classifier's confident `allow` therefore becomes at most a
narrower prompt.

**Expire session grants on a clock.** Declined for v1. A grant that ends at
session end is already bounded by the session; a timer adds a way to be
surprised by a prompt mid-work without reducing what a grant can reach.

**Put the policy broker in a standalone daemon.** Deferred. The broker is the
runtime-owned boundary that holds MCP credentials and decides what a configured
MCP tool may do; it runs in process. A standalone daemon waits for a client
outside Workbench, and there is no such client yet. Renewing an upstream MCP
server's credentials is deferred with it, until an observed 401 shows a renewal
is actually needed.

## Consequences

- One `policy_decision` event per decision, for every path, including decisions
  that never asked anyone. The log therefore grows by one event per tool call,
  not only per prompt.
- The decision record is additive to the outcome already recorded: the same
  call's `tool_call` event keeps its `authz_basis`, and the new event repeats it
  as the final basis, preserving the value consumed by existing readers of
  `tool_call.authz_basis`.
- Session grants stay in memory for one session. They are not reconstructible
  from the log, and a dispatched child never inherits them.
- A model-based classifier can tighten an outcome, add a prompt or label an
  unknown effect. Making a call run without a prompt stays an operator act,
  either by posture and configured effect or by an explicit grant.
- Session grants cover declared scoping values exactly. A later call with a
  different scoped value is not covered by that grant and falls back to policy.
- MCP tool annotations that contradict the configured effect produce a boot
  warning rather than a refusal: the configured effect decides, and the warning
  tells the operator the tool's own claim disagrees.
- Authority is classified only from the basis a decision started from.
  `authorityForBasis` maps the bases that decide an outcome first and returns
  nothing for any other: it never classifies an operator's answer
  (`policy:deny:approval-denied`, the `policy:allow:operator-approved*` family)
  as a rule decision, and a basis added later without a mapping entry fails to
  classify instead of silently reading as one. A builder that gets nothing back
  classifies that basis itself.
- A stored record is held to 16 KiB by the projection helper, not by the
  `content` column's type. The helper returns the whole canonical JSON, and past
  that limit retries with `request.scope` empty and every other field kept, so a
  grant copy the record offered or made survives. A fitted copy still over the
  limit throws with its byte count, and so does a whole record the shared
  canonical serializer refuses, having no measured size to fit; nothing is
  truncated. Its `content` is the record's canonical JSON, so equal records
  store equal content, which says nothing about row identity (the event's id and
  typed columns). The projection checks that fit and no other requirement of
  this record: the ordered effect list, a real arguments digest, fixed deny text,
  an identifier-shaped scoping value and a final basis equal to the same call's
  `tool_call.authz_basis` are obligations on the producer that builds one.
- The shape is versioned. A change to the record that a stored record could not
  be read under bumps the version, so a reader can identify the shape of a stored
  record.
