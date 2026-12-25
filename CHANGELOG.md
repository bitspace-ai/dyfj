# Changelog

Notable changes to DYFJ. Format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

DYFJ is an actively developed prototype with no release tags yet, so entries are
dated rather than versioned. Document-level revisions of the operating-context
README are tracked separately in its Revision history section.

## [Unreleased]

### Added

- **Session-grantable `sandbox: "loopback-pty"` mode on `bash` (BIT-1112).**
  On macOS when `srt` is active and exposes `updateConfig`, `bash` advertises
  and accepts `sandbox: "loopback-pty"` to run a command inside Seatbelt with
  `network.allowLocalBinding: true` and `allowPty: true` while keeping
  filesystem write/read limits, credential `deny_read`, non-loopback outbound
  domain allowlists, and Unix socket blocks enforced (loopback TCP reaches
  `localhost`/`127.0.0.1` ports on the host). `srt-sandbox.ts` serializes
  `wrapWithSandbox` per `SrtLibrary` around the temporary `updateConfig`
  toggle, observes timeout and any caller-supplied `AbortSignal` while queued,
  restores the initialized config for that library after each wrap, and poisons
  the library lock fail-closed if restoration throws or if an abort/timeout
  leaves an active wrap unresolved. Calls using `sandbox: "loopback-pty"` fail
  closed off loopback, on unsupported platforms/backends, when the sandbox is
  unattested, or when combined with `unsandboxed: true`, and otherwise ask on
  loopback when no prior session grant matches. Under the `operator` posture
  with session grants active, `s` records an in-memory per-session grant keyed
  by `["bash", { "sandbox": "loopback-pty" }, "sandboxed:<backend>"]` (isolated
  per session id) only when the client confirms displaying `grantDescription`
  (`grantDescriptionDisplayed: true`); older clients without that confirmation
  authorize only the single call. Under `strict`, `s` stays exact-command
  scoped; valid `unsandboxed: true` calls reaching approval remain
  non-grantable and ask on loopback each time. Both REPLs render optional
  `grantDescription` text on ordinary grantable prompts and display complete
  `loopback-pty` commands without truncation.
- **Optional bearer authentication for local oMLX (BIT-1114).** Declared
  `OMLX_API_KEY` as an engine secret pointer (resolvable via
  `[secrets.pointers]` in `~/.dyfj/config.toml` or the environment) and added
  `openAILocalProviderKeyContracts` in the OpenAI-compatible adapter mapping
  `"omlx"` to `OMLX_API_KEY` on parsed hostnames `localhost` and `127.0.0.1`
  with effective port `8000`. When `OMLX_API_KEY` is non-empty after trimming,
  turns for rows with `provider: "omlx"` require the trimmed key to contain
  only printable ASCII characters without whitespace (throwing a value-free
  error otherwise), require an `http:` base URL targeting `localhost:8000` or
  `127.0.0.1:8000` with no `@` in the authority and no `?` or `#` delimiters
  (failing closed with `WorkbenchLocalProviderBaseUrlError` otherwise), and
  send `Authorization: Bearer <trimmed>`. When unset or blank after trimming,
  no `Authorization` header is sent. Rows with other local providers (`mlx-lm`,
  `ollama`, `llama-cpp`) do not read `OMLX_API_KEY`.
- **Approve a single SSH branch push (BIT-1091).** Native and bridged
  loopback turns can use `remote_git` to push the checked-out branch at
  its exact HEAD to the same branch name. Each push approval covers one remote,
  SSH endpoint, branch and commit. The tool refuses force and any push
  whose destination or default branch it cannot verify. It refuses `main`,
  `master` and the default branch identified by the live lookup, ignoring
  ASCII case.
  It runs independently of publish tickets and does not open pull requests.
- **Host-side bounded remote git (BIT-1078).** A new `remote_git` tool runs
  `ls-remote` and `fetch` over an SSH remote on the host, outside Codex's
  sandbox and isolated runner `HOME`, so a native or bridged ACP turn can check
  or refresh a remote without forwarding `SSH_AUTH_SOCK` into Codex. Arguments
  are typed: a configured remote name and, for `ls-remote`, ref patterns —
  never flags, a URL or a refspec. Only SSH remotes are reached: the remote's
  URL is read from the repository's shared config file, must be an SSH URL, and
  is refused if Git reports a `url.*.insteadOf` rewrite at resolution time.
  The child allows only SSH (`GIT_ALLOW_PROTOCOL=ssh`, `protocol.allow=never`,
  `protocol.ssh.allow=always`). `fetch` passes an explicit refspec
  `+refs/heads/*:refs/remotes/<remote>/*` with `--refmap=`, `--no-tags`,
  `--no-prune-tags`, `--no-recurse-submodules`, `--no-write-fetch-head` and
  `--no-auto-gc`. It ignores configured fetch mappings and prunes only when
  the call passes `prune: true`. Every call
  verifies the anchored workspace root and trusted git layout
  (`readPublishGitLayout`), pins `core.sshCommand` to `ssh -o BatchMode=yes`,
  and passes only the shared git child environment plus the operator's
  explicitly configured SSH agent socket (`[remote_git] ssh_auth_sock` /
  `DYFJ_REMOTE_GIT_SSH_AUTH_SOCK`), after a Unix socket connection probe
  succeeds. The tool ignores ambient `SSH_AUTH_SOCK`. A missing or unresponsive
  socket fails the call with a diagnostic naming the setting. The socket
  path reaches only the `remote_git` child process tree through
  `SSH_AUTH_SOCK`. A public-key authentication denial carries a diagnostic
  naming the credential source. The tool always
  asks the operator under both postures, is never grantable for a session, and
  redacts its result in durable events; `push` is deliberately not part of
  this slice. The builtin catalog registers `remote_git` on loopback turns
  with a resolved workspace root. As with the file tools, a resolved root
  requires root anchors. The Workbench bridge offers the tool to Codex and
  names it in ACP runtime grounding when attached.
- **Shadow decision-gate engine hooks (BIT-1013).** With `[decisions]`
  enabled in shadow mode, companion turns ask built-in questions at
  `pre_turn` and `post_tool` and record outcomes as `decision_evaluated` events.
  The bounded JSON packet includes model and transcript statistics, selected
  conversation prefixes, tool metadata, and post-tool loop signals. Tool
  messages, assistant tool-call messages, and compression summaries contribute
  roles only. Evaluations record errors by class and leave routing and tool
  decisions unchanged. The backend receives turn cancellation.
- Every native and bridged tool call now writes a `policy_decision` event
  before its `tool_call` event: one record of what was asked, what decided
  it, and what the operator answered, projecting the decision contract onto
  the event columns. `invoke.ts` builds the record from the invocation's own
  finished evidence (`prototype/src/tools/tool-call-decision-record.ts`):
  the planner's plan, the approver's verdict (whose `source` now separates a
  person's answer from the fail-closed default and the unavailable-approver
  denial), and the invocation's result. An allowed call records
  `resolution: none` and a final basis equal to its `tool_call` event's
  `authz_basis`; a policy denial records the plan's outcome; an unknown
  command records `["unknown"]` effects and the unknown-command basis; a
  precheck refusal records `policy:deny:precheck`; an approval records
  `answered/approved/operator`, a session approval its `grantCreated`, and a
  denial its source. A bridged call's record carries the `acp` route and the
  turn's runner profile (set on the turn by the Codex bridge), while the
  runner columns stay ACP-permission-only. Raw arguments never enter the
  record: it carries the arguments' digest and declared scoping values only,
  a call whose arguments hold an accessor or a value the canonical serializer
  refuses records the no-digest and empty-scope forms rather than reading
  them, and an invalid-arguments denial records the fixed no-plan form
  instead of reading the rejected arguments again. The record's row files
  under the operator (`human`, `decide`) when a person answered and under
  `dyfj-workbench` (`service`, `enforce`) otherwise, and hangs under the
  tool call's span, so the pair reads as one decision. The agent loop and
  the other call sites needed no change; every caller of
  `invokeCommandWithEvent` writes the pair now.
- OpenRouter catalogs now offer the pinned DeepSeek V4.1 Flash 1214 with
  low and high reasoning effort. Fresh installs seed 1214. Upgrades retain
  1017 so saved sessions can resume on their recorded model, and initially
  inherit its activation for 1214. (BIT-1068)
- Each ACP permission verdict now produces a `policy_decision` event after
  `agent_permission`. A rule denial before asking records `none` and a NULL
  verdict. After an ask, the record distinguishes a policy denial from an
  interrupted request, including when both produce an ACP cancellation reply.
  The record includes the final outcome, the agent-declared tool
  kind and an argument digest when available. The two events are written in one
  journalled batch, so the pair is atomic: an abort before the store commits
  leaves neither, and a lost acknowledgement after its COMMIT may leave both
  even though the caller saw a rejection - never one without the other. One
  request records at most one pair: an answer that reached the record stands,
  and a cancellation after it changes only the reply to the agent. If an answer
  write fails during cancellation or after the permission window closes, the
  client retries that answer once. The retry checks for a committed pair
  using the original event IDs. Its timeout also covers those reads. If the
  retry cannot confirm persistence, the permission exchange fails.
  For a dispatched child, the record's
  actor carries the coordinator session it sits under, from the dispatch record
  or the session's recorded lineage: where it sits, not authority it may use.
  ACP option selection and grant behavior are unchanged.
- **GPT-6.3 Astra on the Codex ChatGPT subscription catalog (`BIT-1059`).**
  Migration `schema/migrations/034_models_codex_gpt63_astra.sql` and
  `schema/catalog/001_models.sql` add `codex-chatgpt/gpt-6.3-astra` (272,000
  Codex context window and Fast mode service tier observed from the live Codex
  backend on `0.177.1` and represented as `fast-speed`, with a passing live ACP
  canary on `@agentclientprotocol/codex-acp`
  `2.14.1` / `@openai/codex` `0.177.3` reporting `258,400` usable context;
  128,000 max output inferred from the GPT-6.3 Astra API model card;
  `reasoning_effort_control` enabled; zero cost columns for subscription
  billing). Existing `codex-chatgpt/*` rows (`gpt-6.2-astra`, `gpt-6.2-sol`,
  `gpt-6.1-terra`, `gpt-6-luna`) remain in the catalog unchanged and runner
  selection code is untouched; in observed testing,
  live turns were rejected on `@agentclientprotocol/codex-acp` `2.12.1` and
  `2.14.0` (`@openai/codex` `0.172.0` / `0.176.1`) and passed on `2.14.1`
  (`@openai/codex` `0.177.3`).
  Re-applying migration `034` preserves any operator `models.active = FALSE`
  flag. Source verification and caveats are recorded in
  `schema/catalog/VERIFICATION-2026-12-11.md`.

- **The `decision_evaluated` event type.** The store can persist the outcome
  of a decision gate's typed questions about a turn. The intended use is to
  calibrate thresholds against recorded answers before using them to route
  turns. The engine hooks that record evaluations landed with the shadow
  decision-gate hooks above.
  The schema change is one enum value and no new table
  (`schema/migrations/033_events_decision_evaluated.sql`, folded into
  `schema/current/001_structure.sql`; `prototype/src/store/generated/rows.ts`
  regenerated). The ENUM list is copied from `031_events_policy_decision.sql`,
  the preceding migration that altered `events.event_type`, so `policy_decision`
  survives; no existing value or order changes, and no other table.
  `decisionEvaluatedEvent` (`prototype/src/store/events/builders.ts`) requires
  `resource` and `content` and joins `EVENT_BUILDERS`.
  The migration permits `decision_evaluated` in `events.event_type`.
  The existing `resource` column is NOT NULL with no default and accepts values
  outside the configured hook names. The `content` column stays nullable.
  The typed columns are meant to carry what a reader queries without
  parsing `content`: the hook point in `resource` (`pre_turn` or `post_tool`),
  the backend in `provider` and `api`, the answering model in `model_id`, and,
  on success, the token, cost and duration figures; on failure those are meant
  to be NULL with the classified error in `provider_error_class`. `content` is
  meant to hold the compact evaluation record - the mode, the hook point, a
  content-addressed version per question, the state packet's digest and size,
  and the answers, or the error class instead of them - not a raw prompt, a
  transcript or an unredacted tool result. An optional `decisionId` in that
  `content` is meant to be the `requestId` of the `policy_decision` the gate
  judged, added where the evaluation judges one permission request and left out
  of a `pre_turn` or `post_tool` evaluation that judges a turn. The store
  conformance case round-trips both evaluation shapes - a completed one carrying
  usage, question versions and its full answer set, and a failed one carrying
  backend identity and the error class with no usage figures, neither carrying `decisionId` - in both
  `MemoryStore` and `DoltStore`, asserting each `content` comes back byte for
  byte, that the completed one's answers and their question versions read back
  by value, and that restoring an omitted `resource` lets the same row commit.
  `resource` is outside the columns
  `events.bySession` returns, so the stored hook point is pinned where it is
  durable: a `DoltStore` integration case reads the row back with one direct
  `SELECT` and asserts its `resource` is the value the evaluation wrote.

- **The `policy_decision` event type and the helper that projects a decision
  record onto its columns.** Workbench decides whether an operation may run in
  three places - a native tool call, a tool call bridged from Codex, and an ACP
  permission request - and each recorded only its own outcome, so no row held a
  common decision record. The existing `approval_parked` and `approval_resolved`
  events remain as they are.
  The schema change is one enum value and no new table
  (`schema/migrations/031_events_policy_decision.sql`, folded into
  `schema/current/001_structure.sql`; `prototype/src/store/generated/rows.ts`
  regenerated): the typed columns carry what a reader queries without parsing
  `content` (the resource, the final basis, the verdict, the tool name and call
  id, and the runner evidence on an ACP route), and `content` carries the
  record. `policyDecisionEvent` (`prototype/src/store/events/builders.ts`) joins
  `EVENT_BUILDERS` and accepts the caller's `content`: a row without the record
  would say a decision was made and nothing about what it was.
  `policyDecisionEventFields` (`prototype/src/tools/policy-decision.ts`)
  projects a finished `DecisionRecord` and a small context onto those columns.
  An operator who answered is the row's principal (`human`, `decide`); every
  other decision is `dyfj-workbench` (`service`, `enforce`). The verdict follows
  the resolution (`approved`, `denied`, `cancelled`, NULL when nobody was
  asked), and the runner columns are set on an `agent_permission` request only
  (`external_agent`, `acp`, and the caller's optional profile). `content` is the
  record's canonical JSON, so equal records store equal content whatever order
  their keys were built in; that is content equality, not row identity.
  The 16 KiB limit is the projection's, not the column's. The helper returns the
  whole canonical JSON up to 16 KiB and, when that is over, retries with
  `request.scope` empty and every other field kept, grant copies included. A
  fitted copy still over 16 KiB throws `DecisionRecordTooLargeError` carrying
  its byte count, and so does a whole record the shared canonical serializer
  refuses, where `bytes` is undefined because nothing was measured.
  Tests cover the builder's event type and a type pin that its `content` is
  required, the contract's four examples against their columns, the
  operator/policy principal split and the cancelled verdict, and the limit: a
  record that fits whole, one whose fit clears only the scope while its grant
  copies survive, one still over without it, and one the serializer refuses.

- **Workbench-hosted runtime grounding for `codex-chatgpt` ACP sessions (`BIT-1045`).**
  - Added `prototype/src/runners/acp/runtime-grounding.ts` to compose a bounded (<= 4,096 UTF-8 bytes, automatically trimmed if long names would exceed the cap), deterministic runtime grounding block from validated turn metadata only (root coordinator vs dispatched child role and the turn's actual bridged toolset: `dispatch/*` for root sessions, `gate/*`, `git`, and external MCP server prefixes whose bridged tool names match `mcp_<server>_*`, up to 16 explicit server entries; omitting unattached groups and never including raw prompts, host paths, or secrets). The grounding establishes the isolated runner `HOME` boundary (discouraging host `dyfj` CLI/socket probing and framing permission prompts, sandbox boundaries, and parked approvals as normal controls), lists attached `mcp.workbench.<tool>` tools (adding `gate_start` + `gate_wait` guidance only when both are attached and `dispatch_read` handoff guidance only when attached), and sets coordinator vs worker execution posture.
  - Wired per-session, capability-gated ACP `systemPrompt` (`append` mode, enforcing the 4,096-byte ceiling) on `session/new` (`prototype/src/acp-session-roots.ts`) and durable `session/load` (`prototype/src/runners/acp/durable-replay.ts`), sending `systemPrompt` only when a profile sets it and the adapter advertises `sessionCapabilities.systemPrompt`, and attached `buildAcpRuntimeGrounding` on `codexChatGptProfile` (`prototype/src/external-agent-runtime.ts`). Grounding delivery adds no writes to the shared runner home, leaves operator `~/.codex/AGENTS.md` and projected `home/.codex/AGENTS.md` untouched under both `[codex] operator_context = true` and `false`, and participates in `canonicalExecutionProfileDigest` (and derived `canonicalResumeDigest`) when non-empty (`prototype/src/acp-session-map.ts`).

- **Unsolicited `childSettled` notifications and reactive worker handoff in `dyfj-repl` (`BIT-1046`).**
  - Added the `childSettled` runtime event (`sessionId`, `childSessionId`, `label`, `state`: `"idle" | "failed" | "cancelled"`) to `WorkbenchRuntimeEvent` (`prototype/src/contract/runtime.ts`), emitted from `DispatchService.#attachTurnSettlement` via `prototype/src/server/dispatch-events.ts` with the dispatch entry's identifiers and terminal state only (never raw child output, error text, or workspace paths; suppressed for abandoned children or after the dispatch service closes).
  - Rendered validated one-line `childSettled` notices as runtime events in the TypeScript CLI (`prototype/src/cli/render/turn-output.ts`, pointing to `dyfj --session <id>`) and in `core/dyfj-repl` (`activity.rs` mid-turn and `link.rs` while idle at the prompt).
  - Added `/workers collect [<label>]` (`core/dyfj-repl/src/workers.rs`) to hand settled child worker(s) back to the coordinator with a deterministic structured prompt built strictly from validated labels and states, instructing the coordinator to call `dispatch/read` without manual `/workers` polling or prose nudges; bare `/workers collect` skips labels already collected in the session (cleared when a new `childSettled` notice arrives or `workers/list` shows the worker active again, and never set on failed or cancelled handoff turns), while `/workers collect <label>` re-collects a named settled worker on demand.
  - Added opt-in `/workers watch` (`core/dyfj-repl/src/watch.rs`), a wait loop running outside `rustyline` prompt ownership that answers incoming `childApprovalParked` requests inline, batches `childSettled` frames already queued together, preserves turn-tagged `childSettled` notices arriving during wake turns, and auto-wakes the coordinator up to `MAX_AUTO_WAKES` (5) total wakes per watch invocation (denying stray approvals received while waiting in the watch loop, exiting on disconnect or failed wake turn, honouring Ctrl-C during waits, fetches, approval prompts, and wake turns, and relying on the runtime's normal turn approval and budget checks).

- **Persisted bounded model reasoning (`events.thinking`) and OpenInference
  OTLP attributes (`BIT-142`).** Native provider adapters (OpenAI-compatible
  streaming and JSON `reasoning_content`/`reasoning`/`reasoning_details`,
  Gemini streaming and JSON `thought` parts, and Anthropic streaming
  `thinking_delta` and JSON plaintext `thinking` blocks without cryptographic
  signatures or `redacted_thinking`) plus ACP `agent_thought_chunk` /
  `thought_chunk` streams now capture plaintext reasoning through a shared
  UTF-8 byte-bounded accumulator (`prototype/src/kernel/bounded-text.ts`),
  capped at 60 KiB (`MAX_PERSISTED_THINKING_BYTES`) with a `\n… [truncated]`
  marker to fit inside Dolt's existing `events.thinking` (`TEXT`) column
  without a schema migration. `observedProviderCall` persists per-step
  reasoning on `provider_call.thinking` (keeping `provider_call.content`
  `NULL`), and ACP turns persist turn-level thought text on
  `agent_response.thinking`. `prototype/scripts/export-otlp.ts` and
  `prototype/scripts/otlp-mapper.ts` continue to omit `thinking` in the
  metadata-only default while emitting OpenInference metadata
  (`openinference.span.kind`, `session.id`, `llm.model_name`, `llm.provider`,
  `tool.name`, and `llm.token_count.*` on per-call `LLM` spans, or on the
  `AGENT` root only when no token-bearing `provider_call` child spans exist so
  OpenInference token rollups do not double-count); under `--include-content`
  (loopback or `--out` only), they additionally select
  `LEFT(thinking, 16385) AS thinking` and emit bounded `dyfj.thinking` (never
  into `output.value` on `LLM` spans), plus `input.value`, `output.value`, and
  `tool.parameters` (setting `input.mime_type` to `application/json` only when
  bounded tool arguments remain valid JSON).

- **The permission decision contract's types and deterministic mappings.** The
  contract every permission decision is meant to follow now exists as code, in
  two pieces. Nothing builds a decision from either yet, so no decision is
  recorded; the one function with a caller is `terminalAcpToolKind`, which moved
  into the mappings module and keeps the call it already had.
  `prototype/src/contract/policy-decision.ts` declares the JSON-serializable
  shapes: `OperationRequest` (what was asked — the actor and its route,
  normalized `OperationEffect`s, the target resource, an argument digest and
  the declared scoping values), `DecisionResult` (what decided it — the
  outcome, whether a rule, a session grant or the fall-through default decided,
  the basis string and any grant on offer; a discriminated union on `outcome`,
  so a `deny` must carry a `reason` string and no defined value is assignable to
  `grantOffer` on `allow` and `deny`, whether the value reaches the type through
  a variable or as a literal, though an explicit `grantOffer: undefined` key is
  still accepted, since the compiler does not distinguish it from an absent
  property, so a reader checks the outcome rather than the key's presence; that
  a reason's
  text is fixed and never an argument value is an obligation on the producer,
  which no type can check), `DecisionResolution` (whether anyone was asked and
  what they answered) and the `DecisionRecord` that carries all three plus the
  final outcome and basis. The shapes state requirements; they do not enforce one:
  the ordered, de-duplicated, never-empty effect list, the digest of the
  arguments and the equality of a tool call's final basis with that call's
  `authz_basis` are what the code that builds a record owes, and this change
  lands no such builder.
  `prototype/src/tools/policy-decision.ts` holds the pure functions that map
  today's values onto it: a command's declared effects, an external agent's ACP
  tool kind, and an existing `authz_basis` string; plus the sha256 digest of a
  canonical-JSON argument object and the scoping values that match the
  contract's pattern (an inherited, absent, non-string or non-matching value is
  left out, so the call is simply not covered by a grant, and a declared name of
  `__proto__` stays an own entry of the returned record). The pattern bounds a
  value's characters, not its meaning: it admits `.`, `_`, `:`, `/` and `-`
  after the first character, so a path or a URL matches it as an identifier
  does.
  `authorityForBasis` classifies only a basis a decision started from, and
  returns nothing for a basis it does not know: an operator's answer
  (`policy:deny:approval-denied`, the `policy:allow:operator-approved*` family)
  is the record's resolution rather than its authority, and a basis added later
  without an entry is left unclassified instead of silently reading as a rule. `terminalAcpToolKind`
  and the ACP tool-kind set moved there from `server/rpc/approval.ts` and are
  still re-exported from it, so its one caller is unchanged: `approverOver`
  keeps labelling the "ACP kind" line of an external-agent permission prompt.
  These functions project audit evidence only: the four-argument cap on a
  command's declared scoping list is an obligation on the declaration
  validation still to be written, and which commands may offer a grant is one
  on the grant consumers still to be written. Neither is checked here. No
  policy decision is made or recorded by this change.

- **OTLP/HTTP batch trace exporter for Dolt events (`BIT-1044`).** Added a
  standalone batch exporter (`prototype/scripts/export-otlp.ts`) backed by a
  pure Dolt-to-OTLP projection (`prototype/scripts/otlp-mapper.ts`), a
  zero-dependency proto3 wire encoder (`prototype/scripts/otlp-protobuf.ts`,
  defaulting HTTP POSTs to `application/x-protobuf` with `--format json`
  available), and a loopback/HTTPS endpoint guard
  (`prototype/scripts/otlp-transport.ts`). Projects existing Dolt `events` rows
  (`session_start`, `provider_call`, `tool_call`, paired
  `approval_parked`/`approval_resolved` wait spans, `dispatch_started`, ACP
  `runner_selected`/`agent_permission`/`agent_response`, and turn lifecycle
  markers) into OpenTelemetry GenAI semantic conventions (`invoke_agent`,
  `chat`, `execute_tool`, `gen_ai.*`, `dyfj.*`), with OTel `links[]` connecting
  exported coordinator/child and multi-turn rows and `Resource` tags
  (`service.name`, `deployment.environment.name`, optional `dyfj.node`). Reads
  Dolt strictly through `selectOnly` (reporting row or child-discovery
  truncation explicitly), defaults to metadata-only (omitting `content`,
  `thinking`, `tool_arguments`, `tool_result`, and `runner_workspace` at both
  SQL and mapper layers), caps each fetched content column in SQL
  (`LEFT(..., 16385)` characters) and trims each emitted attribute to 16 KiB
  UTF-8 under `--include-content`, writes `--out` files `0600` refusing a
  symlink at the output path, requires `https://` for non-loopback endpoints
  (permitting plain `http://` only for literal `127.0.0.0/8`, `::1`, or
  `localhost`), refuses HTTP redirects (`redirect: "manual"`), and restricts
  `--include-content` to loopback HTTP endpoints or `--out` local files.

- **Coordinator REPL worker view and inline parked-approval resolution
  (`BIT-1042`).** Added the `workers/list` runtime-socket read method (not
  registered as an agent tool; `prototype/src/server/rpc/workers.ts`) and the
  Rust REPL `/workers [<label>]` command (`core/dyfj-repl/src/workers.rs`).
  Running `/workers` lists the dispatched child sessions owned by the current
  coordinator session without mutating dispatch state, distinguishing
  `running`, `awaiting_approval` (with pending count for in-flight turns), and
  settled (`idle`, `failed`, `cancelled`) states alongside up to three bounded,
  sanitized recent activity lines per worker (tool names with allowlisted
  locator keys only, response outcomes, and error classes; omitting
  parked-approval events, tool results, and body/command arguments). Running
  `/workers <label>` fetches that worker's parked approvals through
  `approvals/pending`, renders the approval prompt in the same coordinator
  REPL, and submits `approvals/answer` strictly bound to that worker's
  `sessionId` and `approvalId`. The REPL's `childApprovalParked` notice line
  now points to `/workers <label>` alongside `dyfj --session <id>` and renders
  no `prompt` field.

- Add an optional local Rex MCP connector for scoped session inspection and
  bounded pane capture through Workbench at the loopback `/mcp` endpoint.
  The connector accepts Rex's full UUID identifiers and reports common
  configuration and listener errors at startup.

- Add a CodeQL workflow with SHA-pinned actions for pull requests to `main`,
  pushes to `main`, and a weekly scheduled scan.

- **Decision-gate contract and configuration (`BIT-1010`).** Workbench gains
  the provider-neutral seam for a non-generative decision model, and the
  configuration that will select one. `prototype/src/contract/decision.ts`
  defines the in-process `DecisionGate` interface and payload types:
  `DecisionRequest`, `DecisionEvaluation`, `DecisionAnswer` and the three
  `DecisionQuestion` shapes (`predicate`, `choice`, `score`) over the
  `pre_turn` and `post_tool` hook points. The payload types describe data
  for the Rust JSON-RPC boundary; the interface and cancellation signal stay
  in process, and adapters remain responsible for validating payload values.
  `prototype/src/config/decisions-config.ts` parses a `[decisions]` table
  (`mode`, `provider`, `model`, `timeout_ms`, `max_state_bytes`, `hooks`),
  exported from `config/mod.ts` and loaded into `WorkbenchConfig.decisions`.
  An absent table leaves the setting null; a present table is validated
  strictly, so an unknown key, a mode outside `off` and `shadow`, an
  unsupported provider, an empty model, an out-of-range timeout or state
  ceiling, or an unknown hook name fails the config load. Date/time scalars
  are rejected in place of the table. The backend's
  credential is the declared secret pointer `TYPESAFE_API_KEY`, and its host
  `api.typesafe.ai:443` is a static `provider` entry in the runtime network
  policy. The host and environment grants apply regardless of table presence
  or mode. This slice constructs no gate, initiates no decision call, writes
  no decision event and adds no agent-routing behavior.

- **TypeSafe Jev decision-gate adapter (`BIT-1011`).**
  `prototype/src/providers/decisions/` holds the one `DecisionGate` backend
  behind the provider-neutral contract: `createTypeSafeJevGate(config, io)`
  posts the caller's state packet and typed questions to TypeSafe's System One
  endpoint and maps the answers back. The state packet's size is the caller's to
  bound (`[decisions].max_state_bytes`); the adapter does not check it. Egress
  is pinned in code — the endpoint is the constant
  `https://api.typesafe.ai/v1/systemone` and the factory takes no base URL, so
  no table or catalog row can point the credential elsewhere. The
  key is read from `TYPESAFE_API_KEY` through the `Env` port and trimmed of
  leading and trailing whitespace before use, so a stray newline from a resolver
  or `.env` file cannot become an invalid header value, and an empty result
  fails with a typed error before any request. Each call carries
  `redirect: "error"` and is bounded end to end by the configured `timeout_ms`
  rather than by a header-only deadline. A 2xx body is a JSON document, so it is
  refused past a 256 KiB cap rather than truncated; a non-2xx body is
  diagnostic text the shared classifier matches and never relays, so it goes
  through the shared truncating reader. A body read that fails part-way is
  classified by the shared provider-failure helper, not as this backend's shape
  failure. Questions map
  `predicate` to wire `noul` and `choice` / `score` to their wire forms; answers
  are validated strictly — every requested key answered with its question's wire
  type, a `noul` probability in `[0, 1]`, a `choice` naming one of the
  requested criteria keys with a full probability map, and a `score` within
  `0..criteria.length - 1` with fractional values accepted — and every
  validation failure is a typed `DomainError` that names the condition by
  position and carries no part of the body, so a caller's criteria key never
  travels in an error message. A score answer's per-level `probabilities`,
  when the response carries one, is keyed by the rubric level's decimal 0-based
  index and must report every level including zero-probability ones, and it
  carries through to the contract unchanged; an absent map stays absent. The
  response's model identifier is carried only when it is at most 256 characters
  - the bound the configuration places on a configured identifier - and shaped
  like a model name, checked for shape and length only and not matched against
  the request or the catalog; otherwise the configured identifier stands in, so
  a hostile response cannot put control characters or markup into an evaluation.
  Reported token counts must be non-negative safe integers within
  `JEV_MAX_REPORTED_TOKENS`, which is `2^32 - 1`, the ceiling the canonical
  schema's `INT UNSIGNED` token columns carry, so an accepted count fits the
  column a recorded evaluation would write it to; anything else reads as zero
  rather than reaching `costUsd` and a spend row as an untrustworthy figure.

  A question the adapter will not send is refused before the request body
  exists, as the typed request error rather than the response one, with a
  message that quotes no caller-supplied text: a score rubric that repeats a
  level, a choice whose criteria name no alternative, a score whose rubric
  names no level, and a request that asks no question at all. One bad question
  refuses the whole request, so none of the calls is paid for. The questions and
  answers maps are built with own keys, so a caller's `"__proto__"` key travels
  as an entry rather than replacing the map's prototype. Usage preserves the
  reported output tokens while billing input only, at $0.042 per million.
  Failures reuse the shared provider classification (authentication, rate
  limited, redirected, unreachable, and an unclassified status reported by its
  status code and the size of the body it read). The listener a call registers
  on the caller's abort signal is removed when the call settles, whether it
  answered or threw, so a signal reused across evaluations does not accumulate
  listeners. A caller abort settles as the shared `ProviderRequestAbortedError`
  wherever it lands — before the call, while headers are pending, after them, or
  during the body read — and the deadline settles as the shared
  `ProviderUnreachableError` with reason `timeout`, including when it fires
  while a non-2xx body is being read. The `[decisions]` table
  remains configuration only: no gate is constructed, no engine hook calls one
  and no event is written yet. The adapter's fixtures carry one observed
  response from a live call with synthetic text - model `jev-1.14.0`, a per-key
  `answers` map typed `noul` / `choice` / `score`, `confidence` on the choice
  and score answers, a level-indexed `legend` and `probabilities` on the score
  answer, and `usage.input_tokens` / `usage.output_tokens` - which is what pins
  the field names and the fractional-score and usage handling.

- **One decision contract is recorded for Workbench permissions.** README
  Section 1 ("Authority and policy") and
  `docs/adr/0002-one-decision-contract-for-workbench-permissions.md` now state
  the contract every permission decision is meant to follow, across native tool
  calls, tool calls bridged from Codex, and ACP permission requests: one request
  and one result shape per decision, every decision written as one
  `policy_decision` event, session grants scoped by declared identifier
  arguments, and a model-based classifier that may add a prompt but never
  remove one. The rulebook for tool calls is wrapped rather than replaced, so
  every existing `authz_basis` value keeps its meaning. This change records the
  contract only; the runtime does not implement the full contract yet.

- **Configured MCP tools can use supported nullable scalar filters
  (`BIT-998`).** Discovery now admits a `type` array naming one scalar type
  and `"null"` when its sibling keywords are supported
  (`tools/mcp/schema.ts`). This enables tools such as Linear issue queries
  that previously failed discovery on that type array. The internal shape
  uses one scalar type plus `nullable`; validation accepts null subject to
  any declared enum and checks non-null values against the retained
  constraints. On nullable numeric scalars, finite `minimum` and `maximum`
  bounds are preserved; nullable scalar enums are also preserved. Other constraint keywords are rejected on nullable scalars
  instead of being dropped; supported annotations are omitted.
  Null type arrays with a sibling `anyOf` are now rejected, including forms
  that previously collapsed to string. Structured null unions and unions
  with multiple non-null types are rejected. Without a null type array,
  legacy `anyOf` collapse remains, including multi-type arrays with an
  `anyOf` sibling; this behavior does not preserve the branches' constraints.
  The provider projection, MCP call's `toolDefinition` and Workbench bridge
  listing convert nullable scalar types to JSON Schema null unions for
  consumers that do not interpret the internal flag. Conversion also strips
  `nullable: false`. Command-authored nullable schemas with non-empty `anyOf`
  publish a null alternative while retaining sibling enum restrictions and
  the property description on the wrapper.
  On nullable properties, an empty `anyOf` is omitted to match runtime
  validation, with declared type and enum constraints retained.
  The tool conformance kit accepts nullable enum null entries, and the
  published property type omits the internal flag.

- **DeepSeek DSML text tool-call markup is recovered, and its markup no longer
  reaches the operator as prose (`BIT-991`).** A DeepSeek model served through
  an OpenAI-compatible route sometimes writes its native tool-call markup into
  the message text instead of a structured `tool_calls` array. That dialect
  wraps one or more invokes in a `calls` (or `function_calls`) element, and
  spells every tag as `<`, a separator, `DSML`, the same separator, an optional
  space, then the element name: a fullwidth vertical bar in the replies
  captured live, and possibly the ASCII pipe on another tokenizer. The new
  `providers/shared/dsml-tool-calls.ts` parses that dialect and recovers a
  complete block whose invokes all name a tool the request offered, so the
  turn runs the call and strips the markup from the text. An invoke name
  resolves through the same wire-name mapping as a structured call
  (`gate_wait` reaches `gate/wait`), a `parameter` marked `string="true"` is
  literal text kept exactly as written (multiline command lines included, with
  its own leading and trailing newlines) and budgeted on characters alone,
  because it is never parsed: its commas and brackets are content, so a long
  command line or file body is not refused for looking like deep or wide JSON,
  while one past the canonical-JSON character budget still fails closed. A
  `parameter` marked `string="false"` is JSON and must parse, so numbers,
  booleans, objects and arrays arrive typed.
  `providers/shared/text-tool-calls.ts` composes the two
  dialects: recovery returns whichever markup came first in the text, and the
  unparsed-markup count now also reports a DSML block left unrun — a whole
  block left in the text, or one the reply cuts off once it has revealed DSML
  structure past its opening, a wrapper opening that never closed but did
  reveal an invoke name included — rather than treating it as an answer. The
  streaming presenter withholds a DSML block as it arrives, so the raw markup
  never flashes to the terminal, and a reply that ends inside a block it was
  still withholding drops that block from the text instead of showing it. A
  block that closed but does not follow the dialect is prose, and the reader
  carries on: a recoverable block later in the same reply is still recovered
  rather than shown. A closed body recovery does not run as one whole block —
  malformed, naming a tool the request did not offer, or holding an argument it
  cannot read — is not shown raw either: the reader releases its first
  character and re-reads the rest under these same rules, so a complete call
  inside it is still withheld and recovered, an incomplete one is still
  withheld until it settles or the reply ends, and a nested block is read as a
  block. A call nested in markup the reader was withholding is therefore never
  both run and displayed. The delivery never cuts text it already forwarded:
  the presenter and the finish strip read one per-candidate decision, so only a
  block whose first invoke names an offered tool, or one still undecided within
  its bound, is ever cut. A markup opener a tokenizer splits across deltas is
  withheld too, including a fragment as short as `<` and the separator run, and
  the prose after a recovered block is forwarded as it arrives instead of
  waiting for the stream to end. A block is only withheld while it may still
  turn out recoverable: once a candidate block has grown past the bound a
  wrapper and its invoke tag fit in, it is prose and the reader releases it, so
  markup-shaped text in ordinary prose costs no more than that bound. A
  candidate reads only the whitespace the dialect allows between a wrapper and
  its first invoke, rather than searching the rest of the reply for a tag: a
  wrapper quoted in prose cannot borrow an invoke written further down and hold
  the text between them back. Every scan stays linear and bounded: the marker
  counted is the separator-wrapped run that opens a tag, not the bare element
  name, so a reply that discusses the dialect in prose spends none of the bound
  and only separator-wrapped runs do, overlapping runs included so the count
  does not depend on how the reply is chunked; that count is capped at the same
  per-element candidate limit as the Qwen dialect scaled to that dialect's
  tokens per element, a withheld block's chunks are held in an array and only a
  carried tail window plus the newly arrived characters is probed for the close
  tag, so wall-clock time stays linear across tens of thousands of deltas, the
  block's end is read once per block rather than once per delta, the presenter
  scans only the text it has not decided yet rather than the whole reply at
  each delta, and the whole-text scan keeps the accepted-response bound. The
  bounds, the argument-budget helper and its coercion moved into
  `providers/shared/text-markup-bounds.ts` and
  `providers/shared/text-markup-arguments.ts` so no module in the recovery path
  grows past the module-size limit. The Qwen `<tool_call>` reading keeps the
  behavior it had before this dialect joined it, pinned by its existing tests:
  an offered Qwen call whose arguments cannot be typed still fails that whole
  reading closed, so no Qwen call from such a reply runs and its markup stays
  in the text, while a DSML block read independently is still recovered. That
  retained markup is never mistaken for a call the reply cut off: a finish
  strip that saw it as an incomplete suffix would cut text the stream already
  forwarded and fail the turn.

- **Progress-aware tool-step budget (`BIT-992`).** A native turn's tool steps
  were bounded by one fixed number, so a productive turn working through a repo
  was interrupted mid-stride while its dollar budgets were nowhere near spent.
  The configured limit is now a *soft* limit (`[agent] max_tool_steps`, default
  32, valid range 1 through 256), and after each tool step the turn's budget
  (`prototype/src/engine/step-budget.ts`) decides what that step meant. Once a
  turn has reached its limit, a step that made forward progress — a call not
  already made this turn that did not fail, or a successful write or edit —
  extends the limit by half the soft limit, never past
  `[agent] max_tool_steps_ceiling` (`DYFJ_MAX_TOOL_STEPS_CEILING`, default 128).
  A step that made no progress extends nothing: it counts toward a stall
  streak, and two in a row stop the turn there instead of burning the rest of
  its budget; at the current limit a single unproductive step also ends the
  turn, since there is no chunk left to extend. A turn whose turn or runaway
  spend is already used stops before extending, because the next provider call
  would be refused anyway. Extension is on by default and
  `[agent] step_extension = false` (`DYFJ_STEP_EXTENSION`) restores the previous
  fixed-limit behaviour exactly: no extension, no `step_budget` event, and the
  receipt and posture line the turn always printed.
  Explicit values keep their meaning and their fail-closed validation: a value
  above the ceiling is still refused rather than clamped, a remote caller still
  cannot raise the limit, and the ceiling still bounds any extension. Each
  decision is one durable `step_budget` event
  (`schema/migrations/029_events_step_budget.sql`) carrying the soft limit, the
  ceiling, the effective limit, the step, whether that step was productive, the
  stall count and the decision, so thresholds can be tuned from real turn
  telemetry. The receipt reports `Tool steps: used/limit` with
  `(soft N, stopped: <reason>)` once the soft limit is in play, naming what
  stopped a turn the budget ended rather than claiming a limit was reached; the
  REPL posture line reads `32 tool steps (ceiling 128, extends on progress)`,
  and both clients narrate an extension and a stop as they happen.

- **Operator-owned workspace profiles (`BIT-982`).** An optional
  `[[workspaces]]` array in `~/.dyfj/config.toml` lets one runtime serve
  several repositories without one project's settings reaching another. A
  profile names a `path` and may override `trust_instructions` and declare
  `[workspaces.gate]`, `[workspaces.publish]`, `[workspaces.sandbox]` and
  `[workspaces.dispatch]` sections. Matching is canonical (`realpath`, `~/`
  expanded) and most-specific-first: a workspace under a profiled directory
  matches it, a sibling sharing only a name prefix does not, and two profiles
  resolving to the same directory fail boot, as does an unknown key in a
  profile or its sections. Each scoped section is parsed by the same parser as
  its top-level counterpart, so a profile cannot accept a value the global
  section refuses; a section a profile declares replaces the global one whole,
  and a section it omits leaves the global section in force, so an existing
  flat config file keeps working unchanged. The trust boundary stays the
  operator's config file alone - `~/.dyfj/config.toml`, or
  `$DYFJ_ROOT/config.toml` when `DYFJ_ROOT` is set: no gate command, publish
  command, sandbox addition or instruction-trust setting is ever read from
  inside the workspace a profile names, and a non-loopback transport still
  inherits no instruction elevation from any profile. Sandbox settings are
  additive only -
  a profile's `allow_domains` and `deny_read` add to the global `[sandbox]`
  lists, which add to the built-in credential deny list, and nothing in a
  profile removes a deny. Per-workspace extra domains are registered with
  `registerCommandNetworkLists` under an unguessable per-command id, because
  the runtime's `network.allowedDomains` is installed once at sandbox start;
  the GitHub domains stay denied either way. `sandbox.require_worktree = true`
  write-denies that workspace's main-checkout `.git` on every platform, so
  sandboxed `git add` and `git commit` fail closed with a note naming the
  setting while read-only git keeps working; a linked worktree is unaffected.
  Because the runtime's spawn and egress policy is composed once at boot,
  before any turn names a workspace, every program a profile declares is
  admitted to the run list at boot and tagged `workspace-config`; which one a
  turn may start is still decided by that turn's gate or publish policy. The
  gate-run registry, publish ticket registry and dispatch service are
  runtime-owned for the runtime's lifetime and are created whenever the global
  section or any profile declares that tool, so a config with no global
  `[gate]`, `[publish]` or `[dispatch]` at all still exposes those tools in the
  workspaces whose profiles declare them, and nowhere else. A workspace no
  profile matches keeps any global `[gate]`, `[publish]` and `[dispatch]` it
  had before, and a publish ticket carries the `ticket_ttl_ms` of the section
  that issued it, so one workspace's shorter lifetime never expires another's
  ticket early.

- **`[publish] base_ref`, and `{implementer}` only when a command uses it
  (`BIT-982`).** `[publish]` accepts an optional `base_ref` (default
  `origin/main`), and a run's `{range}` is derived as `<base_ref>...HEAD`
  instead of hardcoding `origin/main`, so a repository integrating on `master`,
  `develop` or `upstream/main` names it. The value is refused if empty,
  flag-shaped, whitespace-bearing or itself a range. `publish/start` now
  resolves the session's implementing models only when a configured pre-gate,
  gate, push or pull-request command actually names `{implementer}`: a
  repository whose gate does not pick a reviewer from them starts without one
  and is no longer refused when the value cannot be resolved. Gate and publish
  approval titles and descriptions now say workspace where they said worktree.

- **Reasoning effort control on native models (`BIT-990`).** `--effort`,
  `/effort` and `dispatch/start`'s `effort` no longer stop at
  `codex-chatgpt/*`: a turn runs at the operator's level on any native model
  whose catalog row supports effort control. The level reaches each provider
  through its own parameter (OpenAI and xAI `reasoning_effort`, OpenRouter
  `reasoning.effort`, Anthropic `output_config.effort`, Gemini
  `generationConfig.thinkingConfig.thinkingLevel`), and a model with no
  effort control gets no invented parameter. `models/list` reports the
  capability per row as `reasoningEfforts` (absent when the row takes none),
  so the TypeScript CLI and the Rust REPL read it instead of matching a slug
  prefix. The fixtures behind that capability live in
  `prototype/src/providers/shared/reasoning-effort.ts` (replacing
  `reasoning-output.ts`): the levels each provider API accepts, and the
  `none` OpenAI requires on a tool-bearing request. Route resolution, the
  dispatch planner and both REPLs refuse an effort a model does not take, or a
  level its provider API does not accept, before the turn runs, naming the
  levels it does accept. Unset effort keeps every previous default: `low` for
  a native model that takes an effort, `[codex] reasoning_effort` (else
  `medium`) on the Codex route — and `models/list` reports each row's own
  default, so a Codex row shows the runtime's configured effort rather than
  `low`. OpenRouter's levels are per model rather than per provider
  (`deepseek/deepseek-v4.1-flash-1017`, `deepseek/deepseek-v4-pro-0813`,
  `z-ai/glm-5.3` and `moonshotai/kimi-k3.1-pro` take `low` and `high`; the
  two Meta Muse rows and `x-ai/grok-4.7` take all four), and an unnamed row
  gets `low` and `high`, so an unsupported level is refused here instead of
  rejected upstream. A `/model` switch drops a level
  the new model would refuse and keeps one it accepts, and the posture line
  names the effort for any model that takes one. A bare `/effort` names the
  levels the model accepts in both REPLs. Every native provider call records
  the effort it actually carried as the `provider_call` event's
  `reasoning_effort`, so the log says what ran. The OpenAI tool-call
  constraint is unchanged: a tool-bearing request still sends `none`, and a
  dispatched OpenAI child's plan carries the turn's own level rather than that
  wire value. The CLI posture line narrows rather than failing when the
  catalog RPC is unavailable.

- **A `pre-commit` hook that keeps work off `main` (`BIT-983`).** With
  `core.hooksPath` set to `.githooks`, a commit made directly on `main` is
  refused with a message pointing at a branch and at the maintainer's escape:
  `DYFJ_ALLOW_MAIN_COMMIT=1` in the environment of that commit allows it. Only
  the branch name `main` matches, so a feature branch, a linked worktree's
  session branch and a detached `HEAD` are unaffected. It is a guardrail
  against accidental commits on `main`, not enforcement: it runs only where
  `core.hooksPath` is configured, and any command that can commit can also
  pass `--no-verify` or set the escape. `git merge` on `main` runs
  `pre-merge-commit` rather than `pre-commit`, so a merge is not blocked
  (a merge finished with `git commit` after a conflict is). With those limits
  stated, the rule that work lands on a branch is checked for every harness in
  a checkout that has the hooks configured, not only for the ones whose own
  tooling enforced it. Documented in the root README beside `commit-msg` and
  `pre-push`, and covered by `scripts/git-hooks.test.ts`.

- **Operator global instructions on native loopback companion turns (`BIT-981`).**
  An optional `[context] operator_instructions` setting in `~/.dyfj/config.toml`
  (overridable via `DYFJ_OPERATOR_INSTRUCTIONS`, accepting `~/` expansion or an
  absolute file path; absent = no-op) loads an operator-owned global
  instructions markdown file into native loopback companion turns. Malformed
  values (empty strings, relative paths, `.` or `..` segments, control
  characters, trailing slashes, paths over 4,096 UTF-8 bytes, or `~/` without a
  valid absolute `HOME`) fail boot loudly with path-free errors. At turn time,
  non-loopback turns never receive operator instructions (enforced at both turn
  dispatch and context assembly), and `ask` / `next-work` turns are unchanged.
  Parent symlinks are resolved via `realpath` on the parent directory while the
  canonical parent must be account-owned with no group or other write bits; the
  target leaf must be an account-owned regular file with no shared write bits,
  refusing symlinks and non-regular files via `lstat`, `O_NOFOLLOW`, opened
  handle `(dev, ino)` verification, and post-read parent re-verification. Files
  must be non-empty valid UTF-8 within 65,536 bytes and 16,000 estimated tokens
  (`len / 4`); missing, unreadable, oversized, or unsafe files degrade safely
  without failing the turn and log a path-free warning. Loaded instructions are
  injected into the trusted system prompt under `## Operator Instructions` ahead
  of untrusted Dolt memories and workspace `AGENTS.md`, and recorded in receipts
  and context sources as `operator instructions <config:context.operator_instructions>`
  without exposing raw host paths. Covered by unit and component tests with
  temporary directories; native shared-skills loading remains separate.

- **OpenRouter upstream pinning and proactive compression ceiling
  (`BIT-976`).** An optional `[openrouter]` table pins upstreams
  (`upstream_order`, a provider name or a full endpoint slug such as
  `fireworks/fp8`), controls fallback (`allow_fallbacks`) and requests
  zero-data-retention upstreams (`zdr`), with per-model overrides under
  `[openrouter.models.<slug>]`. Unset, a request carries only `max_price`, and
  non-OpenRouter providers never receive a `provider` field. An optional
  `[context] compression_trigger_tokens` (4096 through 2,000,000,
  `DYFJ_CONTEXT_COMPRESSION_TRIGGER_TOKENS` overriding the file) lowers the
  proactive compression trigger below half the model's context window, so a
  1M-token model can compress at 200K. The ceiling compares against the
  existing `len / 4` transcript estimate; anchoring on provider-reported input
  tokens is deferred. Compression still runs on-machine and tier-0 only.

- **Verified durable ACP resume (`BIT-924`).** Cold sessions can load their
  latest recorded native thread with the pinned Codex adapter. A restart-stable
  profile digest excludes the bridge token and runtime-generated socket path,
  retaining the shim path and tool settings; replay must match the last recorded
  nonempty agent reply before the next prompt runs. Replay stays private to verification,
  within independent time, update and byte bounds. Failed loads reconstruct
  from Workbench history and report `durable_resume_failed`.

- **Sandboxed fast gate mode (`BIT-966`).** Optional `gate.fast_command`
  enables broad checks under srt without paths, using the same offer and
  approval rules as selected files. Both sandboxed modes use the sandbox npm
  cache; only full mode is eligible for a session grant.

- **Configured gate tools (`BIT-954`).** Native and Codex-route sessions can
  start, wait for and cancel a session-owned test run. Selected files run under
  srt; full runs execute worktree code on the host and ask every time by default.
  See the **Explicit host-gate session grants** entry below for the opt-in.
  Output streams to `~/.dyfj/log/gate/<session-id>/<run-id>.log`, with bounded
  waits and output tails. Workspace log directories do not affect this path.
  Log files persist after the run and after a restart; nothing removes or
  rotates them automatically. The operator removes them. Starting a gate run
  sets `~/.dyfj`, `~/.dyfj/log` and the gate directories to owner-only (700),
  including existing directories, and refuses symlinks at those paths. Log
  files are owner-only (600). All srt-sandboxed commands are denied writes
  under `~/.dyfj`, so they cannot write to the gate logs.

- **Native git on the Codex bridge (`BIT-954`).** Codex turns with a primary
  workspace receive typed status, diff, log, add and commit operations through
  the Workbench tool bridge, using native git's containment and approval rules.
  Sandboxed operator calls on the local socket run without a prompt; sandboxed
  writes require a linked worktree. Added directories and Codex's own shell
  sandbox are unchanged.
  In one real Codex session in a linked worktree, the maintainer verified
  that the bridged `git` tool staged and committed a file with no approval
  prompt. In a main checkout, the tool's `commit` was refused with the
  main-checkout message.

- **Codex operator PATH and environment (`BIT-946`).** The default child PATH
  now includes accepted runtime directories and optional `[codex] extra_path`
  entries after Workbench's Node shim and explicit toolchain, followed by
  the fixed entries `/usr/bin` and `/bin`, always last and exactly as written,
  even when one resolves to the other. Runtime PATH and extra entries resolving
  to either fixed directory are omitted and counted as neither used nor dropped.
  Other canonical duplicates and unacceptable entries are omitted; receipts
  count, for each source, the directories used and the entries dropped as unacceptable.
  Duplicates are omitted without being counted. Runtime logs count dropped
  extras. `path = "minimal"`
  preserves the previous PATH and ignores extras. Operator mode uses an
  acceptable operator Rustup home when none is explicitly selected.
  `[codex] env_allow` forwards present runtime values for selected portable
  names into the adapter process environment, refusing Workbench-owned,
  credential-like and process-loading names. The names are a heuristic filter,
  not a guarantee that no sensitive value can be allowed. Programs remain
  subject to Codex's sandbox and approval rules. Operator instructions require
  an account-owned parent directory without shared write permission.
  The maintainer verified in an acceptance test with a real agent session on
  the `codex-chatgpt` route with adapter 2.5.0 that the child's `PATH` holds the
  operator's directories behind the runner bin, that the operator's tools
  resolve and run without a `PATH` set by hand, and that `RUSTUP_HOME` is the
  operator's. `extra_path`, `env_allow`, minimal mode and the receipt lines are
  covered by tests with temporary directories only.

- **Codex operator context (`BIT-946`).** The private runner home receives a
  refreshed private copy of acceptable operator global instructions and a link
  to acceptable shared skills by default. `[codex] operator_context = false`
  removes the projections at profile construction. Receipts name projected
  kinds; changes to those kinds replace retained sessions. Running sessions
  keep instructions already loaded. Operator Codex configuration, hooks, saved
  rules, memories and sign-in remain separate.
  The `AGENTS.md` file in the dedicated Codex home and the symbolic link
  named `skills` in the dedicated home's `.agents` directory belong to
  Workbench. Workbench overwrites or removes them: a file at the
  instructions destination or a link at the skills destination placed
  there by hand is replaced on the first Codex turn, or removed when the
  setting is off or the source is missing or unacceptable.
  The maintainer verified in an acceptance test with a real agent
  session on the `codex-chatgpt` route with adapter 2.5.0 that the
  session receives the global instructions and shared skills, and that
  the instructions copy follows an edit. Disabling the setting and the
  `Operator context:` receipt line are covered by tests with temporary
  homes only.

- **External-agent plans and file changes (`BIT-925`).** Display-only progress
  carries deduplicated plans (20 steps, 160 UTF-8 bytes per content) and
  identified non-MCP edit summaries (five paths at 240 bytes, 40 signed lines
  per call at 200 bytes each), with omission counts. Credential-shaped plan
  content becomes `[withheld]`; matching diff text shows path and counts only,
  with a withholding marker; matching paths are omitted. The Rust REPL shows
  plans and edit details without counting plans as calls. Edit details
  arriving on a call's completion frame are not shown. Empty plans with no
  omission count print nothing, and zero-count updates have no suffix on
  their path line.
  The TypeScript
  client prints no new lines and labels plan activity `planning…`.
  Root/empty workspace titles retain slashes, and displayed titles pass
  credential checks after workspace-prefix removal and before cutting.
  Evidence, receipts, prompts and capabilities are unchanged. The maintainer verified the file-change display in an acceptance test
  with real agent turns on the `codex-chatgpt` route with adapter 2.5.0.
  Plan display is covered by fixture tests only; no plan update from a
  real agent has been observed.

- **Pre-output reconstruction notice on external-agent turns (`BIT-924`).**
  `AcpSessionHandleMap` keeps a bounded in-memory removal record
  (`MAX_ACP_REMOVED_SESSION_RECORDS = 256` Workbench sessions, replacing older
  records for the same session and evicting the oldest session past the bound)
  recording the handle key and removal cause (`idle_limit`, `capacity`,
  `agent_session_failed`, or `released`) whenever a Workbench session's most
  recent live agent session is removed outside runtime shutdown (removing an
  older agent session leaves any existing record unchanged). On a
  `reconstructed` turn, after `reconstructPrompt` prepares the rebuilt
  transcript and before sending the prompt to the agent, the runtime awaits one
  `continuityReconstructing` event (`sessionId`, `reason`,
  `priorMessagesProjected`, `priorMessagesLeftOut`) with `reason` chosen from `agent_settings_changed` (taking precedence when
  the session's most recent live or recorded handle had a different key),
  `idle_limit`, `capacity`, `agent_session_failed`, `released`, or `not_held`
  (when no record exists or no session map is used). Both the non-`--json`
  TypeScript terminal client (`formatRuntimeEvent`) and the Rust REPL
  (`activity::describe`) print `· agent session replaced: <phrase>. Sending <N>
  earlier messages.` (singular for `1`, appending `, <M> left out.` when
  `priorMessagesLeftOut > 0`, and rendering `reason not reported` for an
  unknown code) before any `agentProgress` event or text output of that turn.

- **External-agent tool activity (`BIT-925`).** Identified tool calls now
  show a start line in the Rust REPL, with bounded command/directory or path
  summaries when available, and pair their completion and evidence by call ID.
  Progress uses merged titles and skips output-only patches, keeping running
  calls named. The REPL omits input equal to the title after display sanitizing
  and before cutting, retaining a directory-only line when supplied. The
  runtime omits the workspace directory (ignoring trailing slashes), makes
  interior paths relative unless they contain a `..` component, and removes
  workspace prefixes followed by `/` from displayed titles; outside paths and
  paths equal to the workspace keep their received spelling before display
  sanitizing and cutting. Full summary values pass raw, sanitized and history
  credential checks before shortening; matching summaries are withheld.
  Scrubbed titles and names still matching the history check become
  `[withheld]`, and matching tool kinds are omitted. Calls without usable IDs
  send no summary fields. MCP arguments and tool output stay out of display
  progress. The TypeScript client continues
  to use progress only for its spinner. Frames remain display only, with no
  change to recorded tool evidence or receipts.

- **Coordinator dispatch tools on the Codex route (`BIT-928`).** Loopback
  depth-0 sessions with `[dispatch]` configured receive `dispatch_start`,
  `dispatch_wait`, `dispatch_read` and `dispatch_send` through the Workbench
  bridge, including without MCP servers. Calls retain Workbench approvals and
  session grants; start always asks. Child reports use the existing escaped
  envelope, with the standing data-only guidance in the tool descriptions.
  Children receive no dispatch tools, and `workbench_tools = false` disables
  them along with other bridge tools. When the bridge is enabled, config load requires
  `[dispatch] max_wait_seconds` to be strictly below
  `[codex] tool_timeout_seconds` (defaults 50 and 300 seconds).

- **Coordinator dispatch tools for native sessions (`BIT-907`).** When a
  `[dispatch]` section (`max_children`, `max_wait_seconds`, `roots`) is
  configured in `~/.dyfj/config.toml`, a natively routed coordinator session at
  dispatch depth `0` gets four tools: `dispatch/start`, `dispatch/wait`,
  `dispatch/read` and `dispatch/send` (exposing them to Codex-routed
  coordinators is deferred). Dispatch depth is fixed at `1`: child sessions get
  none of the four tools and cannot start grandchildren. The bounds are on
  live children (`max_children`), wait time (`max_wait_seconds`), task and
  message size (32 KiB), report text (16 KiB per turn, before envelope
  escaping), turns per read (20) and tool events per turn (the 50 most
  recent).
  - **Width and slot release.** Live width counts children in `running`,
    `awaiting_approval` or `idle`, and frees a slot when a child ends in
    `failed` or `cancelled`, or after 30 minutes `idle`. Freeing a slot also
    asks the runtime to drop any warm external-agent handle for that child
    session; that drop is best effort and its failure is not reported. Ended
    children stay in the runtime's memory until it restarts. There is no
    `dispatch/close` tool.
  - **Approval and precheck posture.** `dispatch/start` asks every time, is
    never session-grantable, runs its precheck before prompting (refusing width
    overflow, duplicate labels or live child workspaces, unknown/unroutable
    models, workspaces or extra roots resolving outside `[dispatch].roots`, or a
    paid model without `approvePaid: true`), and shows label, model, effort,
    route, family, workspace and the first 400 characters of `task`. After
    approval it resolves the launch plan again and refuses to start the child
    if the plan no longer matches the one the operator approved (for example, a
    workspace symlink retargeted while the prompt was open). The
    `dispatch/send` prompt and its session grant carry only the child label,
    never `message` (the precheck reads `message` only to check its type and
    size). The grant covers one child label for the coordinator session, and
    `dispatch/send` refuses while the child is `running` or
    `awaiting_approval`. Before each follow-up it re-checks the child's
    workspace and extra roots, and refuses if one is no longer an accessible
    directory inside `[dispatch].roots` or no longer resolves to the path
    approved at start. The TypeScript approval prompt shows C0/C1 control
    characters other than newline in its title and arguments (such as the
    task preview) as visible `\xNN` escapes. `dispatch/wait` and `dispatch/read` are `allow`.
  - **Headless child turns and parked approvals.** Child turns run headless
    under `ParkedApprovals`, never under the coordinator's client approver,
    session grants or paid posture. A child's first turn starts a new session
    with empty session grants. `dispatch/send` runs a follow-up turn in that
    same child session, so grants the operator gave the child carry over to
    its follow-ups. Operators answer child approvals only by attaching to the
    child session (`approvals/pending`, `approvals/answer`). When a child parks
    an approval, the runtime sends a `childApprovalParked` runtime event to
    each client running a turn on the coordinator session and to each other
    connection whose latest turn ran on that session (the runtime keeps the
    64 most recent connections). A client that only attached and has not
    sent a turn there, or has since run a turn on another session, does not
    receive it. The client prints a
    one-line notice (`<label> (child) is waiting for approval: dyfj --session
    <id>`). The notice carries no prompt text and is never sent to the
    coordinator model.
  - **Envelopes and lineage records.** Child text reaches the coordinator model
    only through `dispatch/read`. Its result is a JSON header of runtime-owned
    metadata (lineage, model, effort, route, family, state, turn count),
    followed by one `<child-report ... trust="data-not-instructions">` envelope
    built by `renderChildReport`. Everything derived from the child's events
    (turn ids, report text and tool-event summaries) is inside the envelope,
    with `<child-report`, `</child-report`, `<coordinator-message` and
    `</coordinator-message` escaped. Context compression withholds
    `dispatch/read` result bodies from its input, so the user-role summary it
    produces is not built from them. Compression still copies the
    coordinator's own assistant text, including anything it quoted from a
    report. `task` and `message` reach the child
    wrapped and escaped in `<coordinator-message from-session="…">`. The
    coordinator's system context gets a standing line on the trust boundary.
    A native child's gets one that names the coordinator message as its task
    and says the coordinator is not the operator and cannot approve anything;
    a Codex-routed (ACP) child gets that line as a prefix of its prompt. `dispatch/start` records the dispatch lineage on
    the child's `session_start` event and writes a `dispatch_started` event on
    the coordinator (`schema/migrations/027_events_dispatch_started.sql`). If
    that write fails, the runtime requests cancellation of the child's turn
    and frees its slot once that turn ends. `dispatch/read` still reads the
    child, but `dispatch/send` refuses it. The error names the child session and says whether
    the turn was cancelled, had already ended, or declined cancellation and
    may still finish. `family` is `null` until the model catalog
    records a family; the runtime does not infer one.

- **Let one session use more than one directory.** `--add-dir <path>` adds a
  read-write root beside the workspace and `--add-dir <path>:ro` a read-only
  one, repeatable up to 16 times, on `dyfj`, `dyfj exec` and the Rust REPL;
  `DYFJ_ADD_DIRS` (comma-separated) applies when no flag is given. The client
  sends the roots on every turn; they are not stored with the session. The
  runtime takes them from a loopback caller only, refuses them all without an
  absolute `HOME`, and refuses, before the turn runs, a root that is not a
  directory or that is, contains or sits inside
  `~/.dyfj` (with the Codex runner home), `~/.config/dyfj`, `DYFJ_ROOT` or the
  file behind the runtime checkout's `prototype/.env`, comparing canonical
  paths. On the native route the six file tools take an optional `root`
  argument naming an added root, and `write_file` and `edit_file` refuse a
  read-only root before any prompt; `bash` and `git` stay on the workspace. On
  the Codex route, read-write roots go to the ACP session as
  `additionalDirectories` and into Codex's workspace-write writable roots, and
  the run stops if the agent does not advertise support for them; read-only
  roots are not sent. The posture line and `/session` list the roots, and the
  external-agent receipt counts the writable roots sent. The launcher passes
  `--add-dir` to the Rust REPL.

- **Codex sessions reach the operator's configured MCP tools.** A
  `codex-chatgpt/*` session now gets the commands of the operator's
  `[[mcp.servers]]` (for example Linear's `get_issue`, `list_comments`,
  `save_comment` and the bounded `create_issue`) through the Workbench tool
  bridge, a runtime-hosted MCP server. Two commands whose names map to the
  same tool name (`.` and other characters become `_`) are both left out. Codex starts a small stdio shim
  (`prototype/scripts/workbench-tool-bridge-shim.ts`), which connects to the bridge's Unix
  socket in a new owner-only directory beside the runtime socket (under the
  system temporary directory when that path would be too long for a socket).
  - **Session binding.** The runtime mints one token per Workbench session and
    keeps the token-to-session map in memory. A connection serves the session
    its token maps to; no tool argument names a session. A call is admitted
    only while that session has a turn in progress, and an approval that
    arrives after the turn ended or after Codex cancelled the call counts as a
    denial. A session may have at most eight bridged calls in progress.
  - **Workbench approvals.** Each call goes through the same invoke path as a
    native tool call, with the turn's approver, session grants, permission
    level and journal. A command whose policy is `ask`, and that no session
    grant covers, asks the turn's approver (the Workbench approval prompt on an interactive turn) and is
    denied when the turn has none. Each admitted call attempts to record one
    `tool_call` event in the session; a failed journal write is logged and
    does not fail the call. Codex is configured not to raise its own approval
    for these tools (`default_tools_approval_mode = "approve"`), so Workbench's
    approval is the one that decides.
  - **Codex config.** The bridge's entry goes in the route's per-process
    Codex config, not in ACP `session/new`: codex-acp 2.5.0 maps a
    `session/new` server to command, args and env only, so it cannot carry
    Codex's per-call timeout. The token is in the shim's environment entry of
    that config. It is not written to the Codex home, and it carries no
    credential for Linear or any other service. Codex's `apps` and `plugins`
    stay off.
  - **Config.** The bridge is on by default; `[codex] workbench_tools = false`
    turns it off. `[codex] tool_timeout_seconds` (default 300, an integer
    from 1 through 3600) sets Codex's per-call timeout for bridged tools. Codex
    0.165.0 leaves that timeout unset unless the config names one; its
    built-in default was not measured.
  - **Tests.** `workbench-tool-bridge-socket.test.ts` drives the shim and the
    bridge with an MCP client. `workbench-tool-bridge-codex.test.ts` starts
    the pinned Codex app-server with the route's entry and calls bridged
    tools through its direct tool-call request, with no model turn and no
    sign-in.
  - **Codex's own record of an MCP call.** Codex also reports each MCP tool
    call on the ACP stream, and the runtime keeps those reports as
    `acp_tool` events. For a call reported as an MCP call (title
    `mcp.<server>.<tool>`, or raw input `{server, tool, arguments}`), that
    record now keeps the server and tool names and replaces the arguments and
    the result with `[redacted]`. This matches the redaction the MCP
    commands declare for Workbench's own `tool_call` event.
  - Builtin commands (`bash`, file, git and memory tools) are not offered:
    Codex has its own shell and file tools.

- **Lineage fields on `session_start`, and their readback.** Migration
  `026_events_session_lineage.sql` adds six nullable `events` columns:
  `parent_session_id`, `lineage_depth`, `lineage_label`, `reasoning_effort`,
  `turn_route` (`native` or `acp`) and `model_family`. They are for a
  dispatched session's record of the coordinator that started it, its depth
  below it, the coordinator's label for it, and the effort, route and model
  family it runs on. No code writes them yet. Reads take them from a
  session's earliest `session_start` event:
  - `sessions/inspect` adds `parentSessionId`, `depth`, `label`, `effort`,
    `route` and `family`.
  - `sessions/list`, and so `surface/snapshot`, add `parentSessionId` to each
    session.
  - `dyfj sessions show <ref> [--json]`, without `--events`, prints the
    session's slug, workspace, model or runner, event count and the six
    fields. Before, `sessions show` required `--events`.

  A session recorded before the migration, or whose first start set none of
  the columns, reads all six as null, and `dyfj sessions show` prints
  `(none)`. The runtime refuses to start against a database that lacks the
  new columns, so apply the migration to an existing database first.

- **Parked approvals: a turn the runtime starts itself waits for the operator.**
  A turn with no client connection (a headless turn) now runs under a parking
  approver. Once the turn has announced its session, each of its approval
  requests (a mutating tool call, an external agent's permission request, a
  spend check) is recorded as an `approval_parked` event and held against that
  session, and the turn waits: until the operator answers it, until 24 hours
  pass from the request (then it is denied), or until the turn is cancelled. A
  request raised before the session is announced, or whose park cannot be
  recorded, is denied. Two operator RPC methods on the runtime socket reach
  them: `approvals/pending { sessionId }` lists a
  session's parked requests, and `approvals/answer { sessionId, approvalId,
  response }` answers one with the same response a connected client sends to
  an `approval` request, parsed with the same fail-closed rules. An answer for
  an id that is not pending for that session is refused, and so is a second
  answer for one id. Any process that can connect to the runtime socket can
  call them: the socket is the operator's, and no agent tool names an
  approval. Each park's end is recorded as a best-effort `approval_resolved`
  event with its verdict, classified by the same rules the turn applies to
  the answer; the turn does not wait for that write. A `turn` submitted while
  its session has an approval waiting or being recorded is refused
  (`session <id> is waiting for approval; nothing was
  sent`), so text sent to the session cannot stand in for the answer. So is a
  `turn` naming a session while a headless turn runs there (from its start
  when it resumes the session, from its `sessionStart` when it opens a new
  one), with or without a park yet (`session <id> is running a turn the runtime
  started; nothing was sent`): queued behind that turn, the prompt would hold
  the client that has to answer its next approval. The Rust
  REPL checks for parked approvals when it attaches with `--session <id>`
  and again before each message it sends on that session, asks each one with
  the ordinary approval prompt and sends the answer; Ctrl-C leaves it parked
  and sends nothing. Nothing starts a headless turn yet: the runtime service
  (`startHeadlessTurn`) is in place for a coordinator's dispatch tools, which
  are not built. Parked approvals live in memory and do not survive a runtime
  restart. An existing Dolt database needs
  `schema/migrations/025_events_approval_parking.sql` for the two new event
  types.

- **Set the reasoning effort of Codex turns.** `dyfj --effort <level>` and
  `dyfj exec --effort <level>` take `low`, `medium`, `high` or `xhigh` for a
  `codex-chatgpt/*` model or `--runner codex-chatgpt`, and Workbench's built-in
  Codex profile sends the level to Codex as `model_reasoning_effort`. Until now
  that profile ran every Codex turn at `medium`. The REPL command `/effort [<level>|default]`, in both the Rust and
  the TypeScript REPL, shows or changes it from the next turn; `/effort
  default` works on any model. A turn at another effort than the last does
  not reuse the last turn's warm Codex session, because the Codex profile
  carries the effort. The posture line names the effort on a Codex model; the
  Rust REPL's line after a command shows `runtime-default effort` when the
  session names a Codex model and set none. The optional `[codex] reasoning_effort` key in `~/.dyfj/config.toml`
  (env `DYFJ_CODEX_REASONING_EFFORT`) sets the default; without it the default
  stays `medium`, which the runtime now reports as `codexReasoningEffort` in
  `runtime/status`. Any other level is refused by the command line, the turn
  request and the config loader, before a turn runs. An effort on a model off
  the Codex route is refused by the command line when it names that model, and
  otherwise by route resolution before the turn starts. A `/model` switch to
  such a model clears it. The launcher passes `--effort` to the Rust REPL.

- **Tests that agent shells cannot reach the runtime socket unprompted.**
  Whatever connects to the Workbench runtime's Unix socket acts as the
  operator: it can answer approvals and stop the runtime. Three checks cover
  the routes an agent's shell commands run on:
  - **Native `bash`, allowlist route.** `bash-socket-reach.test.ts` checks
    that the read-only allowlist asks before each listed Unix-socket client
    form (`dyfj`, `nc`, `ncat`, `socat`, `curl --unix-socket`, script
    interpreters, `env`/`exec` wrappers, and chains that end in one), and that
    the refusal comes from the rule that should refuse it: the reason names
    the client, or for `git -c` and a pipe to `nc`, the git or pipe rule. It
    also runs the allowlisted readers (`cat`, `head`, `tail`, `wc`, `grep`,
    `rg`, `sed -n`, `ls`) that are on PATH against a live socket inside the
    workspace, fails if one could not execute, and checks that none connects;
    a reader missing from PATH is skipped with the reason. These checks cover
    the classifier only: a call the operator approves is outside them, and a
    command added to the allowlist later needs its own review.
  - **Native `bash`, srt sandbox route.** New checks in
    `srt-sandbox.integration.test.ts` run `node` and `nc -U` in the sandbox
    against a live socket at the default runtime path
    (`<HOME>/.dyfj/run/workbench.sock`) and inside the writable worktree. The
    same command run outside the sandbox must connect (the control); inside
    it must not, and `node` must report `EPERM` or `EACCES`.
  - **Codex route.** `codex-seatbelt-socket.test.ts` is a canary. It runs the
    pinned Codex executable's `codex sandbox` in workspace-write mode, the
    mode the route asks codex-acp for, with a Codex home of its own. It does
    not go through codex-acp. At both socket locations, `node` and `nc -U`
    must connect with the sandbox's network access on (the control) and must
    not connect with it off, where `node` must report `EPERM`. The canary runs
    on macOS only (Seatbelt); Codex's Linux sandbox is not checked.

  Each containment check fails on a build opened up to allow the connect:
  `nc` and `dyfj` added to the allowlist, srt's `allowAllUnixSockets`, or
  Codex's `network_access`. No product code changes.

- **Read a session's recorded turns and tool events from the CLI.**
  `dyfj sessions show <session> --events [--json]` (accepting a bare session id
  or a `workbench-<id>` slug) queries `events/query` over the local Unix socket
  (up to 1,000 events, marking `truncated` when that limit is reached) and
  projects the returned events into ordered turns and tool events, for both
  external-agent and native turns. Each turn shows first-line previews of the
  turn's first recorded `session_start` content and last recorded
  `agent_response` or `model_response` content as persisted (sliced to 1,024
  characters before cutting at the first CR or LF, turning tabs into spaces,
  stripping other C0/DEL/C1 control characters, scrubbing credential-shaped
  text, and clipping to 200 UTF-8 bytes including any trailing ellipsis) and a
  reconstructed tool-evidence summary line (sharing the receipt formatter for
  non-unavailable ACP turns); each tool event checks that `toolHistoryValid` is
  not `false` and that non-empty string `toolName` and `toolCallId`,
  plain-object `toolArguments`, string `toolResult`, and boolean `toolIsError`
  are present (including on `acp.history_unavailable` gap rows, rejecting rows
  that fail that check as `malformed`) and shows its outcome (`recorded`,
  `partial`, `rejected`, or `unavailable`), tool name, and, when supplied by
  the projection, kind, title, status, gap reason code, and checked input
  preview bounded to 240 UTF-8 bytes (including any trailing ellipsis; 272
  characters and 64 steps are traversal thresholds after which the walk stops
  reading further array elements, object property values, or child objects,
  while JSON string escaping on a kept slice can briefly exceed 272 characters
  before control-character stripping and 240-byte clipping, and V8's `for...in`
  still lists a visited object's own keys up front, bounded on the wire by the
  UDS transport's 16 MiB frame limit and for ACP records by the 4 KiB / 64-node
  history argument bound), while values rejected by the credential-shape or
  size checks at capture/record time stay absent.
- **A sandboxed session can read its model catalog.** A new builtin tool,
  `workbench.models`, lists the runtime's active model catalog: each model's
  slug, provider, tier, access modality and price per million input and
  output tokens, for up to 200 of the rows `dyfj models` lists. It is offered on loopback
  companion turns, needs no approval, and shows no base URL, API kind or
  config value. When the catalog cannot be loaded it lists the built-in local
  models and says so, without the store's error. Before, a model whose bash
  commands run in the tool sandbox could not list the catalog at all, because
  the sandbox denies the runtime socket. The tool is not in the `tools/list`
  listing, which builds its catalog without the model reader.
- **`dyfj` inside the tool sandbox fails in one line.** When it runs under the
  srt sandbox (`SANDBOX_RUNTIME=1`), the launcher no longer tries to autostart
  a runtime, which failed with `cannot create lock file`. A failed connect
  there (a refused, denied or missing socket, not a timeout) is reported in
  one error line that names `workbench.models` (`dyfj status` still prints
  `runtime: unreachable` first). Other failures get the message they get
  outside the sandbox.
- **The 1,000-line module limit now covers the Rust crates.** The
  `arch.imports` lane counts the lines of the `.rs` files under `core/`
  (skipping `target/` directories beside a `Cargo.toml`, and symlinked directories below `core/`) and fails on one over 1,000 lines unless
  `scripts/arch-size-exceptions.json` records it. Three REPL modules were
  already over and are recorded at their current sizes: `commands.rs`,
  `main.rs` and `link.rs`. A recorded Rust module fails the lane when it
  is larger than its recorded size, or when it falls back under the limit and its entry is left in. Rust
  functions are not measured. No Rust file was split.

- **A running turn is legible from the Rust REPL, and a finished one shows
  its evidence.** A long turn used to look like a stall: one `· working…`
  line, then nothing during a provider call or a slow command. On a terminal
  the REPL now keeps a status line under the turn, redrawn every second, that
  says what it waits on and for how long (`… waiting on <model> 47s · turn
  1m12s · step 3 · 5 calls`, `… running bash npm test 2m05s`), and adds `no
  runtime event for <time>` after 30 s of silence that began after the
  current wait did (during a plain long wait, the wait's clock already shows
  it). It is never drawn over
  streamed text and is erased before any other output. Tool lines name what
  each call acted on (`✓ read_file src/a.ts (5ms)`) and mark with `!` a call
  that ran but whose result reports a problem (`! bash npm test (3.2s) ·
  exit 1`); the started line is left to the status line on a terminal, so
  each call is one line in scrollback. Every turn closes, before its receipt,
  with an evidence summary from the runtime's tool frames rather than the
  model's account: calls by outcome, with a `bash` or `git` call that exited
  non-zero or timed out counted as a failed command (`2 commands failed (exit
  7; timed out after 3000ms)`) and a command whose exit status was not
  reported, as an older runtime's are not, counted as `reported no exit
  status` and marked `?` rather than as ok, wall time, files the file tools
  wrote, each command with its exit status, the calls that went wrong, and
  the files no command reported exit 0 after; a command cut short is listed
  as `reported no completion`. It never calls a command a passing check, and it
  ends by saying it does not check the reply's claims; a turn with no tool
  calls says the reply is the model's own account. `/evidence` lists every
  call of the last turn with when it started and ended, and works while the
  runtime is disconnected. On the external-agent (ACP) route the status line
  names the agent's tool call in progress (`external tool` when it has no
  title or name) and a line marks each one's end,
  and the evidence records those calls, marked as the agent's own report.
  A turn the runtime settles as cancelled ends with `turn cancelled`.
  Durations over a second read as seconds. The TypeScript client's tool lines
  name the subject and status too. `prototype/testing/probes/long-turn/`
  holds a scripted turn and a pty driver that run all of this against a
  disposable runtime.

- **Stream frames carry the turn they belong to.** A `stream` notification
  now includes the `turnId` the `turn` request named. The Rust REPL drops a
  frame tagged with another turn's id, so a late frame from a turn the
  operator abandoned is no longer shown under the next turn. Untagged frames
  from an older runtime are rendered as before.

- **Tool frames say what a call acted on and how a command exited.**
  `toolCallStarted` and `toolCallCompleted` carry an optional `subject`, the
  first string argument the durable `tool_call` event keeps (redacted
  arguments are never the subject; a command that redacts every argument has
  none), single-lined, scrubbed and capped at 120 bytes. A completed call
  that ran without a tool error carries an optional `resultStatus` when its
  result opens with a `bash` or `git` exit status (for `git`, also after its
  one-line subdirectory notice) or a tool's `error:` reply,
  reduced as the log reduces a failure reason. A redacted result contributes
  only the runtime-written exit status line, or the fixed `did not run` when
  the command replied `error: …` instead (its runner threw, its working
  directory was refused, or its arguments failed validation); the reply's
  text is never shown. `isError` is unchanged: a
  non-zero exit or a `not found` reply is still output the model reads, and
  the runaway-spend check still treats it so.

- **A turn that stops at the output limit says so (BIT-811).** A reasoning
  model that spent its whole per-call output budget on reasoning ended its
  turn with an empty reply and nothing reported why, though `dyfj exec --json`
  did show `stopReason: "length"`. The human-readable receipt now adds a
  `Stop:    output limit reached (0 out, 10 reasoning)` line for a `length`
  stop, and both REPLs print `turn stopped at the output limit` when a turn
  ends at the limit with no reply.

- **Scripted model reasoning and finish reasons (BIT-852).** The loopback model
  supports reasoning text and token counts in streamed and buffered replies,
  text replies ending with `stop` or `length`, and explicit tool wire names
  even when the request offers no tools. Disposable-runtime JSON scripts accept
  the same fields.

- **Disposable runtime instances (BIT-847).** `prototype/scripts/scratch-runtime.ts`
  starts and stops an isolated Dolt-backed runtime with a scripted loopback
  model, prints its CLI environment, and records an `exec` reply and receipt
  with commands and commit for a teardown evidence block. The golden harness
  shares its boot path. Dolt fixture children use an isolated HOME with Dolt
  metrics disabled, so no background `dolt send-metrics` process writes into
  the fixture root while it is removed.

- **`dyfj status` reports the Dolt store's state (BIT-832).** A refused
  login or an unreachable server used to show only when a turn failed.
  `runtime/status` now runs one `SELECT 1` through the runtime's own guarded
  pool and reports `store: { state }` as `ok`, `refused` (with the configured
  user the pool's `DoltLoginRefusedError` names) or `unreachable` (any other
  failure, or no answer before a 1500 ms timer fires). The probe never
  rejects, keeps at most one query outstanding (a call made while a timed-out
  query is still pending waits on that query again rather than starting
  another), and reports no driver text or error message. `dyfj status` prints `dolt ok`, `dolt REFUSED the login for user
  "<user>": check DOLT_USER and DOLT_PASSWORD`, or `dolt unreachable: is the
  Dolt server running?`, and prints no Dolt line for a server that reports
  no store.

- **`publish/push` ships a gated ticket (BIT-786).** A ticket `publish/start`
  brought to `ready` is pushed with the operator's `push` command and then has
  its pull request opened with `open_pr`; a ticket left `pushed` by a failed
  pull request retries only that step, never pushing the same commits twice.
  The push is final — a push that fails moves the ticket to `failed` with
  `failedPhase: "push"` — while a pull request that fails leaves it `pushed`
  and retryable. The pull request URL `open_pr` prints is recorded on the ticket
  and shown by `publish/status`. The tool calls `runPush` (BIT-830).
  - **The approval binds the commit through the arguments.** The verdict carries
    only the command id, call id, title and arguments, so the tool requires
    `ticket`, `repository`, `branch`, `head` and `report`, each copied from
    `publish/status`, and refuses the call unless every one equals the ticket's
    pin exactly; for a `ready` ticket it also re-reads the layout and refuses a
    repository, branch or commit that moved. A refusal before the approval prompt
    raises no prompt, and the executor checks again afterwards because the ticket
    and the layout can change while a prompt is open.
  - **It asks every time and is never granted for the session.** The command
    is not grantable, so the prompt offers no session grant, and its envelope
    declares `write.external` with external network: it publishes to the remote.
  - **Registered only when both `push` and `open_pr` are configured.** Without
    the pair the publish group registers the same three tools as before.
- **`[publish]` accepts optional `push` and `open_pr` commands (BIT-829).**
  Both are argv arrays held to the same rules as `pre_gate` and `gate` — a
  literal `argv[0]`, no refused program, no shell reached through `env`, only
  the declared placeholders, no control characters, and the element and byte
  limits — and `PublishConfig` carries them as `push` and `openPr` only when
  they are configured. The two go together: a section with one and not the
  other is refused at load with a message naming the missing key, because the
  pair is one step the operator meant to configure. An absent pair changes
  nothing. Nothing reads the keys yet; the tool that does follows in a later
  change.
- **`publish/start` refuses a run that cannot start before asking for
  approval (BIT-826).** A command may now define a `precheck`, which the
  invoker awaits before the permission decision; a refusal, or a precheck that
  throws, fails the call as a deny (`policy:deny:precheck`) with no approval
  prompt. A returned reason is the command's own text; a thrown error's message
  gets best-effort host-path redaction. `publish/start` uses it to resolve the git
  layout and the implementer first, with the same resolver its executor uses,
  so a refused layout or a session with no implementer is reported without a
  prompt. The executor still resolves again after approval, because the
  layout can change while the prompt is open. `pathFreeReason` moved to the
  kernel so both can share it.
- **Host-side git layout reading for the publish tools (BIT-786).** The
  publish tools run outside the sandbox on a worktree a sandboxed command may
  have written to, so `readPublishGitLayout` reads the repository, git dir,
  branch and commit with system config disabled and a fixed list of
  program-naming keys overridden, and `publishChildEnv`/`publishGitEnvFor`
  carry the same overrides to child processes as `GIT_CONFIG_COUNT` entries.
  The operator's own `~/.gitconfig` is still read. Nothing calls this yet; the
  publish tools that do follow in a later change.
  - **Diff, filter and textconv drivers are not disabled, so the layout is
    checked against the sandbox policy instead of trusted.** It must be one of
    two shapes: a main checkout (`gitDir === commonDir === <workspace>/.git`,
    write-denied) or a linked worktree (`gitDir` exactly
    `<commonDir>/worktrees/<name>`, its `gitdir` file pointing back at
    `<workspace>/.git`), with every path realpath'd. The shared config and
    shared git dir must fall outside every write grant `compileWorkspacePolicy`
    compiles, and the shared config must contain no `include`/`includeIf` key.
    A repository with `extensions.worktreeConfig` on, read from the shared
    config alone, is refused. Every refusal is a `GitLayoutError`. The
    attribute sources are closed by `GIT_ATTR_SOURCE`, `core.attributesFile`
    and `GIT_ATTR_NOSYSTEM`; `$GIT_DIR/info/attributes` remains reachable.
- **Publish tools, first slice (BIT-823): start, status and cancel, for a
  host-side run of the operator's own gate.** With a `[publish]` section,
  `publish/start` runs the pre-gate then the gate detached and returns a ticket
  at once; `publish/status` reports the phase, the pinned
  repository/branch/commit, the report path, and - when a phase stopped the run
  - the reason and the first ten non-empty lines of the output it kept; it also
  says when the report file itself could not be written, including on a run
  whose phases both passed. `publish/cancel` stops the running phase's whole
  process group. Without the section no publish tool is registered. This slice
  has no push or pull request step of its own and registers no `publish/push`;
  what the configured commands do is the operator's choice.
  The default report path is now built from the resolved temp directory: on
  macOS the temp directory is under `/var`, a symlink, and the report
  directory check refused it, so no default report was ever written.
  - **Starting a gate asks the operator every time.** The gate runs the
    worktree's tests on the host, outside the sandbox — exactly the execution a
    planted test file would be reaching for. The approval prompt carries a
    static warning that the worktree's tests run on the host outside the
    sandbox, plus the optional tracker identifier; it is never grantable for
    the session, so a second start asks again. The prompt shows no commit - the
    pins are reported by `publish/status` - and the push approval in the next
    slice will bind the digest it binds as an argument re-checked against HEAD.
- **Host-side process runner and gate phases for the publish tools
  (BIT-825).** Libraries only; the tools that call them follow in a later
  change.
  - `startPublishCommand` spawns one operator command through the spawn
    guard, under a policy `publishPolicyFor` builds from the runtime's own
    plus the configured `[publish]` binaries, in its own process group. It
    keeps the last 256 KiB of output, decoding each stream so a character
    split across reads survives, and stops the whole group on cancel or
    timeout. A stopped run settles within a drain bound even when a process
    that left the group still holds its output pipes: the pipes are destroyed,
    that process is not killed, and the result, the failure reason and the
    report say it may still be running.
  - `runGates` runs the pre-gate then the gate for a ticket. It re-reads the
    git layout before each phase and again after the gate exits, before the
    ticket is marked ready: a repository, branch or commit that moved fails
    the ticket. A cancelled or expired ticket is retained, so each phase
    requires the ticket to still be in the phase about to start, checked
    immediately before the command is spawned.
  - The report file is created exclusively (0600, `O_EXCL`, `O_NOFOLLOW`) in
    a directory that must be the runtime's own uid with no group or other
    permission bits, must resolve to itself, and must be outside everything
    the session's sandbox can write, including srt's scratch directory; a
    directory it creates is 0700. It holds each phase's bounded, decoded
    output under a header naming the phase, with a note when earlier output
    was dropped, and is not filtered. A report that cannot be written is noted
    on the ticket beside its verdict.
- **Ticket registry and implementer lookup for the publish tools (BIT-824).**
  Libraries only; the phase runner and the tools that call them follow in
  later changes.
  - `PublishTickets` holds publish tickets in the runtime's memory, bounded
    per session and in total, and never persists them. A ticket pins a copy of
    the repository, branch and commit it was opened for. Only a running phase
    can fail, a cancel hook is refused for a ticket that has left the
    `pre-gate` and `gated` phases, and a hook that throws does not stop the
    state change. TTL expiry runs across every session before the total bound
    evicts anything.
  - `resolveImplementer` returns the sorted, distinct list of model slugs that
    ran a turn in a session, comma-joined, read from the session's own event
    log by doubling the page until an answer comes back short. It returns no
    value for a session that ran no model or whose list is over 256
    characters, and throws for a log past the scan cap. Naming the family is
    the operator gate's job.
- **`[publish]` config for the publish tools (BIT-822).** `[publish]` in
  `~/.dyfj/config.toml` declares the operator's pre-gate and gate commands as
  argv arrays; absent, the section loads as nothing, and nothing here names a
  private path. Loading refuses a template whose `argv[0]` is not a literal or
  is on a denylist of shells, `env` ahead of a shell, and runtimes that
  evaluate text (`node`, `python*`, `perl`, `ruby`); a control character; an
  undeclared or unbalanced placeholder; a flag carrying a placeholder without
  `=`; an element over 4096 bytes or a command over 8192 bytes; or a report
  path without `{ticket}` in its final component, or naming `{report}`, or
  carrying `..`. Filling a template refuses a value over 4096 bytes or with a
  control character, an expanded element or command over the same limits, a
  value that turns into a flag, an `argv[0]` or `env` chain that substitution
  made refused, and a report path that a value gives a `..` segment. The
  denylist matches basenames: it catches a shell string written where an argv
  belongs, not every program that can run one. Nothing reads the section yet.
- **The sandbox policy now write-denies the shared git dir's `config`,
  `config.worktree`, `hooks` and `info` (BIT-786).** A sandboxed command never
  needed to write them, and they are where a driver definition or hook would
  come from.

### Changed

- **The Rust REPL no longer prints every tool call by default (BIT-1095).** A
  long external-agent turn filled several screens with call lines before its
  reply. On a terminal, step headers, call starts, successful calls, plans and
  edit diffs now stay out of scrollback; the status line shows the running call
  and counts external-agent calls, which it did not before. Calls that failed,
  reported a problem, were not approved or reported no exit status still print,
  as do approvals and notices. `/evidence full` shows the last turn's
  external-agent inputs, edit diffs and latest plan, including edit details the
  live view never printed because they arrived after a call's start line.
  `/activity on`, or `DYFJ_ACTIVITY=on` at startup, prints every line as before.
  Output that is not a terminal still has every line.
- **Hosted ACP runtime grounding now notes HOME-relative SSH/keychain limits
  and local continuation (`BIT-1076`).** `buildAcpRuntimeGrounding`
  (`prototype/src/runners/acp/runtime-grounding.ts`) now tells hosted ACP
  sessions (both root and dispatched child turns) that under the isolated runner
  `HOME` and scrubbed environment, `~` points to the runner `HOME` and
  `SSH_AUTH_SOCK` is absent, so commands needing `~/.ssh`, an SSH agent, or
  HOME-relative keychain lookups (such as `git` over SSH) can fail even outside
  a network sandbox; it also directs sessions to keep stderr visible on failures
  and to continue local or bridged-tool work instead of stalling on an
  unavailable remote check. Because `prototype/src/acp-session-map.ts` hashes
  non-empty `systemPrompt` into `canonicalExecutionProfileDigest` and
  `canonicalResumeDigest`, previously saved ACP sessions start a fresh native
  session on their next turn rather than reusing earlier grounding. Updated
  `prototype/README.md` and `prototype/src/runners/acp/runtime-grounding.test.ts`
  (adding a 16-server loaded-turn headroom test). No runner isolation or
  environment-scrubbing code was changed, and the 4,096-byte UTF-8 ceiling
  constant is unchanged (leaving 387 fewer bytes of fixed headroom, with
  the existing MCP-server trimming path still enforcing the cap).

- **Thirteen dependency updates in one change (`BIT-1072`).** In the root npm
  workspace (`package.json`, `prototype/package.json`, and `package-lock.json`),
  `@types/node` moves from `26.6.11` to `26.6.12`,
  `@modelcontextprotocol/client` and `@modelcontextprotocol/server` move from
  `2.4.0` to `2.5.0` (updating shared `@modelcontextprotocol/core` to `2.5.0`
  and adding transitive `@opentelemetry/api` `1.9.1`),
  `@agentclientprotocol/sdk` moves from `2.12.0` to `2.15.0`, and `mysql2`
  moves from `3.24.6` to `3.26.6` (updating transitive `sql-escaper` from
  `1.5.2` to `1.10.5` and dropping `named-placeholders`). In `core/Cargo.lock`,
  `unicode-width` moves from `0.2.2` to `0.2.3`, `sha2` from `0.11.1` to
  `0.11.3`, `rand` from `0.10.4` to `0.10.5`, `tokio` from `1.54.1` to
  `1.54.2`, and `serde` (`serde_core`, `serde_derive`) from `1.0.229` to
  `1.0.230`. In `.github/workflows/`, `actions/setup-node` moves from `7.1.0`
  to `7.2.0` (`gate.yml`) and both `github/codeql-action/init` and
  `github/codeql-action/analyze` move together from `4.39.5` to `4.39.6`
  (`codeql.yml`).

- **A tool call's decision is planned in one function (`BIT-1005`).** The
  session-grant computation that sat inside the approval path in
  `prototype/src/tools/invoke.ts` moved to
  `prototype/src/tools/decide-tool-call.ts`, which returns one plan: the
  outcome, what decided it, the `authz_basis` string, the reason, the key a
  session grant matches, and the contract form of the grant an approval would
  offer. `sessionGrantKey` and the containment scope moved with it unchanged and
  `invoke.ts` re-exports `sessionGrantKey`, so existing imports resolve.
  `runApproved` reads the plan instead of computing the decision; the approval
  prompt, the deny path, the grant add and the executor call are unchanged.
  Every basis string, key and outcome is the one the runtime produced before.
  The context reaches the planner as it arrived - `invoke.ts` passes it through
  rather than spreading it, since a spread copies own properties only and would
  drop an inherited `loopback`. The registry the planner read travels back on the
  plan, so an approved grant lands in the store the lookup read rather than in a
  second read after the approval await.

  The offer is the new part: evidence beside the key, built from one
  `JSON.stringify` render of the grant tuple rather than from a second read of
  the arguments. Its `values` keep the declared values that match
  `SCOPE_VALUE_PATTERN`, where the key compares the whole selection as its JSON
  rendering, and its `exact_call` digest is `""` whenever canonicalization
  produced no usable result - a value past the serializer's budget or one it
  refuses to walk. This fallback applies after the key renders. Errors reading
  selected arguments or serializing the key still propagate before approval. An
  `exact_call` slot whose quoted strings alone are past the canonical character
  budget, counted in decoded code units, is not parsed: its digest would be `""`
  regardless, and parsing it first would build a multi-megabyte tree only to
  discard it. Because the bound counts content rather than text, a long slot
  that canonically renders short - a raw JSON number with thousands of trailing
  zeros, or a string written with an escape per character - is still parsed and
  digested. A slot the bound clears is parsed at most once.

  A denial carries a plan too, and the planner returns it before reading
  anything else: a refused call's plan reads no argument value, no registry, no
  containment scope and no scoping declaration. That limit is the planner's,
  not the invocation's. A failed pre-flight check and an unknown command return
  before the planner, so neither carries a plan.

  The planner's cases live in `decide-tool-call.test.ts` (the decision),
  `decide-tool-call-evidence.test.ts` (the offer), `decide-tool-call-once.test.ts`
  (inputs read once), `decide-tool-call-order.test.ts` (read order) and
  `invoke-denial.test.ts`, over builders in
  `prototype/testing/builders/tool-call.ts`; `invoke.test.ts` keeps its cases as
  they are on `main`. The planner asks nobody and records nothing; `runApproved`
  acts on the plan, and no producer writes a record from it or from the
  approver's verdict yet. An executor that throws `CommandExecutionError` still
  returns a recorded invocation; any other exception propagates.
- **The Codex ChatGPT route runs on `@agentclientprotocol/codex-acp` 2.14.1
  (`BIT-1060`).** `prototype/package.json` and `CODEX_ACP_VERSION` move from
  `2.12.1` to `2.14.1`; `package-lock.json` resolves the adapter's
  `@openai/codex` `^0.177.3` range to `0.177.3` (up from `0.172.0`) and its
  `@agentclientprotocol/sdk` `~2.14.0` range to `2.14.0` (up from `2.9.1`),
  while the runtime's own `@agentclientprotocol/sdk` pin stays at `2.12.0`.
  Manual inspection of the `2.14.1` `dist/index.js` bundle confirmed unchanged
  ACP v1, `session/load`, and `sessionCapabilities.systemPrompt` advertisement,
  `INITIAL_AGENT_MODE` (`workspace-write`), `authentication/status` (`chat-gpt`),
  `_meta.terminal_output_delta` / `_meta.terminal_exit` metadata keys,
  `CODEX_CONFIG` `mcp_servers` projection, `CODEX_SAVED_APPROVAL_OPTION_IDS`,
  and `McpToolReporter`'s `{server, tool, arguments}` raw-input shape.
  `McpToolReporter` changed its emitted title from `mcp.<server>.<tool>` to
  `<server>: <tool>`; `acp-tool-evidence.ts` retains that title while redacting
  arguments and results when `rawInput` carries `{server, tool, arguments}`
  (covered with an arbitrary server name and a non-MCP control in
  `prototype/src/acp-tool-evidence.test.ts`).

- **The Tier 0 local default moves from `llama.cpp` to oMLX (`BIT-1047`).**
  Added `"omlx"` to `openAICompatibleLocalProviders`
  (`prototype/src/providers/openai-compatible/providers.ts`) so `omlx` models
  dispatch through `openAICompatibleAdapter` with `"local"` access modality on
  loopback URLs, and added `127.0.0.1:8000` and `localhost:8000` as static
  `local-model` entries in `RUNTIME_NET_GRANT_TABLE`
  (`prototype/src/config/runtime-policy.ts`). Switched the built-in local
  default (`prototype/src/providers/registry/local-defaults.ts`), Tier 0
  preference chain (`prototype/src/providers/registry/routing.ts`), fresh model
  catalog (`schema/catalog/001_models.sql`), forward migration
  (`schema/migrations/032_models_omlx_local_default.sql`), and manual local
  diagnostic examples (`prototype/examples/`) from
  `llama-cpp/qwen3.6-35b-a3b` on `http://localhost:8080/v1` to
  `mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit` on
  `http://localhost:8000/v1` (262,144 context window, 8,192 max output tokens,
  `resident_ram_gib = 32.0` weights footprint excluding KV-cache growth,
  `reasoning = FALSE`, capabilities `["text","code","tools","long-context"]`).
  Migration `032` omits `active` from `ON DUPLICATE KEY UPDATE`, transfers any
  operator `active = FALSE` from `llama-cpp/qwen3.6-35b-a3b` to the replacement
  row, and deletes `llama-cpp/qwen3.6-35b-a3b`; existing databases should apply
  migration `032` when upgrading so any prior deactivation transfers instead of
  the built-in oMLX row overlaying onto an unmigrated catalog. `llama-cpp`
  (port `8080`), `ollama` (port `11434`), and `mlx-lm` (port `18080`) remain
  supported local providers in the adapter and static loopback egress allowlist
  for operators who insert explicit rows in `models` and select them with
  `--model`, set `[companion] default_model`, or mark the oMLX row
  `active = FALSE`.

- **The Rust REPL (`dyfj-repl`) visually separates operator input from replies
  and renders Markdown output (`BIT-1024`).** On interactive terminals when
  `NO_COLOR` is unset or empty, `core/dyfj-repl/src/style.rs` and
  `core/dyfj-repl/src/terminal.rs` draw a dimmed full-width horizontal divider
  above the prompt, highlight the `dyfj ❯ ` prompt (bold green) and operator
  input (bold bright white) via `rustyline`'s `Highlighter` while leaving
  approval prompts unhighlighted, and dim startup, activity, evidence, and
  receipt lines. `core/dyfj-repl/src/markdown.rs` and `markdown_layout.rs` add
  a block-buffered `pulldown-cmark` (`0.13.6`, `default-features = false`, with
  `unicode-width` `0.2.2`) renderer. It runs `approval::visible_text` both
  before parsing and on parser-decoded payloads (dropping `\r` and replacing
  other literal and entity-decoded control characters except `\n`/`\t` with
  `U+FFFD`), flushes at blank lines, ATX headings, and closed code fences
  (64 KiB stream buffer cap, splitting oversized deltas and unbroken
  lines on UTF-8 code-point boundaries), wraps prose within terminal
  width (up to 104 columns), lays out column-wrapped GFM tables within terminal
  width (up to 140 columns, falling back to wrapped key-value rows when columns
  exceed terminal width), keeps fenced code blocks verbatim in cyan, and emits
  OSC-8 hyperlinks for allowlisted `http(s)://`, `mailto:`, and single-slash
  POSIX path targets on color TTYs (falling back to bounded `label (target)`
  text for non-OSC-8 targets while omitting `javascript:`, `data:`, and
  `vbscript:`). Non-TTY and `NO_COLOR` sessions omit the added SGR/OSC-8
  styling and dividers and keep the plain `dyfj> ` prompt; replies are still
  rendered and wrapped as plain-text Markdown.

- **The Codex ChatGPT model catalog advances Astra and Sol to the GPT-6.2
  generation (`BIT-1022`).** Migration
  `schema/migrations/030_models_codex_gpt62_generation.sql` and
  `schema/catalog/001_models.sql` add `codex-chatgpt/gpt-6.2-astra` (272,000
  Codex context window; 128,000 max output inferred from the API model card)
  and `codex-chatgpt/gpt-6.2-sol` (500,000 Codex context window; 128,000 max
  output inferred from the API model card), carry any `models.active = FALSE`
  flag from `codex-chatgpt/gpt-6-astra` and `codex-chatgpt/gpt-6.1-sol` onto
  their replacements for catalog-routed `--model` selection, and remove those
  two superseded slugs (use `codex-chatgpt/gpt-6.2-astra` and
  `codex-chatgpt/gpt-6.2-sol` instead). `codex-chatgpt/gpt-6.1-terra` and
  `codex-chatgpt/gpt-6-luna` remain in the catalog unchanged. The bare
  `--runner codex-chatgpt` fallback default moves from
  `codex-chatgpt/gpt-6.1-terra` to `codex-chatgpt/gpt-6.2-sol` (runtime
  `CODEX_CONFIG` model, recorded `runner.modelSlug`, and explicit-runner
  paid-consent preflight; as before, `--runner codex-chatgpt` uses its static
  fallback descriptor rather than reading `models.active`). Source verification
  is recorded in `schema/catalog/VERIFICATION-2026-12-01.md`.

- **The Codex ChatGPT route runs on `@agentclientprotocol/codex-acp` 2.12.1
  (`BIT-1021`).** `prototype/package.json` and `CODEX_ACP_VERSION` move from
  `2.5.0` to `2.12.1`; `package-lock.json` resolves the adapter's `@openai/codex`
  `^0.172.0` range to `0.172.0` (up from `0.165.0`) and its
  `@agentclientprotocol/sdk` `~2.9.1` range to `2.9.1` (up from `2.1.0`), while
  the runtime's own `@agentclientprotocol/sdk` pin stays at `2.7.0`. Manual
  inspection of the `2.12.1` `dist/index.js` bundle showed unchanged ACP v1 and
  `session/load` advertisement, `_meta.terminal_output_delta` /
  `_meta.terminal_exit` metadata keys, `McpToolReporter`'s
  `{server, tool, arguments}` raw-input shape, `CODEX_CONFIG` `mcp_servers`
  projection, and saved-approval option IDs (`CODEX_SAVED_APPROVAL_OPTION_IDS`);
  this change adds no new automated tests asserting those bundle internals.

- **The configured tool-step limit is a soft limit.** `[agent] max_tool_steps`
  and `DYFJ_MAX_TOOL_STEPS` set the count a turn starts with, not the count it
  must stop at; a productive turn may now run to the ceiling. A configuration
  that relies on the fixed limit can restore it with
  `[agent] step_extension = false` (`DYFJ_STEP_EXTENSION=false`).
  `[agent] max_tool_steps_ceiling` and `DYFJ_MAX_TOOL_STEPS_CEILING` keep their
  meaning and are the hard bound, and both it and the absolute bound rise:
  `max_tool_steps_ceiling` defaults to 128 and every tool-step setting is now an
  integer from 1 through 256, where 64 was the bound. The default soft limit
  stays at 32. The turn result and receipt gain `agent.softToolSteps` and
  `agent.stepStopReason`, absent when they would say nothing the effective limit
  does not, so a turn inside its soft limit reads exactly as it did.

- **An explicit session tool-step limit is a hard cap.** `--tool-steps N` and
  `/steps N` stay what they always were: the operator named a number, so the turn
  stops at it whatever its progress, and the posture line reads
  `N tool steps (ceiling M, hard cap)`. Progress-based extension applies to the
  configured default only. A turn request's own `maxToolSteps` takes the same
  path.

- **Repo context carries no assumptions about this repository (`BIT-983`).**
  The `ask` and `next-work` context loader no longer hardcodes this project's
  note paths (`notes/workbench-mvp-loop.md`, `notes/cost-visibility-surface.md`,
  `notes/events-as-substrate.md`) or its excerpt keywords. A selected workspace
  contributes what it actually has: its `AGENTS.md`, a README (Section 1 when
  the README has one, otherwise the README's head), the first project manifest
  that exists, and a compact excerpt of each. The loader's not-found error now
  reads `Could not find a workspace root from <dir>` instead of naming this
  product. The `.gitignore` entry for `.dyfj/` describes what it holds without
  naming a private store, and the `[dispatch]` config example uses a generic
  `~/worktrees` root.

- **Workspace grounding states bash's real containment and approval rule
  (`BIT-983`).** The companion grounding said `bash` is not sandboxed even when
  the `srt` sandbox or the isolated executor runs its commands, and it claimed
  a prompt is always asked. It now takes the route the `bash` tool resolves
  from the engine's ports and states, from the same text the tool's own
  description uses (`bashReach`, `bashApproval`), the reach that route has —
  the executor's workspace-and-scratch confinement with no network, the OS
  sandbox's write and domain limits, or the unsandboxed native route — and
  when it asks the operator: a sandboxed call runs unprompted under the
  operator posture on the local socket, a contained call only on the local
  socket with an attested, granted envelope and a deadline within it, and a
  native call except for the read-only allowlist under the operator posture on
  the local socket. Every exemption is loopback-only, so off the local socket
  each route asks. `route` is a required argument, so the text builder never
  reads the process environment. Covered by unit tests per route for both
  clauses and by a whole-turn case.

- **Sandboxed git writes in a main checkout (`BIT-980`).** On macOS (Seatbelt),
  Workbench now allows sandboxed `git add` and `git commit` in a normal main
  checkout through the native `git` tool, the Codex-bridged `git` tool, and
  sandboxed `bash` without requiring a linked worktree. Rather than
  write-denying the entire `.git` directory on macOS, the main-checkout sandbox
  policy write-denies `.git/config`, `.git/config.worktree`, `.git/commondir`,
  `.git/gitdir`, `.git/hooks`, `.git/info`, `.git/objects/pack`,
  `.git/objects/info`, `.git/packed-refs`, `.git/shallow`, `.git/worktrees`,
  `.git/refs/remotes`, `.git/refs/tags`, and `.git/refs/replace`. On Linux
  (`bubblewrap`), main checkouts keep the entire `.git` directory write-denied
  so read-only `git status`, `diff`, and `log` continue to work while sandboxed
  `add` and `commit` fail closed with a clear message. `publish` layout
  verification accepts trusted main checkouts on both platforms where `config`,
  `config.worktree`, `hooks`, `info`, `commondir`, and `gitdir` are
  write-denied. _Stated residuals in a macOS main checkout:_ a sandboxed
  command can still modify other local branch refs under `.git/refs/heads/*`,
  `HEAD`, and `.git/refs/notes/*`, and in repositories using
  `extensions.refStorage=reftable` the `refs/remotes`, `refs/tags`, and
  `refs/replace` path denies do not apply; linked worktrees continue to isolate
  writes to the single checked-out branch ref. `docs/agents/rooms.md` now keeps
  this repository's linked-worktree workflow rule harness-neutral, with
  Workbench-specific sandbox and workspace documentation in `README.md`.

- **Display-only ACP message breaks (`BIT-925`).** A change of message ID
  separates streamed agent messages with a blank line, topping up existing
  newlines; recorded response text and durable resume remain unchanged.

- **Explicit host-gate session grants (`BIT-954`).** Operators can list
  `gate/start:full` in `[approvals] session_grantable` to offer a session grant
  on its approval prompt. The first run still asks. After a grant, subsequent
  full runs execute worktree code on the host without another prompt until the
  session ends, with a distinct authorization basis. No other command or mode
  is eligible.

- **Two-pass text-first transcript reconstruction and unlabelled complete
  transcripts on external-agent sessions (`BIT-939`).**
  `reconstructAcpContinuityPrompt` (`prototype/src/external-agent-runtime.ts`,
  with two-pass selection helpers in
  `prototype/src/runners/acp/continuity-reconstruction.ts`) selects operator and
  agent text before tool calls so recorded commands on a busy turn no longer
  crowd out the operator's request for that turn or earlier conversation:
  - **Complete transcripts carry no shortened label.** When
    `turnCapDroppedMessages` is zero and the complete, unlabelled transcript
    passes every pairing, byte, argument-complexity, and credential-shape check
    and fits `MAX_RECONSTRUCTED_PRIOR_MESSAGES` (32) and the 60,000-byte ACP
    prompt limit, the whole history is sent with no shortened label regardless
    of the size of its oldest exchange, including when the operator's prompt
    leaves less room than the shortened label would take.
  - **Text pass, then tool pass.** Otherwise a newest-to-oldest text pass keeps
    the newest unbroken run of operator and agent text that fits 32 prior
    messages (tool results and agent messages with tool calls and empty text do
    not count), `MAX_HISTORY_MESSAGE_BYTES` (32 KiB), and the 60,000-byte
    prompt limit measured with that text and no tool calls, defining the kept
    span and leaving out everything older. Structural pairing is checked across
    the whole kept span, and a newest-to-oldest tool pass then adds whole call
    groups inside the kept span while total prior messages shown stay at most
    32, per-field byte bounds hold, and the prompt with that group added fits
    the 60,000-byte limit. A session whose text fills the 32-message bound
    sends no tool calls.
  - **Marks, header label, and receipt count.** Inside the kept span, each run
    of one or more consecutive left-out call groups with no shown text between
    them is marked at that place by `[Tool calls left out: <n>]` with no text,
    argument, result, name, or id from any left-out call. When any tool call in
    the kept span was left out, `shortenedTranscriptHeaderLines` adds
    `Tool calls left out in shown part: <n>. Tool calls shown: <m>.`,
    `ReconstructedAcpContinuity` reports `toolCallsLeftOut`, and when above
    zero `runner.continuity` adds `toolCallsLeftOut` and the receipt text adds
    `, <n> tool calls left out in shown part` (both omitted when zero).
    `leftOutCauses` keeps its existing codes (`turn_cap`, `message_limit`,
    `byte_limit`, `prompt_limit`) without duplicates, and every call group
    reached by the tool pass still runs malformed-record, argument-complexity,
    and credential-shape checks before prompt-limit measurement while unreached
    call groups are neither rendered nor sent. Neither the Rust REPL, the
    TypeScript client, the turn footers, nor `continuityReconstructing`
    changes.

- **Shortened reconstructed transcripts on external-agent sessions (`BIT-924`).**
  When a session's external-agent handle is gone and prior messages exceed a
  reconstruction size limit, `reconstructAcpContinuityPrompt` now walks prior
  messages from newest to oldest one whole exchange at a time (one operator
  message, or one agent message with all of its paired tool results) and keeps
  the newest contiguous part that fits the 32-message bound, per-message and
  per-tool-field byte bounds, and the final 60,000-byte ACP prompt limit
  (including the header, shortened-transcript label, history-omission notice,
  and dispatched-child context line when present). When not even the newest
  exchange fits, Workbench sends the operator's prompt with the shortened
  header and no transcript rather than failing the turn, failing on size only
  when the operator's prompt and framing alone exceed the prompt limit.
  `buildConversationMessages` also reports how many prior messages its 10-turn
  cap dropped without changing what native model routes receive, and that count
  reaches reconstruction. Whenever any prior message was left out, fixed header
  lines tell the agent that the transcript is shortened and give the left-out
  and shown counts with no text from left-out messages, `runner.continuity`
  adds `priorMessagesLeftOut` and `leftOutCauses` (`turn_cap`, `message_limit`,
  `byte_limit`, `prompt_limit`) while `priorMessagesProjected` and
  `toolExchangesProjected` count what was sent, and both the TypeScript client
  and Rust REPL footers append `(shortened, <n> left out)` after
  `reconstructed <n>msg/<m>tool`. On a reconstructed turn carrying a
  history-omission notice, both the notice and `historyOmission.projectedPairs`
  count the tool pairs that are sent (`toolExchangesProjected`). Engine-built
  turns with nothing left out keep their existing prompt, receipt, and footer.
  Every exchange that is sent has passed the pairing, malformed-record,
  argument-complexity, and credential-shape checks, and a failed check fails the
  turn; an exchange left out for the message limit or a byte limit is not
  checked further and is never sent, whereas an exchange that passes every check
  and is then left out for the prompt limit has already been checked so a failed
  check on it still fails the turn. `AcpSessionHandleMap` also removes the
  unread `idleTtlMs` entry field and measures aborted-turn `elapsedMs` from its
  injected clock.

- **Longer interactive Codex idle continuity and idle-session eviction at
  capacity (`BIT-924`).** `AcpSessionHandleMap` now arms each released handle's
  idle timer from the idle limit of its most recent turn rather than one fixed
  5-minute TTL for every entry. Interactive turns on `codex-chatgpt` (neither
  one-shot via `releaseExternalAgentSession` nor dispatched child turns) keep
  their handle warm for `[codex] interactive_idle_seconds` in
  `~/.dyfj/config.toml` (an integer from 60 through 86400 seconds, default
  14400, 4 hours); out-of-range or non-integer values fail config loading with
  an error naming `[codex].interactive_idle_seconds`. One-shot turns,
  dispatched child turns, and other runners keep the 5-minute idle limit, and a
  later dispatched turn on an interactive session resets its idle limit to 5
  minutes. The 8-session capacity bound stays in place (closing entries
  included): when `acquire` needs a new entry at capacity and at least one
  entry is idle, it closes the idle entry with the earliest idle deadline
  within the shutdown close bound, writes one content-free runtime log line,
  and starts the new session; active entries are never closed for capacity,
  `acquire` still throws `AcpSessionCapacityError` when no entry is idle or
  when that close fails or times out, and a later turn on an evicted or
  idle-expired Workbench session still reports `reconstructed`.

- **Readable external-agent permission prompts in the Rust REPL (`BIT-926`).**
  Prompts name the session's model when available, show received input fields
  in full with decoded strings and marked continuation lines, and explain
  each offered permission option. Nonempty invalid selections get another
  attempt, up to three attempts total; empty input still rejects immediately.

- **Nine dependency bumps in one change (BIT-860).** The runtime's own ACP
  client moves from `@agentclientprotocol/sdk` 1.8.0 to 2.1.0, the version the
  Codex adapter already carries. SDK 2.0 removed the legacy connection classes,
  which the client does not use, and the default protocol stays ACP v1.
  `@modelcontextprotocol/client` and `@modelcontextprotocol/server` move from
  2.3.1 to 2.4.0, and the transitive `node-forge` from 1.4.0 to 1.4.2. In
  `core/`, `rustyline` moves from 18.0.1 to 19.0.0, `tokio` from 1.53.3 to
  1.54.1, `uuid` from 1.28.0 to 1.29.0, `rustls` from 0.23.45 to 0.23.46 and
  `libc` from 0.2.190 to 0.2.191. Every version is at least five days past
  its release.

### Fixed

- **Rust REPL input redraw tracks terminal resizes without duplicating wrapped
  prompt lines (`BIT-1069`).** `core/dyfj-repl/src/terminal.rs` now retains a
  `rustyline` `ExternalPrinter` handle on the terminal thread for the editor's
  lifetime (treating only `ENOTTY` on non-TTY or unsupported streams as an
  expected fallback and failing terminal startup on other pipe setup errors) so
  `PosixRawReader` waits via `select()` over both `stdin` and its internal
  `SIGWINCH`/`SIGINT` pipe. Previously, `rustyline` blocked in bare `read(2)` and only noticed `SIGWINCH` on `EINTR`, which POSIX signal delivery
  in the multi-threaded Tokio process rarely delivered to the terminal thread;
  narrowing a pane or window while a prompt was open left `rustyline`'s column
  count stale so per-keystroke highlighting redraws cleared too few rows past
  the visible right edge and duplicated the prompt downward. Real-PTY
  regression tests (`core/dyfj-repl/tests/pty_wrap_redraw.rs`) verify fixed-width
  wrapping and backspacing (both ordinary and `/friction` drafts) as well as
  open-prompt and mid-draft terminal resizes.

- **Catalog-routed external-agent sessions restore their recorded model on bare
  follow-up turns (`BIT-1039`).** Configuring a catalog ACP model (such as
  `codex-chatgpt/gpt-6.2-sol`) as the runtime default and starting a session
  without an explicit `--model` previously succeeded on Turn 1 and failed on
  Turn 2 with `SessionRunnerNotRestorableError`, because `agent_response`
  omitted `model_id` and `events.latestRun` treated every `agent_response` as
  an unrestorable runner. `resolveRoute` (`prototype/src/engine/route.ts`) now
  carries `catalogModelSlug` for catalog-selected ACP routes into
  `runExternalAgentWorkbenchRuntime` (`prototype/src/external-agent-runtime.ts`),
  which records `model_id` on `agent_response`. `latestRun` in both
  `prototype/src/store/dolt-readers.ts` and `prototype/src/store/memory-store.ts`
  now filters `agent_response` to completed stop reasons (`stop`, `length`, or
  `tool_use`, matching `provider_call` and `model_response`) and restores
  `{ kind: "model", slug }` when `model_id` is a non-empty string. For turns
  written after this change, `sessions/inspect` reports `model` (and
  `runner: null`) and a bare follow-up `turn` RPC restores the recorded catalog
  slug rather than falling back to the configured default (refusing if that
  slug was later deactivated or removed from the catalog). Explicit `--runner`
  turns and older `agent_response` rows with `model_id = NULL` continue to
  return `{ kind: "runner", profile }` and refuse bare resume with
  `SessionRunnerNotRestorableError`.

- **Instruction trust binds to the workspace a Codex turn actually launches in
  (`BIT-982`).** Route resolution answers the trust question before the paid
  preflight runs, and the launch happens after it, so anything that moved the
  path in between - a symlink swapped while the operator sat at the approval
  prompt - could let a decision made about a trusted directory stand for a
  directory whose profile declines. The route-time decision now names the
  canonical workspace it was made for, the ACP runtime re-checks that decision
  against the workspace it finally resolves, before it binds tools or starts
  the agent, and a decision about a different directory is refused rather than
  reused. A workspace that cannot be canonicalized as a directory is never
  elevated.

- **Workspace profiles apply on the Codex route too (`BIT-982`).** A turn's
  workspace profile is now resolved before the ACP route's instruction-trust
  check, so the Codex ChatGPT route and the native route reach the same
  decision: a profile that elevates its workspace's instructions is
  honored where the global setting declines, and a profile that declines them
  refuses the route where the global setting elevates. Only a loopback caller
  is ever eligible, and an unresolved workspace is never elevated. The same
  resolved section now decides the gate and dispatch tools a Codex turn is
  offered, so a profile-only gate no longer disappears on that route and a
  profile's dispatch roots replace the boot-time `[dispatch]` instead of being
  ignored. A workspace no profile matches keeps the global sections.

- **A `[[workspaces]]` profile at the filesystem root covers its descendants
  (`BIT-982`).** A profile whose `path` is `/` matched only `/` itself: the
  descendant test appended another slash and looked for `//`. It now treats the
  root as its own prefix, so such a profile covers every workspace without a
  more specific profile, and any deeper profile still wins.

- **Run roles keep the runtime's own executables as runners (`BIT-982`).** The
  effective policy's run list gave every entry the tool role once workspace
  profiles could add programs, including the runtime's own executable and the
  configured `DYFJ_NODE_PATH`, which had been runners. Only a program a
  workspace profile declares is a tool; the two runtime entries are runners
  again.

- **A restrictive workspace policy fails closed in the sandbox (`BIT-982`).**
  When a workspace's profile cannot be resolved for a sandboxed command - its
  `sandbox.require_worktree` or `sandbox.deny_read` lookup rejects - the
  command is now refused instead of running with that restriction dropped. Both
  settings can only take capability away, so a failed lookup no longer
  resolves to the permissive answer. An allow-domain lookup keeps the
  conservative direction and adds nothing on failure, so the run keeps the
  narrower allowlist.

- **A workspace profile beneath a symlinked directory matches once created
  (`BIT-982`).** A profile whose `path` does not exist at boot is canonicalized
  from its nearest existing ancestor with the missing suffix rejoined, so a
  profile under a symlinked parent still matches the directory after it is
  created, instead of silently falling back to the global sections.

- **A successful linked-worktree commit no longer reports a ref-lock error
  (`BIT-959`).** Git's commit path (2.56.1) deletes `AUTO_MERGE` after the
  commit via `sequencer_post_commit_cleanup`, and the files ref backend takes
  the shared `packed-refs` lock while setting that transaction up, before it
  decides whether a packed transaction is needed at all. The sandbox grants a
  linked worktree writes to its own branch ref, its lock and its reflog, and
  denies the rest of the shared git directory, so that lock attempt fails and
  git prints `Unable to create '<git dir>/packed-refs.lock'` while still
  exiting 0. The `git` tool now drops that one line from the standard error of
  a sandboxed `commit` run that exited 0, and only when the reason is a sandbox
  denial (`Operation not permitted`, `Read-only file system`, `Permission
  denied`). Standard output is never filtered, so a `diff` context line that
  looks like the diagnostic survives verbatim. A stale lock, any other git
  error, a non-commit subcommand, an unsandboxed or isolated-executor run, and
  every failed, timed-out or signal-killed run keep their lines. The denial
  itself is unchanged: the shared `packed-refs` file stays write-denied, and
  the srt policy is untouched.

- **Accurate REPL reconnect notice for runner sessions (`BIT-957`).** After a
  runtime restart, an open REPL reports that a runner session resumed, names
  the runner that records no model, and says the next turn uses this REPL's
  model. Inspection failures still report that the session could not be read
  back; startup without an explicit model still refuses runner sessions.

- **Installed sandbox version in status (`BIT-973`).** The boot and posture
  lines now name the installed srt version, so dependency bumps no longer
  leave the sandbox label behind.

- **Sandbox-safe test fixtures (`BIT-958`).** Tests create temporary directories
  under the gate's socket-safe `TMPDIR`. The real-driver refused-connection
  test probes loopback binding and reports a skip on sandbox `EPERM`, while
  CI keeps the coverage. Transport tests that require a Unix socket likewise
  report refused binds through the existing probe. A static gate check rejects
  hard-coded `/tmp` temp creation and TCP binds without a probe-backed skip.

- **Node lane supervision checks and cleanup (`BIT-964`).** The hung Node
  test checks process-listing access before starting a lane and reports failed
  liveness probes. Cleanup kills the fixture's recorded process group before
  scanning command lines and attempts directory removal even if the scan fails,
  preserving both test and cleanup errors.

- **Lane-supervision test cleanup survives a refused `ps` (`BIT-948`).**
  Lane-supervision tests fail before starting fixtures when `ps` is refused.
  Fixture groups are registered independently of recovery records and killed
  on assertion failure or SIGINT/SIGTERM, even when process listing fails.

- **Local `diff.whitespace` range checks cover untracked files (`BIT-952`).**
  `git diff --check` inspects only tracked paths, so a new file with trailing
  whitespace or a trailing blank line passed a local gate run before `git
  commit` and failed `diff.whitespace` afterwards. In non-authoritative local
  runs, `diff.whitespace` now also checks untracked, non-ignored files under
  the existing untracked inventory and per-file byte bounds (`readUntrackedFile`,
  reading symlink target text without following links), piping non-empty reads
  to `git diff --no-index --check` against `/dev/null`. Findings report the
  existing `diff.whitespace/*` rules with path and line number only, never line
  content, and inventory or per-file bounds that cut coverage short fail
  closed. Authoritative CI range checks remain unchanged.

- **Terminal command evidence on the Codex route (`BIT-936`).** ACP capture
  accepts streamed terminal output and exit metadata in the shape emitted by
  codex-acp 2.5.0. Otherwise complete calls can be recorded with `exitCode` and
  `output`, including an exit with no text. Accumulation and assembled output
  remain bounded; cut or unfinished calls remain gaps. Non-MCP calls reject
  malformed terminal values or credential-shaped content in each chunk of
  terminal text, and the kept output; MCP results retain the existing
  redaction. Fixture tests cover the protocol parser and stored events. The
  maintainer verified terminal command evidence in an acceptance test with
  real agent turns on the `codex-chatgpt` route with adapter 2.5.0.

- **External-agent receipts in the Rust REPL (`BIT-927`).** Each footer now
  shows the routed model or runner profile, reported session cost or cost
  basis, agent-reported tokens, context-window use, continuity and native
  session state, recorded tool-evidence counts, history omissions and elapsed
  time when available. The startup posture identifies external agents from
  the runtime model catalog. Subscription quota is labelled without estimating
  a dollar cost; missing fields do not invent numeric values.

- **The CLI's busy spinner no longer redraws over an open approval prompt
  (BIT-906).** While a mid-turn approval prompt waited for an answer,
  incoming `agentProgress` events, visible runtime events and streamed output
  each restarted the spinner, and its line erase hid the prompt's choices.
  The spinner now has a `hold()`: the approval handler takes it before the
  prompt and releases it after the answer, and `start()` does nothing while
  a hold is open. This change covers the TypeScript CLI only.

- **`scratch-runtime.ts down` checks the supervisor's start time, and `up`
  survives a restrictive umask (BIT-851).** `up` records its own process start
  time (`ps -o lstart=`, in UTC) in the state file. Before signalling, `down`
  compares that value with the recorded PID's current start time, and refuses
  a PID whose start time differs, such as one reused by another process. A
  state file written before this change has no start time, and `down` refuses
  it; stop such an instance by hand. The `ps` calls in
  `up` and `down` run with `PATH=/bin:/usr/bin`, because the `lstart` format
  differs between BSD and procps-ng `ps`. `up` sets its umask to `077`
  before it creates anything, so under a restrictive umask such as `0777` its
  directories are still created usable, and new files and directories get no
  group or other access unless a process sets it explicitly. The umask is
  inherited by the Dolt and engine processes that `up` starts.

- **The CI gate's Dolt install retries transient release-download failures
  (BIT-893).** Both gate jobs (`full-gate` and `macos-portability`) fetched the
  pinned Dolt archive with one `curl` attempt, so an intermittent upstream
  HTTP 504 failed the required check on changes unrelated to it. The download
  now retries up to four times on any error, with a 20-second connect timeout,
  a 180-second limit per attempt, no retry scheduled once 600 seconds have
  elapsed, and a 15-minute timeout on the install step that bounds the whole
  download. An outage that outlasts that budget
  still fails the job. The archive is also cached with `actions/cache` (pinned
  by commit digest) under a key naming the Dolt version, platform and pinned
  SHA-256; a run that restores the entry skips the download. The committed
  digest is checked before unpacking whether the archive was downloaded or
  restored from the cache. A restored archive that fails the check fails the
  job; it does not fall back to a fresh download.

- **A one-shot `dyfj exec` releases its external-agent session (BIT-872).**
  A one-shot `exec`, `ask`, or `-p` turn left its external-agent handle idle
  for the idle TTL. The resident-session bound is eight, so a run of one-shot
  turns then failed once that many handles were still live. A one-shot turn
  now closes that session's idle handle before the receipt returns, while
  the session lock is still held. Cleanup waits for every matching entry
  still retained — an idle handle, a close already in progress, or a
  retained entry whose close failed — and reports failures from those
  waits. A receipt for a finished turn is returned only after that wait.
  A TTL close that failed but already removed its entry is not reported by
  the one-shot turn, and its slot is free. A close that fails and leaves
  the handle alive keeps its slot, and a finished turn does not return its
  receipt. The slot is free once teardown removes the handle. If the
  client leaves during the turn or during that close, the
  slot can stay occupied after the disconnect. A one-shot turn that fails
  requests that same close before the error returns. If the close also
  fails, the turn's error is the one returned and the slot may still be
  held. An
  interactive turn does not release its handle; that idle handle stays until
  the idle TTL, a runtime stop, or a later one-shot turn on the same session.
  An idle session keeps its slot while a client can still resume the live
  handle, and capacity still fails closed without evicting such a session.
  If the close fails after the turn finished, the turn does not return the
  receipt. A close error that is already a domain error is reported as that
  error; any other close error on a finished turn is reported as a fixed
  message that names restarting the runtime.

- **The Codex runner can run `npm` and `npx` (BIT-872).** The profile wrote
  a private `node` shim and no private `npm` or `npx` shim. `/usr/bin` and
  `/bin` were already on `PATH`, so an `npm` there could still be found.
  When an `npm` or `npx` beside the selected Node passes the check below,
  the runner writes a private shim for it in the runner bin. The check uses
  ordinary owner, group, and other mode bits for this process's effective
  credentials, not the real user and group ids and not access-control lists,
  and both the sibling path and its canonical path must be free of comma and
  colon. A missing sibling, a sibling
  whose mode bits do not let those credentials execute it, or a sibling whose
  path or canonical path contains a comma or colon does not get a new shim.
  A shim already in the runner bin for that name is removed, so a later
  profile does not keep the previous Node's `npm`. `/usr/bin` and `/bin`
  stay on `PATH`. Selecting Node does not add that executable's directory;
  an operator-selected toolchain directory can still be that parent. The
  profile still builds. The child `HOME` stays the dedicated runner
  home, and the allowlisted environment does not name the operator's
  `~/.dyfj/config.toml`.

- Hosted reasoning-capable models now default to a 32,768-token output cap,
  bounded by the catalog limit, and use low reasoning effort where the
  provider and catalog support it. This reduces the chance of spending the
  whole cap on reasoning before answering. OpenAI requests that offer tools
  ask for `none` effort only when `reasoning_effort_control` is enabled.
  `dyfj models` shows the effective default cap and effort, including that
  tool-call exception. Existing databases need
  `024_models_reasoning_effort.sql` for the corrected effort-support flags
  and the 16,384-token provider limits for Muse Glimmer and Qwen3 Next Instruct.
- **The publish tool tests wait for a detached run's report work
  (BIT-841).** `publish/start` runs its phases detached and closes the
  report file after the last phase is recorded. Three tests in
  `publish.test.ts` started a run and returned without waiting for it,
  and the file's settle helper waited only for a ticket's phase to turn
  terminal, which a report append or close can still follow. Under
  parallel load that in-flight file work was still live when the file
  ended, and the per-file handle check reported it (`FSReqPromise`) and
  failed the file intermittently. The three tests now wait before they
  assert; a fourth, which asserts the immediate reply first, waits
  afterwards pass or fail; and the helper waits until each ticket is terminal and
  neither an `FSReqPromise` nor a `CloseReq` resource is live (a pending
  file-handle close reports as the second). The handle check itself is
  unchanged, and no product code changed.

- **ACP tool calls are recorded one by one, and the receipt says why any
  captured call was not.** Recording an external agent's tool calls was all-or-nothing: one
  call with a missing or oversized `rawOutput`, a credential-shaped value or
  an unfinished status dropped every call in the turn, and the receipt read
  only `ACP tool evidence: unavailable (0/7 calls recorded)`. Workbench now
  judges each call on its own. A call that passes every check is still
  persisted as a replayable request/result pair. Any other call is persisted
  as a gap marker (`acp.history_unavailable`) that keeps those of the call's
  id, tool name, kind, title and status that passed the bound, sanitizing and
  credential-shape checks, and one fixed reason code
  (`missing_raw_input`, `missing_raw_output`, `oversized_input`,
  `oversized_output`, `malformed`, `credential_shaped` or
  `incomplete_status`). A partial call also keeps its checked input, and an
  oversized output is kept cut to the 8 KiB bound and ends with a truncation
  marker, unless the credential-shape gate rejects it. That gate matches a
  fixed set of credential patterns and reads each output whole before any
  cut, as it is, as stored and with every backslash removed, and again in
  those forms after each of up to four passes of JSON string escape
  decoding (a credential hidden by more than four levels of `\u` escapes is
  not caught), so a credential field inside command output, such as
  embedded JSON or a quoted assignment, is caught wherever it sits in the
  output when one of those readings shows it. At capture, a call whose raw
  input or output the gate still matches after its last patch keeps
  neither raw field (a later patch that replaces the matched field with a
  clean value clears the match); a match in the id, name, kind or title is
  found when the call is prepared for persisting (the name is checked both
  as received and with its `acp.` prefix) and makes it a rejected gap
  without that field. The check's working memory is bounded by the ACP stream's
  per-message limit rather than by the 8 KiB kept, and a rejected call
  keeps no raw value. Replay still withholds every gap marker. The receipt line
  names the counts by outcome (`ACP tool evidence: 5 recorded, 2 partial
  (missing_raw_output), 0 rejected of 7`), the terminal footer adds the
  partial and rejected counts, and the turn result's `runner.toolEvidence`
  gains a `partial` status, `partialCalls`, `rejectedCalls` and per-reason
  tallies (`partialReasons`, `rejectedReasons`). Evidence reads `unavailable`
  only when no call could be attributed, as on an aborted turn.

- **Spend, paid-model and runner refusals say how to proceed.** These
  refusals named the condition and stopped: `Budget exceeded [turn_limit]:
  ...`, `Budget ceiling confirmation declined: approval needs an interactive
  terminal` (what a `dyfj exec` without a terminal got whenever its turn
  would cross a limit), `Paid inference consent declined: paid inference was not
  approved for this turn`, `codex-chatgpt requires explicit workspace trust`,
  `Model "…" does not support fast speed tier`, and the external-agent
  session's `session busy`, `ACP session capacity reached` and `ACP session
  map is shut down`, and an unavailable workspace. Each now ends with the next
  step: the `--budget-*` flag (and `/budget` command) for the limit
  concerned, or the `[budget]` default; for a spend approval without a
  terminal, the flag of every limit it crosses that this client knows
  (`raise each crossed limit: --budget-turn, --budget-day`, since each one
  blocks a retry), and a count of the limits the runtime named that this
  client does not know (`2 more are unknown`, up to `9+`), all within the
  runtime's 200-byte reason cap;
  `--approve-paid` (in the REPL, `/model <slug> --approve-paid`);
  `DYFJ_TRUST_WORKSPACE_INSTRUCTIONS=1` and a runtime restart; dropping
  `--fast`; waiting, ending a session or restarting the runtime; checking the
  workspace path. A tool approval without a terminal keeps its reason, which
  is what the model is told. What each policy decides is unchanged.

- **A config.toml parse error names its line and column, not the file's
  contents.** `dyfj start`, the runtime's boot line and the launcher relayed
  the TOML parser's whole message, which quotes the lines around the error,
  so whatever those lines held reached the terminal and the autostart log.
  The error is now `config: failed to parse config.toml at line 3, column
  10; fix the TOML syntax there, or move the file aside to run on the
  defaults`, built from fixed text and the parser's numeric position alone;
  a parse error without a position says only that the file did not parse.

- **The launcher says when the dependencies are not installed.** A checkout
  whose `node_modules` was missing, or stale after a pull changed the pins,
  printed Node's `ERR_MODULE_NOT_FOUND` stack trace for the first import
  that failed. The launcher now runs `prototype/scripts/dependency-check.ts`
  (Node built-ins only) after its Node version check and prints, for example,
  `dyfj: the dependency ulid is not installed, so the client and runtime
  cannot load; run npm ci in <repository root>, then retry`, or names the
  installed and pinned versions of a mismatched package, or a package whose
  installed `package.json` cannot be read. It compares versions only for
  exact `x.y.z` pins, and checks direct dependencies, not the lockfile.

- **An autostart that fails without a stated reason shows the log's last
  lines.** `dyfj start` reported a config file it could not read (for example
  a directory at `~/.dyfj/config.toml`) as `could not start local runtime:
  [Error, 40 bytes]`, and the launcher only pointed at the log. `dyfj start`
  now relays the config error's own line, which also says what to do (`make
  it a regular file you can read, or move it aside to run on the defaults`),
  and the launcher and the Rust REPL relay that line; control characters in
  a config error's line are removed. When the log states no reason, the
  launcher prints its last 20 lines since the autostart, read from the end of
  the log, with ASCII control characters other than tab and newline removed,
  including after `runtime is not answering`.

- **A failed `dyfj exec --json` turn is a JSON document.** A consumer
  reading stdout got an empty document and had to scrape stderr for the
  reason. A failed `--json` turn now prints `{"error": "<reason>"}` on stdout
  (the stderr line without its `dyfj: ` prefix), keeps the stderr line, and
  still exits 1. Golden scenarios 06 and 07 record the new stdout.

- **A turn that fails on an error Workbench did not write says so, and what
  to do.** Any foreign error at the turn seam (a driver's, a dependency's, a
  lost stream channel) reached `dyfj exec` and the REPL as `[Error, N bytes]`
  with no next step, and the runtime log as a bare `[turn-error] Error`. The
  `turn` handler now raises `UnexpectedTurnError`: `The turn failed on an
  unclassified error (Error, N bytes); its message is withheld. The runtime
  log records its class, and its code when it has one. Retry the turn; if it fails again, run dyfj
  status ...`, and logs `[turn-error] Error (code=…, errno=…, syscall=…)` with
  those fields only when they are well-formed literals (and the same for one
  level of an `Error`'s `cause`), never the message.
  When the launcher says where the runtime log is (`DYFJ_RUNTIME_LOG`), both
  clients append `(runtime log: <path>)`, control characters removed, to a
  failure that points at the log,
  and the TypeScript client names that file for a runtime that hung up
  mid-request instead of `~/.dyfj/log/`. After a failed turn the Rust REPL says `no tools ran before
  the turn failed` instead of calling a reply that never came the model's own
  account.

- **A runtime that closes the connection mid-request is named as such.** A
  runtime that stopped or crashed during `dyfj exec` (plain or `--json`) left
  the client printing `[Error, 17 bytes]`. A request the other end hangs up
  on now fails with `PeerClosedError`, and the TypeScript client prints `the
  runtime at <socket> closed the connection before it answered: it may have
  stopped or crashed. Run dyfj status ...`; a reset or broken pipe on the
  socket reads the same, and a socket the client may not open says
  `permission denied`. The Rust REPL still reports such a turn as `turn
  interrupted: the runtime disconnected before it finished`.

- **An external agent's failure says what to do.** A `codex-chatgpt` turn
  whose ChatGPT sign-in had expired reached the CLI and the REPL as `[Error,
  51 bytes]`: the adapter's `auth_required` answer to the prompt was
  discarded, and every ACP runner error was masked as a foreign error. The
  runner now maps ACP's `auth_required` (JSON-RPC -32000) on `session/new` or
  the prompt to `The Codex runner's ChatGPT sign-in is missing or has expired.
  Sign its home in again with cd prototype && npm run codex-chatgpt-login,
  then retry the turn`, reports any other agent error by its JSON-RPC code
  without its text, and its own errors (`ACP prompt timed out`, a protocol
  limit) now cross the turn boundary as their messages.

- **A model list served from the built-in rows says so.** When the runtime
  cannot load its catalog, `models/list` still lists the built-in local
  models and now carries `catalogUnavailable`, the loader's failure as
  summarized for the wire: the store's own message for a failure the Dolt
  pool names, otherwise only the error's class and size. `dyfj models`
  prints it on stderr, and the Rust REPL prints it before refusing a
  `--model`, `/model` or resumed model as unknown, which it used to do with
  no hint that the catalog had not loaded.

- **A runtime that cannot boot says why, and the launcher relays it.** A
  socket path longer than macOS's 104-byte `sun_path` made the runtime die
  with an uncaught `listen EINVAL` stack trace in the autostart log, the
  client report `[Error, N bytes]`, and the launcher probe for about 20 s
  before saying only `runtime is not answering — check <log>`. The launcher
  now refuses such a path before spawning (`The socket path <path> is 122
  bytes; this system allows at most 103. Choose a shorter socket path with
  --socket or DYFJ_SOCKET ...`), and the runtime and the client report the
  same for a path that reaches them. A socket the runtime cannot bind for
  another reason (a missing directory, permission, a file in the way) names
  the path and the error's code, with a description for the codes it knows. Any boot failure whose message Workbench wrote is
  now one `dyfj runtime: failed to start: <reason>` line with no stack trace;
  when an autostarted runtime exits before it answers, the launcher stops
  waiting at once and prints `dyfj: the runtime exited before it answered:
  <reason>` and the log path. The Rust REPL, waiting for a runtime that
  failed to restart, shows that same line in preference to the log's last
  line that mentions an error.

- **A Dolt store Workbench cannot use says why.** A
  stopped `dolt sql-server`, a wrong `DOLT_HOST`/`DOLT_PORT` or an unknown
  `DOLT_DATABASE` used to fail a turn with a misleading `Model not found:
  <model>` (the catalog had silently fallen back to the built-in local rows)
  or `[Error, N bytes]`, and `dyfj status` called every one of them
  `unreachable: is the Dolt server running?`. The store's pool now reports
  each as a message that names the configured endpoint or database and the
  fix (`Dolt is not answering at 127.0.0.1:3306 (connection refused). Start
  the Dolt SQL server (dolt sql-server), or check DOLT_HOST and DOLT_PORT
  ...`; `The Dolt server has no database "x". Check DOLT_DATABASE ...`), a
  missing model over a fallback catalog leads with that cause, and `dyfj
  status` gains a `dolt has no database "x"` line. A refused login for the
  `root` fallback says `DOLT_USER is not set, so the runtime tried to log in as
  "root"`. A refused login also no longer crashes the runtime at boot with a
  stack trace: the boot-time column check now recognizes the pool's own
  login error as an unusable store, as it already did the driver's, so the
  runtime boots and `dyfj status` reports the refusal. A model not in the
  catalog now says to run `dyfj models` and pick one with `--model`,
  `/model` or `DYFJ_WORKBENCH_MODEL`. A Dolt user without a grant the
  runtime needs is named too: a refused write (or Dolt's generic error for a
  refused read) fails the turn with `Dolt refused a statement for user "x":
  it lacks a grant this runtime needs ...` instead of `[Error, 37 bytes]`,
  and a boot whose user can see none of a canonical table (which
  `information_schema` hides without a grant) names the tables and both
  causes, a schema never applied or a missing grant, instead of listing
  every column of them as needing a migration.

- **`scratch-runtime.ts evidence` before any `exec`** prints the same "No
  recorded turn" notice `down` prints, instead of failing with a raw `ENOENT`.

- **Isolated Dolt fixture teardown (BIT-854).** Dolt children run with
  `DOLT_DISABLE_EVENT_FLUSH`, so no detached event flush writes into the
  fixture HOME while its root is removed. A failed removal lists what is still
  under `home/.dolt`.

- **Forced conclusions end tool use (BIT-601).** The agent loop drops and
  logs structured tool calls returned by any forced no-tools conclusion,
  without executing them or requesting approval.

- **Disposable runtime lifecycle (BIT-847).** Startup cleanup covers temporary
  root preparation, and state and evidence files are explicitly set to mode
  `0600` independently of the invoking shell's umask.

- **A publish gate's `git diff` runs again (BIT-834).** Every publish child
  ran with `diff.external` set to an empty string, which git takes as a
  program named "" rather than as no external diff, so a pre-gate or gate
  whose `git diff` reached the external driver died with `external diff died`
  after its tests passed. The override is removed. An external diff driver is
  in the same class as the diff, filter and textconv drivers the layout checks
  already cover: its config sources are config the sandbox cannot write and
  the operator's own global config, and `GIT_EXTERNAL_DIFF` is not in a
  child's environment allowlist. A test runs a real `git diff` in the
  environment a publish child gets.
- **A refused Dolt login at session open names the credential (BIT-809).** A
  wrong `DOLT_USER` or `DOLT_PASSWORD` failed every turn before the model call
  and reached the operator as `turn failed: [Error, 29 bytes]`, because the
  driver's message is a foreign error and `summarizeError` correctly withholds
  it. The Dolt pool now recognizes the driver's refused-login error by its
  `code` (`ER_ACCESS_DENIED_ERROR`) or `errno` (`1045`) — never by matching
  message text — and raises a `DoltLoginRefusedError`, a `DomainError`, in its
  place from `execute`, from `getConnection`, and from a borrowed connection's
  `execute`. Its message names the user from the pool's own resolved
  configuration and points at `DOLT_USER` and `DOLT_PASSWORD`; it carries
  neither the password field nor the driver's text. Every other connection or
  query failure propagates unchanged and keeps its existing treatment at the
  turn boundary.
- **Anthropic cache traffic now prices at the model row's own catalog cache
  rates (BIT-788).** Cache reads and 5-minute cache writes were charged at
  fixed multiples of the row's input price — reads at 0.1x, writes at 1.25x —
  and the row's `cost_cache_read` and `cost_cache_write` were ignored. The
  published multipliers are not uniform: cache reads are 0.1x input on most
  models and 0.05x on a few, so a fixed multiple prices every row it does not
  fit. `claude-sonnet-5-5` is such a row: its catalog price is $0.10/MTok, and
  the 0.1x rule charged $0.20/MTok, doubling every cache read on it. A turn
  that reported both cache figures therefore had its cost, this turn's spend
  and the session's spend misstated with it; the route a request took did not
  change.
  - The cost now reads `costCacheRead` and `costCacheWrite` from the row. A row
    that declares neither prices cache traffic at its input rate. The call is
    already answered when it is priced, so refusing there would discard the
    record of spend already incurred; the fallback never understates a cache
    read and can understate a cache write. Every Anthropic row in the catalog
    declares both prices, so no shipped row takes the fallback.
  - The four Anthropic catalog rows were re-checked against Anthropic's
    pricing page. `claude-fable-5`, `claude-opus-5` and `claude-sonnet-5-5`
    match, including `claude-sonnet-5-5` at $0.10/MTok cache read, so no
    catalog value changed. `claude-haiku-5-5`'s stored prices match its higher
    tier only: Anthropic prices it by prompt length, at $0.10/$0.50 in/out and
    $0.01 cache read up to 100,000 prompt tokens and $0.50/$2.50 and $0.05
    above it. The catalog stores the higher set, so a prompt under the
    threshold is priced up to 5x too high. A row holds one number per field
    and the tiering is not modelled.
    `schema/catalog/VERIFICATION-2026-10-29.md` records the source, the fetch
    date and every figure.

- **On every turn after the one that ran them, calls to a command that
  declares `redactArguments` were replayed to the model with `[redacted]` as
  each argument value (BIT-818).** That declaration covers `web_search`,
  `web_fetch`, every external MCP tool and the bounded Linear create-issue
  tool. Cause: the durable `tool_call` event holds the sentinel for those
  arguments, and each turn rebuilds the model's history from that log, so the
  model read its own earlier calls as having sent `url: "[redacted]"` and
  could copy the pattern into new calls. This is the result case BIT-812
  fixed, left uncovered for arguments.
  - The session owners' in-memory tool history, which already kept a
    redacted result, now also keeps the arguments the model sent for a call
    whose command declares `redactArguments`. It is written by the step that
    ran the call, refused and failed calls included, and keyed on the
    declaration rather than on any tool's id. It shares the store's scope,
    bounds and lifetime: 64 sessions, 1,024 entries and 2,000,000 characters
    per session, oldest dropped first, memory only, readable only in the
    clearance scope that recorded it, and lost on restart.
  - The durable `tool_call` event is unchanged and still stores
    `[redacted]`.
  - A redacting call with no saved arguments — a restart, an evicted entry,
    or a turn with other clearance — is replayed with the single argument
    object `{"_withheld": "arguments not kept in session history"}`, not the
    sentinel. The whole object is replaced rather than only the redacted
    keys, so the transcript does not say which argument was sensitive.
  - The decision is the command's, never the value's. A later turn rebuilds
    its history before its own registry exists, so it keys on the command id
    (`web_search`, `web_fetch`, `mcp.*`), and a test builds the real catalog
    and requires that rule and the `redactArguments` declarations to agree in
    both directions. A command that declares no argument redaction replays
    the arguments it was given unchanged, `"[redacted]"` included when the
    model really did send it.

- **On every turn after the one that ran them, bash, git, Linear, MCP and web
  results reached the model as the bare text `[redacted]` (BIT-812).** Cause:
  each turn rebuilds the model's history from the durable event log, and for
  these `redactResult` commands the log's `tool_call` event holds only the
  redaction sentinel, which the rebuild replayed as the result. The model
  then reported test counts and outcomes it had never seen. The redaction
  rule itself was not matching too broadly; the durable form was also the
  model's history.
  - The session owners now keep a copy of each such successful result, as
    the turn that ran it added it to the model's transcript, and a later
    turn replays that copy. It is kept in memory for the engine's lifetime,
    like the session grants, and never written to the store, events,
    receipts or logs, so a restart loses it; the durable `tool_call` event
    is unchanged and still holds `[redacted]`. It is bounded to 64 sessions,
    each holding at most 1,024 results and 2,000,000 characters of keys,
    clearance scopes and result text, with the oldest session or result dropped first. A
    result is keyed by its turn's trace id and its call id, and is returned
    only to a turn with the same clearance (transport, authentication and
    authorization basis) as the turn that recorded it.
  - When the copy is not available (the engine restarted, the entry was
    evicted, or the turn has other clearance), the model gets
    `[tool output not available: the output of this <command> call is not
    kept in session history (class: unpersisted command output). This text
    is not the command's output. Rerun the command to see it.]` in place of
    the bare sentinel. The line carries no byte count, so the sentinel's
    no-length property holds. A session event whose result is exactly
    `[redacted]` and not an error is treated as redacted, so older sessions
    get the line too.
  - The REPL never rendered persisted tool results, so it shows nothing new;
    the session-events read still returns the durable `[redacted]`.

### Added

- **A `provider_call` event records which upstream served the call and the
  provider's generation id for it (BIT-562).** An aggregator can serve the
  same model from several upstreams, and a prompt cache belongs to one
  upstream, so the same request routed elsewhere reads nothing and pays full
  input price. The event's `provider` column names the configured provider
  (an aggregator stays `openrouter`); the new `upstream_provider` and
  `provider_generation_id` columns name what answered. The OpenAI-compatible
  reader keeps the response's top-level `provider` and `id` when it reports
  them — in the buffered response and in the streaming frames, taking each
  value from the first frame that carries it — and ignores a value that is
  absent or not a string. Both are bounded (64 and 128 bytes) and stripped of
  control characters before they reach the row. They are null when no usable
  value was kept: the provider named none, or what it named did not survive
  sanitizing. A call that throws before returning a result records neither
  field; a response that names its upstream records it, whatever its finish
  reason.
  `/receipt steps` appends the serving upstream to each call's line.
  Recorded only: an upstream is not yet pinned, and cache-sensitive routing is
  unchanged.

- **DeepSeek V4.1 Flash 1017 and GLM 5.3 in the model catalog (BIT-816).**
  `deepseek/deepseek-v4.1-flash-1017` (in $0.15 / out $0.60 / cache read
  $0.003 per million, 1,048,576 context, 393,216 output) and `z-ai/glm-5.3`
  (in $0.0699 / out $1.40 / cache read $0.0689, 1,048,576 context, 943,718
  output) both route through OpenRouter and record its model-level listing.
  Cache write is not published for either, so it is 0, as the `moonshotai/kimi-k3`
  row does. Sources and the upstream price spreads are in
  `schema/catalog/VERIFICATION-2026-10-28.md`.

- **The bash, git and file-write tools run their commands under Anthropic's
  sandbox-runtime (srt) on the Mac, and under the operator posture a sandboxed
  call runs without a prompt (BIT-662).** srt is a pinned dependency
  (`@anthropic-ai/sandbox-runtime` 0.0.81), used as a library: the runtime
  starts it once at boot and wraps each command with Seatbelt on macOS, or
  bubblewrap and seccomp on Linux. The runtime process itself is not
  sandboxed (macOS refuses a nested Seatbelt profile), so the BIT-663
  code-level seams remain its boundary.
  - What a sandboxed command can reach, per workspace: writes to the
    workspace, srt's scratch directory (`/tmp/claude`, which is `$TMPDIR` in
    the sandbox and holds npm's cache), `~/.npm/_logs`, and, in a linked git
    worktree, what a commit on the session branch needs: the shared object
    store, the worktree's own metadata, and the branch's ref, its lock and
    its reflog. The git layout, the session branch included, is the one the
    runtime found when it first ran a sandboxed command in that workspace;
    it stays pinned for the runtime's lifetime, so retargeting `HEAD`, or
    creating a `.git` pointer in a workspace that had no repository, does
    not widen a later call's writes. Other branches' refs, other worktrees' metadata,
    `packed-refs`, `rr-cache`, `.git/hooks`, `.git/config` and the four
    gitdir pointer files are write-denied. In a main checkout the whole
    `.git` is write-denied, and the git tool refuses `add` and `commit` there
    with a message to use a worktree. Reads of the standard tools'
    credential paths (`~/.ssh`, `~/.config/gh`, `~/.kube/config` and others)
    and of the runtime's directory (`~/.dyfj`, and `DYFJ_ROOT` when set)
    are denied, as is any path the operator adds under
    `[sandbox] deny_read`; that list adds to the built-in one and cannot
    remove from it. The network goes through srt's proxy, which
    allows `registry.npmjs.org` and any domain added under
    `[sandbox] allow_domains` in `~/.dyfj/config.toml`, and always denies
    `github.com`, `githubusercontent.com` and their subdomains.
  - The shared object store's packfiles and its `info` directory are
    write-denied, so packed history cannot be deleted or replaced.
  - Residuals: a sandboxed command can add, delete or overwrite loose (not
    yet packed) objects in the shared object store, which every worktree
    reads; it can retarget its own worktree's `HEAD`, and delete or recreate
    the session branch's ref. A credential file that is not on the deny list is
    readable, as it is to any process of the operator's uid. `/tmp/claude`
    is shared by every sandboxed command of the operator's user.
  - Approval: a sandboxed call is allowed with basis
    `policy:allow:sandboxed` when the turn is on loopback and the posture is
    `operator`; under `strict` it asks unless the operator allowed that exact
    call for the rest of the session. bash's read-only
    allowlist applies only on the native route.
  - Boot probe and fallback: at boot the runtime first connects to a local
    listener outside the sandbox, to show this bash can connect at all, and
    then runs three commands in the sandbox. A write inside a fresh directory
    must succeed, and a write outside it and a direct connect to a local
    listener must be refused.
    When `DYFJ_SANDBOX=off` is set, the platform or a dependency is missing,
    srt's scratch directory is not owned by the operator or is writable by
    group or others, or the probe fails, the sandbox is off and the tools
    take the native route, which prompts as it did before this change
    (bash's read-only allowlist and session grants still apply). The
    runtime's boot line, `dyfj status` and the posture line then show
    `sandbox OFF (<reason>): commands ask`; when it is on they show
    `sandbox srt 0.0.81`.
  - The escape: on the sandboxed route, bash takes `unsandboxed: true` with a
    required `reason`. That call runs on the native route, unsandboxed. It
    always asks, whatever the posture, with the reason in the approval
    prompt; it is never allowed for the rest of the session; and it is
    refused without a reason or off loopback.
  - The isolated machine's executor route (`DYFJ_EXECUTOR_SOCKET`) is
    unchanged and takes precedence when it is set.
  - `npm run test:sandbox-acceptance` in `prototype/` runs the dyfj
    repository's own `npm ci` under the sandbox; it is opt-in because it
    needs the network. `npm run test:fast` does not pass inside the sandbox
    yet: on macOS the sandbox refuses to run the setuid `/bin/ps` that the
    gate's lane supervision uses, and the gate sets its lanes' `TMPDIR` to
    `/tmp`, which the sandbox cannot write. Until that is fixed, an agent
    runs the gate through the prompted escape.

- **In the isolated machine, a granted envelope also covers file writes, and
  bash refuses a `timeoutSec` above its 120 s default instead of asking
  (BIT-796).** Before this, a granted envelope covered only bash and git,
  file writes always asked, and the bash description invited a `timeoutSec`
  above the envelope's deadline for a full test run, which then asked too.
  - On the executor route, bash's `timeoutSec` is capped at its 120 s
    default, in the schema and in the executor's own check. The attested
    envelope never allows a longer deadline, so a larger value is now refused
    as an invalid argument the model can correct, not an approval prompt. The
    description tells the model to omit `timeoutSec`. When the policy sets a
    lower time limit, a call the granted envelope would otherwise cover is
    refused the same way if its `timeoutSec` is above that limit
    (`policy:deny:envelope-limit`); a fixed deadline above it, such as git's,
    still asks. The native route keeps its 600 s ceiling.
  - On the executor route, `write_file` and `edit_file` write in the executor,
    as one `node` process, not in the runtime. The content reaches that
    process on its standard input, not in its arguments, which other users
    on the machine can read from `/proc`: the supervisor's exec request takes
    an optional `stdin` field for this. The executor's mounts and
    Landlock rules bound what the write can reach, as for bash. The path
    checks also run again inside it before the file is opened: a relative
    path inside the root, a real parent inside the root, no `.git` segment,
    and a final component that is not a symlink. They do not catch a
    directory swapped between the check and the open. The write tools are
    then covered by the attested envelope the same way bash and git are.
    The executor policy, and so its digest, is unchanged. One write takes at
    most 512 KiB of content, and a new file is created with no access for
    other users. `edit_file` still reads the file in the runtime, and
    refuses a file that is not a regular file or is larger than one write
    takes.
  - A `tool_call` event whose call needed approval now ends its `content`
    with `(asked: <basis>: <reason>)`, scrubbed and capped, whether the call
    was approved, granted for the session or refused. Tools that define their
    own event content keep it as it is.
  - `dyfj-l8 work`'s grant line names the four tools the envelope can cover,
    and the longest bash deadline, computed from the run's executor policy.

- **One spend check, with defaults sized for a typical implementation turn
  (BIT-785).** An ordinary implementation turn could stop several times for
  spend: at the runaway halt, derived as three times the $0.10 per-call
  limit, again each time that halt doubled, and at the $1.00 session limit.
  The two guards also printed different session figures.
  - One check now runs before every paid call. It measures five limits against
    actual recorded spend plus the call's estimate: per call ($0.50), turn
    ($4.00), runaway ($0.50 of spend since the turn's last tool step that made
    progress), session ($10.00) and day ($25.00). When one check crosses
    several limits they share one prompt, with one set of figures. The turn's
    entry check and the first call's check are separate, so a first call whose
    estimate grows past the level the entry approval stated asks again.
  - Tool progress is a tool call that is new in the turn and that the tool
    did not report as an error, or a write or edit that succeeded. Calls the
    tool rejects (invalid arguments, an unknown tool, a refused or denied
    call) and exact repeats since the last successful write or edit are not
    progress. A bash command's exit status
    and a "not found" reply from a file tool are tool output, not tool errors,
    so a new call that returns them still counts; the loop's existing repeat
    detection and the turn limit bound those turns.
  - An approval raises the per-call limit to twice the estimate for the
    session, the turn and runaway limits to twice the projection (spend plus
    the call's estimate) for the turn, and the session and daily limits to the
    projection plus one more session or daily limit. Each approval is kept
    with the limit it was given against, so a limit the operator changes
    afterwards is checked afresh.
  - `[budget] turn_limit_usd` and `runaway_stall_usd` (env
    `DYFJ_BUDGET_TURN_USD`, `DYFJ_BUDGET_RUNAWAY_STALL_USD`) configure the new
    limits. Both REPLs take `--budget-turn`, `--budget-session`,
    `--budget-day`, `--budget-per-call` and `--budget-runaway` for one
    session, show the limits under the posture line at start, and have
    `/budget` to show or set them. `runtime/status` reports the turn and
    runaway defaults. `sandbox/linux/l8-work.sh` passes `--budget-*` through
    to the REPL.
  - A test runs a synthetic 24-call implementation turn through the engine
    under the defaults and gets no prompt; a turn of failing calls still stops
    at the runaway limit.
- **Per-call usage on the turn receipt, and cache breakpoints on the
  Anthropic history (BIT-717).** A long agent-loop turn re-sent its whole
  history at full input price at every step: only the tool definitions and
  the system prompt carried a cache breakpoint.
  - The Anthropic request now also marks the last user message and the user
    message that ended the previous request, so a follow-up can read the
    earlier history from the prompt cache (the provider's 5-minute cache).
    A request that offers no tools is not marked; in the agent loop those
    are a forced conclusion and the step-limit handoff, whose prefix differs
    from the tool-bearing requests'.
    With the system prompt's, that is at most three of the four breakpoints
    the API allows. Apart from the markers, the messages are the ones sent
    before; a marked prompt string goes out as one text block. The digest that decides whether thinking blocks are
    replayed is taken without the markers.
  - The turn result's `tokens.steps` lists, in order, each agent-loop
    provider call whose usage was recorded: purpose, fresh input, cache
    read, cache write, output and cost. A call that failed before returning
    usage, and a context-compression call, are not listed. The field is optional; a
    runtime that predates it sends none.
  - Both REPLs add `/receipt steps`, one line per listed call of the last turn, and
    the receipt line adds `cached N%`, the share of the turn's input read
    from cache.

- **Work sessions in the isolated machine, and export of their commits
  (BIT-779).** The operator can seed a fresh run from a Mac branch, work in
  it through the Workbench REPL attached to the run's attested runtime, and
  take its commits back as a Mac branch.
  - `sandbox/linux/l8-seed.sh` seeds a run from a git bundle on stdin. It
    installs the run's own plans in `/etc/dyfj/l8/runs/<run>`, clones inside
    the run's executor with group-writable files, and installs npm packages
    from the lockfile with scripts off. A grant names one run's executor
    policy, so it does not carry to the next run.
  - `sandbox/linux/l8-work.sh` runs one session: the machine's session lock,
    the grant state, `dyfj-sandbox serve`, and the REPL in the operator's
    terminal, as the runtime's uid with no new privileges. When the session
    ends it stops the pair, removes both sockets and the runtime's delivered
    secret files, and releases the lock. `l8-work.sh stop` cleans up after a
    lost terminal.
  - `scripts/sandbox-runtime.ts` is the runtime's entry point in the machine.
    It sets the runtime's declared secret variables from the delivered files,
    never overwriting a non-empty variable, and runs the server with its idle
    stop.
  - `sandbox-export.ts` takes `--plans <dir>` for a work run, and `status`
    counts the uncommitted paths an export would leave behind.
  - `provision.sh` installs the REPL, and gives the local Dolt store the
    canonical schema and a least-privilege `dyfj_runtime` user whose password
    is made in the machine and handed to the runtime per session.
  - The work REPL is not sandboxed: it can read what the runtime's uid can
    read on the machine. The sandbox README states this.
  - `acceptance.sh` empties its run's workspace, so it now runs only on a
    disposable run: one whose ID starts with `uat-` or `acc-` and whose
    configured workspace is exactly `/srv/dyfj/work/<run>`, not a symbolic
    link. It refuses any other run,
    `run-0001` and work runs included, before touching anything.
  - `l8-work.sh stop` signals a session's script only when the session lock
    is held and the pid file still names that script: the same pid, start
    time and command line, checked immediately before the signal (a pid
    reused between the check and the signal is not excluded). If the lock is
    held and the pid file names no live session, `stop` signals nothing and
    fails. With the lock free, a stale pid file is reported and removed, and
    the pid it names is not signalled. A session exits with its client's
    status.
  - `sandbox-runtime.ts` exits 1 when the server cannot start, and names
    only the error code. `provision.sh` makes the store's runtime user again
    when its grants differ from the expected set, and a check fails unless
    `'dyfj_runtime'@'localhost'` holds exactly those grants. The store's
    root account gets a random password at provisioning, kept in a root-only
    file in the machine and used only for the store's administration, so
    the runtime cannot log in as root. Acceptance checks this from the
    runtime role.

- **On the contained Linux target, a bash or git call can run without a
  prompt when the executor's containment is attested and the operator has
  granted its envelope (BIT-736).** Approval then comes from the boundary,
  not from parsing the command, so pipes, `cd`, redirects, tests and
  compilers need no per-call approval. Everything else keeps its own verdict.
  - Before each contained call, the runtime asks the supervisor to attest
    (`src/tools/builtin/containment.ts`). The runtime checks that it could
    not have bound the socket itself, that the reply echoes a fresh nonce,
    that the lease is live and the plan and policy files are unchanged, and
    that the supervisor's startup probe saw a connect and an
    outside-workspace write refused in a fresh executor. It then derives the
    envelope from the executor's effective policy
    (`src/config/approval-envelope.ts`). An executor policy with network,
    broker operations, a database, secrets, or a writable root over the
    whole filesystem or a forbidden path has no envelope.
  - The grant is a root-owned file beside the plans, written by
    `sandbox-install.ts grant` and removed by `revoke`. It names the executor
    policy's digest. The supervisor accepts it only when root owns it and its
    directory and it names the policy being served, so the runtime's uid
    cannot grant itself the envelope.
  - The envelope applies only on loopback, to a command whose effects are a
    process and the filesystem, at no cost, and for a deadline up to the
    tool's default (120 s for bash) or the policy's time limit. Under
    `strict` and `operator` alike, the envelope allows nothing without the
    grant. An operator's approval of one call, or a session grant, works as
    before.
  - A call the envelope allowed is bound to the supervisor instance that
    attested it. The supervisor refuses a call bound to another instance.
  - An unattested contained call asks for approval. It still runs only in
    the executor, never in the runtime. The policy's verdict records why the
    envelope did not apply, including the supervisor's reason for refusing a
    grant that is present. The approval prompt does not show that reason yet.
  - `sandbox/linux/approval-probe.sh` exercises this in the machine with
    synthetic canaries. `acceptance.sh` gains an attestation section.

- **A turn that reaches its tool-step limit leaves a handoff, and a session can
  set its own limit within a configured ceiling (BIT-716).**
  - At the limit, the runtime makes a call that offers no tools and asks the
    model for a short handoff: what is done, what is next, and any uncommitted
    state. The request is the last user turn, after the last tool result, and
    is also added to the system prompt. A length or context-size recovery may
    retry the call, as it may any call. Its output is capped at 2,048 tokens,
    or the model's catalog cap when that is lower. A tool call in the reply is
    dropped and does not run. The reply counts as a handoff only when each of
    the `Done`, `Next` and `Uncommitted state` labels starts a line. A handoff
    is the turn's reply and its `model_response` content, and its
    `provider_call` row has the new purpose `step_limit_handoff`.
  - The handoff call passes the same per-call budget gates as every other call
    of the turn, on the same model. If a gate stops it (a declined ceiling, a
    hard limit, the runaway-anomaly stop, or no approver to ask), or the
    provider call fails, or the reply lacks a label
    (`StepLimitHandoffIncompleteError`), the turn no longer fails. It ends on a runtime notice
    that names the failure's class and the turn's last five tool calls by
    command and outcome, with no arguments, results or model text. The
    failure is recorded as the turn's `error` event, a best-effort write like
    the turn's other `error` events. If the handoff streamed part of a reply
    before it failed, both REPLs keep that text on screen and print the notice
    after it. A cancelled turn ends aborted, as before.
  - The receipt's `agent.handoff` says which happened (`model` or `notice`),
    and both REPLs show it beside the tool count. A `toolStepLimitHandoff`
    runtime event carries the same.
  - `--tool-steps N` and `/steps N` set a session's own limit in both REPLs,
    sent on every native turn as `maxToolSteps` (an external runner keeps its
    own loop and is sent none). The runtime refuses a value above
    the ceiling (`[agent].max_tool_steps_ceiling`,
    `DYFJ_MAX_TOOL_STEPS_CEILING`, default 64, at most 64), and refuses a
    configuration whose default limit is above it. A direct or in-process
    caller that passes the resolved ceiling (as `resolveRuntimeEnvDefaults`
    and the transport supply it) is clamped to it; one that omits it is still
    clamped to 64. A non-loopback caller may
    lower the limit but not raise it. `/steps` alone shows the limit and the
    ceiling, which `dyfj status` and the posture line also show.
  - Migration `019_events_step_limit_handoff_purpose.sql` adds the purpose to
    `events.provider_call_purpose`. It restates the whole column, so it can be
    run again. On a database without it, the handoff's `provider_call` row is
    a skipped best-effort write, as any failed one is.

- **A contained Linux target: an OrbStack isolated machine where the
  effective policy is enforced below the product's code (opt-in, attended).**
  It is documented in `prototype/sandbox/linux/README.md`. The machine has no
  Mac file sharing, SSH agent forwarding, Mac-command integration or engine
  socket. The runtime, the executor and the agent CLIs run as separate uids,
  each in a bubblewrap sandbox with a Landlock floor and a per-uid nftables
  chain.
  - `src/config/linux-launch-plan.ts` turns `compileLinux` output, a role
    template and the installer's host resolution into the bubblewrap options,
    Landlock path sets and nftables ruleset for one role. Each role gets its
    own nftables table. The plan refuses:
    - an executor granted any network;
    - git-metadata protection beneath a writable mount, which Landlock cannot
      enforce;
    - a forbidden path inside a mount.
  - `scripts/sandbox-install.ts` derives the run envelope and the runtime,
    executor and CLI role policies from one composition. It checks that each
    role sits inside its run, compiles and plans each one, and writes a
    receipt of policy and plan digests and of each destination's requested
    and enforced assurance.
  - `core/dyfj-sandbox` is a small root-run Rust launcher that uses only crates
    the workspace already locks. It installs a role's rules, drops to its uid
    and starts its sandbox, refusing a Landlock ABI below 3. Its `serve`
    command answers the executor transport for the runtime's uid only, and
    kills every executor when the runtime exits.
  - `sandbox/linux/provision.sh` provisions the machine with pinned downloads,
    then checks that the Mac integrations are absent and that no agent uid can
    escalate.
  - `sandbox/linux/acceptance.sh` runs design §8's Mac scenario with synthetic
    canaries.
  - `scripts/sandbox-export.ts` reads the workspace's commits back to the Mac
    as a bounded mbox, with git run in an executor sandbox.

  Residuals:
  - every machine shares one VM kernel;
  - provider egress is enforced by address set, so other hosts behind the same
    provider addresses (a CDN's neighbours) are reachable until a
    hostname-checking gateway removes the downgrade;
  - only the runtime's executable list is enforced: the runtime may directly
    execute only its run grants (resolved at install) and the dynamic loader.
    The executor and the CLIs execute from their roots by design, recorded as
    execute scope `roots`;
  - the Landlock execute floor covers direct `execve` only: a role can still
    run a readable binary through the dynamic loader, or a script through an
    interpreter, which the acceptance run records;
  - the CLIs' own shells and model logins stay in the CLI role. Codex must
    run with `--no-daemon` there: its managed daemon binary, downloaded into
    the CLI's non-executable home, is refused by design. The target README
    gives both CLIs' launch commands;
  - workspace git metadata is writable, so nothing outside the executor runs
    git where the executor writes: the runtime's git and bash tools run in the
    executor, the export disables hooks and config, and the CLI has its own
    workspace;
  - approval is unchanged.

  Native runs on the Mac are not contained by it.
- **The `bash` and `git` tools can run commands in an isolated executor.**
  When `DYFJ_EXECUTOR_SOCKET` is set (only the contained target's launcher
  sets it), each tool sends its command over that Unix socket instead of
  spawning it. The engine's composition root supplies the connection through
  the transport port. If it was not supplied, or on any transport failure,
  the tool reports an error, and nothing falls back to a local spawn. The tool's description then says the command runs in
  the isolated executor, with no network. `BASH_COMMAND_ENV_KEYS` lists every
  environment name a call can carry, so the executor keeps git's safety
  switches.

- **An effective role policy, built from the existing grant composition,
  with a digest, a subset check and two platform compilers (data only).**
  `prototype/src/config/effective-policy.ts` describes what a runtime may do as
  one versioned, deeply frozen policy in six groups: identity, filesystem,
  network, processes, secrets (names and owning roles, never values) and
  effects and limits (spend as integer micro-USD). `composeEffectivePolicy`
  builds it from the same composition as `composeRuntimePolicy`, and
  `projectRuntimePolicy` rebuilds today's `{net, run, env, dolt}` from it, so
  there is no second host list. The static net and run grants in
  `runtime-policy.ts` are now tagged tables (each entry with its role), and
  `composeRuntimeGrants` records every source of each composed entry, and a
  `host:port` granted both as a nameserver (UDP) and over TCP becomes two
  effective entries, one per transport, that project back to one;
  `RUNTIME_NET_GRANTS` and `RUNTIME_RUN_GRANTS` keep their contents and order.
  `effective-policy-digest.ts` gives a stable `sha256:` digest over canonical
  JSON, pinned by a golden vector in `prototype/testing/fixtures/effective-policy/`.
  `effective-policy-subset.ts` checks a session policy against its run
  envelope and reports its violations, across every group, as a path and a
  kind. `effective-policy-compile.ts` adds `compileKubernetes` and
  `compileLinux`, which compile the filesystem, network and process groups for
  a declared platform target into plain data. Identity, secrets and effects
  are not compiled; the output carries only the policy digest that binds them,
  and nothing enforces them from it yet. For each unsupported condition the
  compilers check (listed in the module: a right, protocol, DNS mode,
  hostname assurance, digest, process limit or syscall profile the target does
  not declare; an unmapped loopback host or resolver in any spelling; a host
  not spelled canonically; an invalid service mapping; an unsafe mount name)
  they throw `UnsupportedRightError` listing every offender, and return
  nothing. The compiled shapes are not verified against a real cluster or
  kernel.
  **Runtime behaviour is unchanged:** boot, the launcher and the egress,
  spawn and env seams still read `composeRuntimePolicy`, nothing reads the
  effective policy, and nothing is deployed.

- **Read-only bash commands run without a prompt under the `operator`
  posture.** On a loopback turn with `permission operator`, a `bash` call that
  only reads runs at once: chains of `git status`, `git diff`, `git log`,
  `git show`, `git rev-parse`, `git branch --show-current`, `ls`, `cat`,
  `head`, `tail`, `wc`, `grep`, `rg` and `sed -n` line printing, joined by
  `&&` or `;`, optionally led by the no-op `cd "$PWD" &&` and ended by
  `2>&1` and `| head` or `| tail`. Each command, and each git subcommand,
  accepts only a listed set of options (for example `git log --oneline -n 5`,
  `git diff --cached --name-only`, `grep -rn -A3`), and every path, whether an
  operand or an option's value such as `grep -f <file>`, must resolve inside
  the workspace with symlinks followed. Options that read file names from a
  file (`wc --files0-from`) are refused, and so is a git format that asks git
  to verify signatures (`%G`). Anything else asks as before: another command
  or option, a redirection,
  `$`, backticks, globs, an environment assignment, a non-ASCII character, a
  path outside the workspace, or a command over 2,000 characters. The test
  commands are not on the list, because they run workspace code. Under
  `strict` the allowlist does not apply, and every bash call asks unless the
  operator allowed that exact command for the session (below). Paths resolve
  as the kernel resolves them, a symlink followed before any `..` after it, so
  `link/../x` is checked where it really lands. Any other `cd` asks, since
  bash's `cd` resolves `..` before following links and reads options, `CDPATH`
  and `HOME`: pass the `cwd` argument instead. Every bash call starts with
  `PWD` and `OLDPWD` set to its real directory and no `CDPATH`. Such a call is journaled with
  basis `policy:allow:bash-allowlist` and runs with git's program-running
  sources switched off: no fsmonitor, no worktree or global attributes (so no
  textconv or filter driver), no implicit bare repository, no signature check
  and no pager. One remains: a `diff.external` program configured by the
  operator or by a command the operator approved still runs on an allowlisted
  `git diff`; the model cannot plant one, since the write tools refuse `.git`.
- **"Allow this exact command for the rest of this session."** Both REPLs ask
  `approve? [y/N/s]` for a bash call; `s` approves it and lets the same
  command, with the same `cwd` and `timeoutSec`, run again in that session
  without asking, under `strict` as under `operator`. The grant lives in the
  runtime's memory, is never persisted,
  and is gone in a new session or after a runtime restart. The granting call is
  journaled as `policy:allow:operator-approved-session-grant`, and each reuse
  as `policy:allow:session-grant`.
- **The receipt counts calls that ran without a prompt.** Both REPLs' receipt
  lines add `auto-approved N (allowlist A, session S)` when any did, the
  stored receipt adds an `Auto-approved:` line, and the turn result carries
  `agent.autoApprovals`.
- **`bash` takes an optional `cwd`.** A directory, relative to the workspace
  root, that must exist inside the workspace with symlinks followed; an
  absolute path or anything else is refused and the command does not run. Models no longer need to prefix commands with `cd`.

- **Both REPLs refuse an unknown slash command instead of sending it.** A line
  that is one `/word` (letters, digits and hyphens, then a space or the end of
  the line) and names no command now prints `unknown command /word; /help
  lists commands` and sends nothing, so a mistyped command is no longer a paid
  model turn. Any other slash line, such as a path (`/usr/bin/env is what?`),
  is still sent as text, and so is any multi-line input, even one that opens
  with a command word. `//word` sends `/word`
  as text, and `/help` lists that escape. Under the Rust REPL outside
  `dyfj dev`, `/reload` and `/rollback` are refused the same way.
- **A failed `/friction` prints its text back.** Both REPLs follow the failure
  with `retry with: /friction <sev> [--escaped] <text>`, so one paste retries
  a report that was typed once.
- **Claude Haiku 5.5 in the model catalog.** `claude-haiku-5-5` reaches
  Anthropic directly, on the fresh-install path and through migration
  `018_models_claude_haiku_5_5.sql` alike. The older
  `claude-haiku-4-5-20251001` row stays active.

  Anthropic prices Haiku 5.5 by prompt size, and the row records the tier for
  prompts over 100,000 tokens: $0.50 in, $2.50 out, $0.05 cache read and
  $0.625 cache write per million. Prompts up to 100,000 tokens are billed at a
  fifth of those rates, so a short turn costs less than its catalog estimate.
  The cache-write price is the 5-minute rate; 1-hour caches cost more.
  `schema/catalog/VERIFICATION-2026-10-18.md` records the source, the full
  tiered table and the capture date.

  Haiku 5.5 runs adaptive thinking, but Anthropic does not list it among the
  models that write progress updates between tool calls, so the row omits
  `thinking-progress-updates` and the adapter sends it no thinking
  configuration.

- **Recorded costs say whether they were billed or estimated.** OpenRouter
  reports what it charged for each call (`usage.cost`), and an OpenRouter call
  now records that amount as its cost in place of the catalog estimate, when
  the usage that carried it covers everything received. An aborted call, or one
  whose output arrived after its last usage report, keeps the catalog estimate.
  Other providers report no charge, so their costs stay catalog estimates. The
  budget envelopes count whichever was recorded.

  A new `events.cost_basis` column (`provider_billed` or `catalog_estimate`;
  migration `016_events_cost_basis.sql`) records which, on `provider_call` and
  on `model_response`. A turn's basis is `provider_billed` only when every call
  in it was. Rows written before the column read as `catalog_estimate`, which
  they were; `events/query` and `sessions/inspect` report it as `costBasis`,
  and the turn result as `cost.basis`. The terminal receipt line marks an
  estimated cost with `~` (`~$0.0123`) and leaves a billed or zero cost plain.
  The stored receipt labels both bases explicitly: `Actual cost: ~$…
  (catalog estimate)` or `Actual cost: $… (billed)`; a zero cost carries no
  label.

- **Claude Sonnet 5.5 and Kimi K3 in the model catalog.** `claude-sonnet-5-5`
  reaches Anthropic directly and `moonshotai/kimi-k3` reaches OpenRouter, on
  the fresh-install path and through migration
  `015_models_claude_sonnet_5_5_and_kimi_k3.sql` alike. The older
  `claude-sonnet-5` and `moonshotai/kimi-k2-0905` rows stay active.

  `schema/catalog/VERIFICATION-2026-10-18.md` records the source, capture date
  and figure for each price and limit, and names the fields copied from the
  sibling rows rather than sourced. Two caveats matter for cost estimates.
  Kimi K3 reasons at `max` effort by default, its reasoning tokens bill as
  output, and this software does not lower that effort. The row also records
  OpenRouter's model-level price, which matched one upstream (InferenceNet) at
  capture time. OpenRouter may route a turn to another upstream at a different
  rate, and some charge much more: Moonshot AI's own charges $3 / $15 per
  million. Sonnet 5.5's cache-write price is
  the 5-minute rate; 1-hour caches cost more.

  Sonnet 5.5 has adaptive thinking on by default. The Anthropic adapter
  dropped thinking blocks when this row landed; see the Fixed entry on
  replaying them.

- **The runtime names each configured external MCP tool that a reachable
  server leaves out.** At boot, a configured tool the server does not offer prints
  `external MCP <server>: configured tool "<name>" not offered by the server`,
  and one whose schema the sanitizer rejects prints `... schema rejected:
  <reason>`, naming the limit or rule it broke (for example `enum of 65 values
  exceeds 64`), and a web capability tool that an earlier server outranks
  prints `... not used: web_search comes from <server>`. Before, all three
  were dropped silently and only the tool count changed. A server that is
  unavailable (no credential, failed discovery) is still reported as one
  line for the whole server. `dyfj status` shows the same lines, which `runtime/status` reports
  as `externalMcp`. The ready line now names the `web_search`/`web_fetch`
  commands a server backs, so a web-only server such as Tavily no longer reads
  as `ready (0 tools, ...)`.

- **`dyfj dev` falls back to the last good runtime, so the model can repair
  an edit that breaks it.** A runtime that boots on the working tree is copied
  to `prototype/.dyfj-dev-last-good/` (gitignored). When a reload's runtime
  fails to start, `dyfj dev` runs that copy instead on the same socket, the
  REPL resumes on it, and one line says so; the next save tries the working
  tree again. Each native loopback turn the fallback runs carries the failed start's
  error output as a labelled block of local diagnostic output (sanitized,
  capped at 2 KB, listed in the receipt's context sources); external-agent
  turns do not. A copy recorded with a different `package-lock.json` hash, or one whose
  files no longer match its record, is not run. A failed first start uses a
  copy from an earlier run and says so. `/rollback` switches to the last good
  code by hand, and `/reload` returns to the working tree. Under `dyfj dev`,
  the REPL's freshness warning names the last good code (or a pending
  reload) instead of the autostarted lifetime. The
  README adds "Working on the harness from inside it".

- **`dyfj dev`: the runtime and the Rust REPL reload when their code
  changes.** One command in one terminal: it builds the REPL
  (`cargo build -p dyfj-repl`, debug), starts its own runtime on a dev socket
  (`--socket`, else `dev.sock` beside the default daily socket) with the real
  config and Dolt, and runs the REPL in the foreground. It watches
  `prototype/src` and `core/` and takes each batch of saves 300 ms after the
  last one. A module the server's import graph reaches (from the `arch.imports`
  graph code) restarts the runtime. A file in the REPL's crate, or a workspace
  crate it depends on, rebuilds the REPL and restarts it in the same session.
  A `contract/` or `transport/` module restarts both, the runtime first. Test
  files and modules only the TypeScript client loads restart nothing. Reloads
  wait while a turn is in flight; `/reload` in the REPL forces one, and the
  REPL's `runtime reloaded` notice says why (`3 files changed`). A REPL build
  failure keeps the running REPL and runtime and shows the error on one line;
  a runtime that fails to start leaves the REPL waiting, and the next save
  starts it again. Quitting the REPL stops the runtime and ends `dyfj dev`; a
  `dyfj dev` killed outright leaves a runtime that stops 10 s after its last
  client. Plain `dyfj` is unchanged.
- **The Rust REPL takes a `dyfj dev` control channel** on the socket
  descriptor named by `DYFJ_DEV_CONTROL_FD`: the supervisor sends the reload
  reason and asks it to exit before a rebuilt REPL replaces it; the REPL
  reports its session id and `/reload`. Malformed or unknown messages are
  dropped, and a closed channel leaves a plain REPL. Without the variable,
  `/reload` is still sent as a prompt.

- **The Rust REPL survives a runtime restart.** When the socket drops,
  `dyfj-repl` prints `runtime disconnected; waiting…` and retries with a
  backoff that doubles from 100 ms to a 2 s cap, without a limit. The prompt
  stays open while it waits, so Ctrl-C, Ctrl-D or `/quit` quits at once; any
  other line is refused rather than queued. On reconnecting it reads the
  session back with `sessions/inspect`, prints `runtime reloaded` with the
  session it resumed and a posture line from the new runtime, and the next
  turn names the same session id. A turn in flight at the drop is reported
  as interrupted and is not retried; if it was the session's first turn, the
  REPL keeps the id from the runtime's `sessionStart` event, so the next turn
  resumes that session instead of opening a second one. An approval question open at the drop is
  cancelled and never answered: the client writes nothing on a closed
  connection, and an answer typed into the question afterwards is reported
  as not sent. A request made on a closed connection now fails at once
  instead of waiting for a reader that has gone.
- **The Rust REPL drains the runtime's messages between turns.** Stream
  frames that arrive while it waits at the prompt (from a turn abandoned
  with a second Ctrl-C) are discarded instead of rendering under the next
  prompt, and an approval request that arrives then is denied on the
  connection that raised it. Left queued, they could fill the client's
  channel and stall its reader, which would then miss a disconnect.
- **The launcher passes the Rust REPL its runtime log as
  `DYFJ_RUNTIME_LOG`.** It is this socket's autostart log
  (`~/.dyfj/log/runtime-<socket>-<hash>.log`). While the REPL waits for the
  runtime, it reads only what the log gained since the drop and prints the
  last new line containing `error`, with control characters replaced and
  capped at 200 characters, so a runtime that crashes while starting says
  why. A missing or unreadable log is skipped silently; a replaced or
  truncated one is read from its start.
- **An autostarted runtime stops with its last client.** A runtime the
  launcher autostarted (`--launcher-autostarted`) now stops 10 s after its
  last client disconnects, through the same shutdown as `dyfj stop`: warm ACP
  sessions and their child processes are closed, then the store. A client
  that connects inside the 10 s keeps it, so back-to-back `dyfj exec` calls
  share one runtime. An interactive REPL keeps it up while it waits at the
  prompt: the Rust REPL holds its one connection, and the TypeScript REPL now
  holds a connection for the session besides the one each turn opens. The
  golden normalizer masks the new code fingerprint (`specs/03-testing.md`).
  A runtime started with `dyfj start` is unchanged and
  stays up until `dyfj stop` or Ctrl-C. Before this, an autostarted runtime
  ran until stopped by hand.
- **The runtime records which code it loaded, and clients say when it is
  stale.** At boot the runtime records a code fingerprint: the checkout's git
  HEAD, read from the `.git` files without running git (worktrees, packed refs
  and a detached HEAD included), and a SHA-256 content hash of the files under
  `prototype/src` (dotfiles and symlinks skipped). Either is `unknown` when it
  cannot be read, and a hash that is unknown or not well formed (on either
  side) is never compared, so it never causes a warning or a restart.
  `runtime/status` reports it as `fingerprint` (`{ head, contentHash }`), along with the open
  `clients` and the `inFlightTurns`; clients that predate these fields ignore
  them. `dyfj status` shows the code version, whether it matches the working
  tree, and the client and turn counts. The TypeScript and Rust REPLs print
  `warning: runtime is behind the working tree` after the posture line when
  the runtime's hash differs from their own checkout's. The Rust REPL finds its
  checkout through `DYFJ_PROTOTYPE_ROOT`, which the launcher now exports.
  The three implementations of the hash share one test vector
  (`prototype/testing/fixtures/code-fingerprint`).
- **The launcher restarts a stale runtime it autostarted.** Its first probe is
  now a launcher-internal client mode (`--freshness-probe`, refused outside the
  launcher and absent from `--help`). When the runtime was autostarted and is
  behind the working tree, the probe asks it to stop with the new conditional
  `runtime/stop` parameter `{ ifSoleClient: true }`, and the launcher
  autostarts a current one. The runtime declines that stop
  (`{ status: "declined", reason }`) while another client is connected or a
  turn is in flight; the launcher then warns and uses the running runtime.
  When it does stop, it stops admitting connections in the same step as that
  check, before any cleanup; a client that connects after that is refused or
  disconnected unserved, as after any stop, and a `dyfj` invocation then
  autostarts a current runtime. Tests enforce both orderings. A runtime started with
  `dyfj start` is never restarted.
- **The launcher warns when the Rust REPL binary is stale.** When
  `core/target/release/dyfj-repl` is older than a file under
  `core/dyfj-repl/src`, the workspace `Cargo.toml` files or `Cargo.lock`, a
  bare interactive `dyfj` routed to it prints
  `cargo build --release -p dyfj-repl` to run from `core/`. The launcher builds
  nothing. A binary chosen with `DYFJ_REPL_BIN` or found on `PATH` is not
  checked.
- **`.node-version` is the single Node pin.** It holds `26.11.1`, and both
  CI jobs install Node through `actions/setup-node` with
  `node-version-file: .node-version` instead of two hard-coded copies of the
  version. A gate test (`scripts/ci-workflow.test.ts`) fails when the file,
  the workflow and the `engines` field of both `package.json` files (`>=26`)
  disagree.
- **A dependency-policy tripwire for the retired Deno runtime.** The
  `dependency.policy` lane now fails on a tracked `deno.json`, `deno.jsonc`
  or `deno.lock` at any depth, on a quoted `jsr:@scope/name` specifier in
  tracked code or JSON, and on a `deno` Dependabot lane. Gate tests also fail
  when a gate lane starts `deno` or any lane or test runner forwards a
  `DENO_*` variable, and test discovery fails on a file anywhere that
  registers with the retired runner.
- **`npm run test:file` and `npm run test:golden` in `prototype/`.** They
  replace the `deno task` entries of the same names:
  `npm run test:file -- <path>... [--filter <pattern>]` runs named unit test
  files (it exits 2 without a path), and `npm run test:golden` (with
  `-- --update` to rewrite snapshots) runs the golden suite.

- **`ratchet.base`: the ratchet lists are checked against the merge base.**
  A new gate lane, `node scripts/ratchet-base.ts`, under `test.aggregate` in
  the full gate and `test:fast` (a docs-only pull-request run skips it, since
  a Markdown-only change cannot change a list), compares
  `scripts/runtime-neutral-exceptions.json`,
  `scripts/arch-size-exceptions.json` and `scripts/arch-imports-baseline.json`
  with the same files at the merge base of HEAD and `DYFJ_GATE_RANGE_BASE`
  (locally, of HEAD and `origin/main`, which it reports as the fallback). An
  entry that rose, or is new, fails unless it carries a `growth_reason` added
  in the same change, and the lane prints each accepted reason; a new
  arch-imports baseline entry always fails. Until now "may only shrink" held
  only through review, because each list was checked only against the tree in
  the same checkout. With no base to compare against the lane fails closed in
  CI and reports a skip locally.

### Removed

- **Ollama and the superseded catalog generations: 49 rows leave `models`
  (BIT-816).** Rows taken out of view are deleted, not set to `active = FALSE`;
  nothing in `schema/` declares a foreign key to `models`, and events name a
  model by slug in a text column, so an older event keeps naming a slug no
  longer in the catalog and the read paths tolerate it. Gone: every
  `provider = 'ollama'` row (15, active or not — the built-in Ollama defaults
  in `prototype/src/providers/registry/local-defaults.ts` with them), every
  row already inactive (21), and the superseded generations still active on a
  route that now carries a newer row of the same line (13: `claude-haiku-4-5-20251001`,
  `claude-sonnet-5`, `deepseek/deepseek-chat`, `deepseek/deepseek-v3.1-terminus`,
  the undated `deepseek/deepseek-v4.1-flash` (the 2026-09-10 snapshot, not
  1017), `gemini-3.6-flash`, `gemini-3.7-flash`, `grok-4.3`, `x-ai/grok-4.3`,
  `meta-llama/llama-3.3-70b-instruct`, `moonshotai/kimi-k2-0905`, `z-ai/glm-4.5`,
  `z-ai/glm-4.5-air`). `gemini-antigravity/gemini-3.7-flash` stays: no 3.8 has
  shipped on that route. The routing preference chain drops the entries that
  named removed rows. Migration `020_models_deepseek_v4_1_flash_1017_and_glm_5_3.sql`
  performs the same deletes on an existing database, and the seed no longer
  carries the rows.

- **The runaway anomaly gate and its multiples (BIT-785).**
  `budget/anomaly-gate.ts`, the `[anomaly]` config table (`turn_multiple`,
  `scope_multiple`) and `DYFJ_ANOMALY_TURN_MULTIPLE` /
  `DYFJ_ANOMALY_SCOPE_MULTIPLE` are gone; the turn and runaway limits replace
  them. A config file with an `[anomaly]` table fails to load with one line
  naming the replacement keys. The two variables are no longer read or passed
  to the runtime.

- **Deno's lanes, tooling, config and CI steps: the Node runtime track
  (decision D32) is complete.** The runtime, the tests and the gate now run with no Deno on
  `PATH`. Deleted: the two `deno check` typecheck lanes (`typecheck.tsc`
  covers every file, and the tsconfig exclusion list is gone), the Deno
  executable selector (`prototype/scripts/deno-executable.ts`, its test and
  the gate's lookup of it), `prototype/scripts/typecheck.ts`, the unit and
  integration runners' Deno test step and the routing that fed it, the unused
  `prototype/scripts/mcp-child-wrapper.sh`, and every `DENO_BIN`, `DENO_DIR`
  and `DENO_JOBS` forward (`node --test` parallelism is now the machine's
  available parallelism). Deleted config: `deno.json`, `deno.lock` and
  `prototype/deno.json`, with their `deno task` shims. CI no longer installs
  Deno, Dependabot no longer runs a `deno` lane, and the dependency manifest
  no longer declares the Deno workspace or the Deno release archive. The
  `runtime.neutral` allow-list is empty.

- **The migration-only tooling.** The test codemods (`scripts/codemod/`:
  the test-dialect and test-registrations codemods, their fixtures and their
  tests), the import-extension rewriter
  (`prototype/scripts/add-import-extensions.ts` and its test) and the
  historical UDS JSON-RPC spike (`prototype/examples/uds-jsonrpc-spike.ts`)
  are deleted. The codemods and the rewriter served the move of the tests to
  `node:test`, which is done; the spike ran only under Deno, and the
  transport it proved lives in `prototype/src/transport/`. The git history
  keeps all of them. Their entries leave the gate's orchestration lane, the
  `runtime.neutral` list and the tsconfig exclusion list, and the READMEs no
  longer describe them. Decision D32.

- **The Deno launch entry points for the runtime and the CLI.**
  `prototype/deno.json` no longer holds any permission profile (`test`,
  `cli`, `serve-unix`, `local-model-diagnostic`, `verify-workbench-events`),
  and the `serve-unix` and `cli` tasks are gone from both `deno.json` files,
  with `prototype/scripts/serve-unix-net-flag.ts`. Run the runtime with
  `dyfj start` (or let `dyfj` autostart it) and the CLI as `dyfj`; both
  already ran on Node. The runtime policy module
  (`prototype/src/config/runtime-policy.ts`) is now the only source of the
  runtime's static net, run and env lists, which keep their values and are
  renamed `RUNTIME_NET_GRANTS`, `RUNTIME_RUN_GRANTS` and
  `RUNTIME_ENV_GRANTS`. The profile/policy parity test goes with the
  profiles, and the declared-config parity test (`schema.test.ts`) now checks
  `RUNTIME_ENV_GRANTS`. The ACP fixture agent always starts as
  `<node> <script>`; the branch that started it under Deno with permission
  grants is gone. Not covered: the gate, the test, check and typecheck tasks,
  the schema CLIs and their tasks, and the gate-tooling tests under
  `prototype/scripts/` still run on Deno through `deno.json` until the gate
  tooling moves to Node.

### Changed

- **OpenRouter catalog refresh (BIT-843).** Replace seven model rows with
  current slugs, model-level prices and token limits; remove four additional
  retired or superseded rows, retain Qwen3 Next 80B Instruct, and record the
  captured prices and upstream spreads. Migration 023 leaves the Qwen3 Next
  row as it is, present or absent. It preserves replacement deactivation on
  reapplication and carries disabled predecessors' state to their replacements.

- **The Codex ChatGPT route can edit its workspace without asking
  (BIT-842).** The runtime now starts codex-acp in its `workspace-write` mode
  instead of `read-only`: ordinary edits inside the session workspace
  (`--workspace`, or the client's working directory) need no approval
  prompt, protected paths such as `.git` stay read-only, and writes outside
  the workspace and network access are refused unless the model escalates and
  the operator approves. Correction: the mode also lets the sandbox write to
  `/tmp`, and a command that a Codex command rule allows skipped approval
  and ran outside the sandbox; see the Security entry on sandbox escalation.
  A session on this route wrote inside a linked
  worktree freely, and was refused writing outside it, touching the
  worktree's `.git` pointer, creating a git tag and reaching the network. The
  mode is pinned by a test, because codex-acp maps an unknown mode to its
  `agent` default, in which Codex approves its own actions.
- **Codex ChatGPT receipts name the model (BIT-839).** The TypeScript CLI
  receipt includes the routed model slug, such as
  `codex-chatgpt/gpt-6.1-sol`, before the ACP protocol and access-route
  evidence, and the Rust REPL's external-runner receipt line shows the same
  slug in place of the profile. The runner result carries it as optional `modelSlug`; runners
  without a model slug keep their profile label. Context documentation now
  records the canaries supporting Sol's 500,000-token window, with the 95%
  usable-window fraction labelled as inferred. Catalog row values are unchanged.
- **The Codex ChatGPT route offers the GPT-6 generation (BIT-838).** The
  catalog carries four `codex-chatgpt/*` rows: `gpt-6-astra` and `gpt-6-luna`
  at a 272,000-token context window, `gpt-6.1-sol` and `gpt-6.1-terra` at
  500,000. Those contexts are taken from Codex's own catalog and docs rather
  than the API model cards' 1,050,000. The 2026-10-31 canaries reported
  475,000 usable tokens for Sol and Terra and 258,400 for Astra and Luna,
  exactly 95% of their row windows (an inferred usable-window fraction).
  That is consistent with Sol's documented 500,000 window rather than the
  bundled catalog's 272,000; no canary sent a prompt near either limit. The
  128,000 output limit is the cards' figure, which
  Codex does not publish per route. Astra, Sol and Terra are tier 2 and Luna
  is tier 1; every row carries
  `fast-speed`. The superseded `codex-chatgpt/gpt-5.6-sol` and
  `codex-chatgpt/gpt-5.6-terra` rows are removed. `--runner codex-chatgpt`
  now bills as `codex-chatgpt/gpt-6.1-terra` / "GPT-6.1 Terra (Codex)", and an
  unset model name on the runner falls back to `gpt-6.1-terra`. The
  `gemini-antigravity` provider is removed from the ACP subscription-provider
  list and from the modality documentation, along with its
  `gemini-antigravity/gemini-3.7-flash` catalog row.
- **The Codex ChatGPT route runs on adapter 2.5.0 (BIT-837).**
  `@agentclientprotocol/codex-acp` moves from 1.11.0 to 2.5.0, which brings
  `@openai/codex` from 0.153.4 to 0.165.0: the client whose bundled model
  catalog includes the GPT-6 generation. The adapter carries its own
  `@agentclientprotocol/sdk` 2.1.0; the runtime's own ACP client stays on
  1.8.0. `CODEX_ACP_VERSION` and the README's pin follow, and the runtime still
  refuses installed adapter metadata that declares any other version. The
  catalog rows for the new models follow in a separate change.
- **The built-in local defaults carry only the Qwen row (BIT-816).**
  `defaultLocalWorkbenchModels()` returns `llama-cpp/qwen3.6-35b-a3b` alone.
  It previously also carried the Ollama rows, which the catalog trim removed:
  a built-in row is prepended when the catalog has no row for its slug — active
  or inactive — so a removed Ollama slug would have been resurrected rather
  than stay gone.

- **Spend limits (BIT-785).** The default per-call limit is $0.50 (was
  $0.10) and the default session limit is $10.00 (was $1.00). A daily approval
  raises the daily limit by one more day's limit instead of lifting it for the
  rest of the day. With no approver, the runaway limit now refuses a call
  with `BudgetExceededError`, as the ceilings always did, instead of with
  `RunawayAnomalyHaltError`; like any spend refusal, a refused retry after a
  length stop now delivers the truncated reply instead of failing the turn.
  The prompt is titled "Spend check"; its wire kind is still
  `budget_ceiling`.

- **The executor transport is protocol version 2 (BIT-736).** Requests carry
  an `op` (`exec` or `attest`), and an exec request may carry a `binding`. A
  version 1 request or reply is refused. `dyfj-sandbox serve` takes
  `--executor-policy` and `--grant`. Without them it serves, but cannot
  attest.
- **On the contained target, the BIT-707 read-only classifier no longer
  decides anything (BIT-736).** A contained bash call asks unless the
  envelope covers it. The classifier and its session grants are unchanged on
  the native route. On the contained route, an exact-command session grant
  is scoped to the attested executor policy it was made under, and an
  unattested call is never granted for the session.

- **The platform compilers record the assurance each destination is
  enforced with.** Every compiled egress entry now carries
  `enforcedAssurance` beside the `hostnameAssurance` it asked for. A `tls`
  entry compiles on a target with no hostname gateway only when two
  conditions both hold:
  - the target declares `tlsByAddressSet`;
  - the job's `CompileAcceptance` names that entry.

  It is then enforced as `address-set`: filtered by the addresses its host
  resolved to, which also reaches other hosts at those addresses. A job that
  does not accept the downgrade still refuses, and an acceptance naming no
  `tls` entry is refused.

- **Budget approvals raise their limit to a stated level instead of prompting at every step (BIT-715).**
  - Runaway anomaly gate: approving at actual spend S raises the tripped
    trigger's halt to 2S. The turn halt lasts the turn; the session and daily
    halts last the session and the local day. Spend past the raised halt
    prompts again. Before, every anomalous increment prompted.
  - Per-call ceiling: approving raises the per-call limit to 2× the estimate
    shown. Before, it was the estimate itself, so each growing estimate
    prompted again.
  - Session ceiling: approving raises the session limit to the projected
    session spend plus one session envelope (`sessionLimitUsd`). Before, it
    was unbounded. The daily limit is unchanged.
  - Prompts: the ceiling prompt states the new per-call and session limits; the
    anomaly prompt names its trigger and states the new halt.
  - No config key is added. The `runaway_anomaly` warning gains a
    `raisesHaltToUsd` field.
- **`write_file` and `edit_file` refuse paths inside `.git`.** Any path with
  a `.git` segment, in any letter case and through a symlinked directory, is
  refused. Repository config and attributes there can make read-only git
  commands run programs, and those commands may now run without a prompt.

- **OpenRouter requests run at the catalog price or not at all.** OpenRouter
  routes a request to one of several upstreams, each at its own price, and
  could bill a turn far above the model row's price: Kimi K3's row records
  InferenceNet's $0.304 / $11.936 per million, while Moonshot AI's own upstream
  charges $3 / $15. Every OpenRouter request now carries the row's input and
  output prices as `provider.max_price`, so OpenRouter routes it only to an
  upstream at or below them. When none qualifies, OpenRouter refuses the
  request before it runs, and the turn fails with a named error that states the
  cap, for example `openrouter: no upstream at or below $0.304 / $11.936 per M
  for moonshotai/kimi-k3`, instead of reading as an unknown model.

  This trades availability for a predictable price. Kimi K3 is served at its
  row's price by one upstream today, so Kimi K3 turns fail while that upstream
  is unavailable. `max_price` has no cache-read field, so cache reads are not
  capped; they normally cost less than uncached input.

- **External MCP tool schemas may carry enums of up to 64 values (was 32).**
  Linear's `get_issue` advertises a 45-value `fields` enum, so it was dropped
  at boot and sessions could not read an issue. The 64,000-byte limit on the
  whole schema is unchanged. The operator config should drop Linear's
  `create_comment`, which the server no longer offers: `save_comment`
  creates a comment, and updates one given its `id`.

- **The memory MCP README says `--allow-fs-read` needs the resolved path.**
  `prototype/mcp/README.md` now says that the grant must name the checkout's
  resolved path (for example `$(cd /path/to/dyfj && pwd -P)`), because Node's
  permission check compares resolved paths. On macOS, a checkout under a
  `mktemp` directory (`/var` → `/private/var`) otherwise fails to load.

- **The runtime no longer grants `deno` by name.** `RUNTIME_RUN_GRANTS` drops
  `deno`, a narrowing of what the runtime may start; the runtime's own Node
  executable stays granted by path, as before.
- **The memory MCP server runs on Node under its permission model.** The
  documented launch is
  `node --permission --allow-fs-read=/path/to/dyfj --allow-net /path/to/dyfj/prototype/mcp/server.ts`,
  and the file's shebang is the same with `--allow-fs-read=*`. The server may
  read files and use the network, and may not write files, start child
  processes or load addons. The former Deno launch also limited the network
  to `127.0.0.1:3306` and the environment to the Dolt variables; Node's model
  cannot express either, so those two limits are gone;
  `prototype/mcp/README.md` says so.
- **The contract closure report names the Node entry points.** Its ladder
  commands are now `node scripts/run-node-test-files.ts --lane contracts …`,
  the `diff.whitespace` range check, `npm run test:fast` and `npm test`; no
  ladder result changes.
- **Generated-code and snapshot messages name npm scripts.** The row-types
  header and the codegen lane's stale-file message say
  `npm run schema:codegen`, and the golden suite's messages say
  `npm run test:golden -- --update`.

- **The schema CLIs and the receipt-schema tests run on Node.**
  `schema/validate-schema.ts`, `schema/codegen.ts` and `schema/equivalence.ts`
  are written to `node:` builtins (`process.argv`, `process.on` for SIGINT and
  SIGTERM, `node:fs/promises`), with their output, exit codes and the
  generated `prototype/src/store/generated/rows.ts` byte-identical. The four
  schema gate lanes (current-schema apply, historical replay plus forward
  migrations, `schema.codegen` and `schema.equivalence`) run them as plain
  `node` in place of `deno run -A`, so the only Deno lanes left are the two
  `deno check` typecheck lanes. The root `validate-schema`, `schema:codegen`,
  `schema:equivalence` and `test:schema` entry points are now root npm
  scripts (`npm run <name>`); the root `deno.json` keeps only a one-line
  `schema:codegen` shim, because the generated file's header and the codegen
  lane's stale-file message name `deno task schema:codegen`.
  `scripts/assurance-receipt.test.ts` registers with `node:test` and
  `node:assert/strict`, and the `receipt.schema` lane runs it under
  `node --test` through `scripts/run-node-test-files.ts` (50 tests, as
  before). `prototype/scripts/isolated-dolt-fixture.integration.test.ts`
  registers with `node:test` too, so the integration lane runs it in its Node
  subset; with the launcher test already moved, the lane's `deno test` subset
  is now empty. The tsconfig exclusion list drops the ported files and
  `scripts/node-modules-check.ts` with its test, which `tsc` already checks
  cleanly. Decision D32.

- **The launcher integration test runs under `node --test`.**
  `prototype/scripts/dyfj-launcher.integration.test.ts` registers with
  `node:test` and takes its assertions from `node:assert/strict`. It runs the
  bash launcher with `node:child_process`, and builds its temp roots, symlink
  fixtures and stand-in executables with `node:fs`. It therefore leaves the
  integration lane's `deno test` subset for the lane's Node subset, which
  runs it with the per-file handle check. It keeps all 73 cases, with the same
  names in the same 13 groups. The file is now under `tsc` (it is off the root
  `tsconfig.json` exclude list) and off the `runtime.neutral` exception list.
  The `deno test` subset's grants lose what only this file used: `bash`,
  `/bin/bash`, `ln`, `python3`, `/bin/kill` and `/bin/ps` to run, and
  `DENO_DIR`, `DYFJ_NODE_PATH`, `DYFJ_CODEX_TOOLCHAIN_PATH` and
  `DYFJ_CODEX_RUSTUP_HOME` to read. What remains in that subset is
  `isolated-dolt-fixture.integration.test.ts`. The launcher itself is
  unchanged.
- **The gate runs on Node, and `npm test` is its entry.** The aggregate gate
  (`scripts/aggregate-test-gate.ts`) is written to `node:` builtins: it starts
  each lane with `node:child_process` as the leader of its own process group,
  handles SIGINT and SIGTERM through `process`, lists processes with `ps` and
  signals lane groups itself in place of short-lived `deno eval` children, and
  keeps its lane table, labels, check ids, deadlines, fast and docs-only
  subsets and `gate-status` line unchanged. The root `npm test` and
  `npm run test:fast` run `node scripts/aggregate-test-gate.ts [--fast]`, the
  root `deno.json`'s `test` and `test:fast` tasks are one-line shims to them,
  and both CI jobs run `npm test` after `npm ci`, with the pinned Deno still
  installed. Every per-lane `--allow-*` grant string is gone: lanes run as
  plain `node`, `cargo` and `dolt`, unsandboxed, from the same cleared
  environment. The Deno lanes left are the two `deno check` typecheck lanes,
  until close-out, and the receipt-schema test and the four schema CLI lanes,
  which run as `deno run -A` with no grant list, until S3.3d. The gate finds
  the selected Deno by running `prototype/scripts/deno-executable.ts` with the
  `deno` on `PATH` and resolving symbolic links, and exits 64 with the
  selector's diagnostic before any lane when that fails. The contract
  closure-report comparison runs as `node` and writes nothing, in place of a
  `deno run` with writes denied. The gate's own tests
  (`scripts/aggregate-test-gate.test.ts`, the gate-driver fixture,
  `ci-workflow`, `git-hooks`, `lane-supervision`, `runtime-neutral` and the
  ported static checks' tests) and `prototype/scripts/test-files.test.ts` are
  on `node:test`; the orchestration lane runs them under `node --test` through
  `scripts/run-node-test-files.ts`, which now also forwards `DENO_BIN`. The
  docs, the rooms guide and the work orders name `npm test` as the gate.
  Decision D32.
- **The test-lane runners and their supervision run on Node.** The unit,
  isolated-Dolt integration and golden runners
  (`prototype/scripts/run-unit-tests.ts`,
  `prototype/scripts/isolated-dolt-integration.ts`,
  `prototype/testing/golden/run.ts`) and `prototype/scripts/lane-supervision.ts`
  are written to `node:` builtins. The gate starts the three lanes as
  `node <runner>` in place of `deno run` with per-lane grants, and
  `deno task test:unit`, `test:file` and `test:golden` in `prototype/` do the
  same. The lane token carrier and the group stop are `node` children of the
  runner in place of `deno eval`, with the same token, grace and KILL rules.
  The unit and integration runners still run their gate-tooling `deno test`
  subset, with the executable `DENO_BIN` names, which they now require; the
  golden runner needs no Deno at all and does nothing when imported, so the
  Node load probe no longer reports it. The gate driver itself stays on Deno
  for now. Decision D32.
- **The static checks run on Node.** `subject-check.ts`,
  `public-safety-scan.ts`, `range-checks.ts`, `retired-surface-scan.ts`,
  `dependency-policy.ts`, `change-scope.ts` and their shared `scan-lib.ts` are
  written to `node:` builtins, and the gate runs their lanes, and the
  docs-only classification, as `node scripts/<check>.ts` (decision D32). Their
  checks, messages and value-free diagnostics are unchanged; git and the shell
  parser now start with only `PATH` and `HOME` in their environment. The
  retired-surface scan's lane runs the scan alone; its rule tests moved to
  `scripts/retired-surface-scan.test.ts`, which the scan allowlists as it does
  its own source. The tests moved to `node:test` and `node:assert/strict`, the
  ported files left the `tsconfig.json` exclusion list, and the
  `runtime.neutral` count fell from 932 references in 44 files to 660 in 33.

- **The `arch.imports` lane runs on Node, with its own parser and import
  graph.** The gate runs it as `node scripts/arch-imports.ts`; regenerate the
  baseline with `node scripts/arch-imports.ts --write-baseline`, and the
  `--deno=<path>` flag is gone. Each module's TypeScript is stripped with
  Node's `module.stripTypeScriptTypes` in strip mode, which keeps every
  offset, line and column, then parsed as ESTree with `acorn` 8.19.0, a new
  exact-pinned root devDependency
  (`scripts/arch-imports-parse.ts`). Type-only imports, import types and
  string literal types, which stripping erases, are read back from the erased
  spans with `acorn`'s tokenizer. The lane's visitors (dynamic imports,
  environment access, `DYFJ_*` keys, package specifiers, SQL write literals)
  are ported from the `deno lint` plugin to a walk over that tree, with the
  same reports and positions. `scripts/arch-imports-graph.ts` resolves
  specifiers itself in place of `deno info`: a relative specifier resolves to
  the file it names, and one that names no file, or names a module that fails
  to parse, fails the lane. A bare or `node:` specifier is a package, not an
  edge. Over the whole tree and every test fixture, the Node implementation
  produced the same edges, findings and diagnostics as the Deno one. The
  plugin (`scripts/arch-imports-lint-plugin.ts`) and its config
  (`scripts/arch-imports-lint.json`) are deleted. The checker's tests register
  with `node:test` and run in a new "Architecture import rules tests" lane
  through `scripts/run-node-test-files.ts`, not in the orchestration
  `deno test` lane. They gain cases for stripping parity, the warning hook,
  type-position findings, inline `type` modifiers against `import type` and
  `export type` statements, malformed modules (a syntax error, an
  unterminated specifier, a non-literal static specifier, a malformed type),
  and an import of a module that does not parse. The
  experimental-feature warning from type stripping is dropped for that call
  only. `runtime.neutral` falls from 1007 to 932 references; what remains in
  the checker names the runtime's env object, which the env rule forbids
  reading. The checker's files leave the tsconfig `exclude` list.
- **Eight diagnostic, example and helper tasks run on Node, as npm
  scripts.** `context-size-response`, `model-response-modes`,
  `structured-output`, `structured-output-streaming`,
  `verify-workbench-events`, `smoke`, `codex-chatgpt-login` and
  `memory-recall-uat-fixture` moved from Deno tasks to `prototype/package.json`
  scripts with the same names: run them with `npm run <name>` from
  `prototype/`, passing arguments after `--`. Each prints its usage with
  `--help`. The model diagnostics and `verify-workbench-events` load
  `prototype/.env` when it exists. The smoke example is now
  `examples/smoke-test.ts` and prints the Node version.
  `codex-chatgpt-login` runs the Codex adapter on `DYFJ_NODE_PATH` when it is
  set, and otherwise on the Node running the script; when the adapter cannot
  be started it prints the error code and exits 1. The memory-recall UAT
  fixture serves through the tests' `node:http` fetch server, which now takes
  an optional fixed port. `examples/uds-jsonrpc-spike.ts`, a historical
  transport spike with no task, stays Deno-only.

### Security

- **The Codex ChatGPT route refuses to start while saved Codex command
  rules are present (BIT-844).** Codex loads command rules from the `rules`
  directory of its home and runs a command that those rules allow outside its
  sandbox without asking for approval, so Workbench never saw the request.
  Codex saves such a rule when a "don't ask again for commands that start
  with …" option is chosen. The route now refuses to start if, when checked
  at launch, `~/.dyfj/runner-homes/codex-chatgpt/home/.codex/rules` holds
  any entry; a rule written there later is not caught. On this route,
  Workbench no longer offers or returns the three codex-acp 2.5.0 option IDs
  that save an approval for later sessions (a command rule, a network
  policy, or an MCP tool's "always allow"). On this route, an escalated
  command that no rule allowed reached Workbench as a permission request:
  a non-interactive `dyfj exec` rejected it, and an interactive one asked,
  with reject as the default. If the route refuses to start, review the files
  in that directory and remove them. Tests pin the refusal and the withheld
  options.
- **The Codex ChatGPT route turns off Codex's ChatGPT app tools (BIT-840).**
  With a ChatGPT sign-in, Codex's defaults turn on its `apps` and `plugins`
  features, which exposed every app connected to the signed-in account as a
  tool in a Workbench session: 618 tools in one session, among them mail,
  banking, GitHub merges and deploys, acting outside the runtime's own
  approvals. The runtime now writes the dedicated Codex home's `config.toml`
  on every launch with both features off, and passes the same switches in
  each session's configuration. A session on this route listed 13 tools and
  no app tools afterwards; the tests pin the configuration, not the tool
  list. Operator edits to that `config.toml` are overwritten.
- **The docs give each process its own Dolt user instead of `root`.**
  `schema/README.md` has a new "Dolt users" section. It lists three users:
  - `dyfj_runtime` for the runtime: it may read and append to `events` but
    not change or delete rows there, read, add and update `sessions` and
    `memories`, and only read `models` and `prompts`;
  - `dyfj_mcp_memory` for the MCP memory server: `memories` and `sessions`
    only;
  - `dyfj_migrate` for migrations.

  None of them holds `GRANT OPTION`. The section also covers the SQL to
  create them, and how to apply a migration to a running server as the
  migration user.
  - It says the users limit SQL credentials only. While the server runs,
    `dolt sql` inside the database directory logs in as Dolt's local
    superuser.
  - The setup examples now use `dyfj_runtime`.
  - The `dolt` client examples pass the password through the client's
    environment instead of `--password`, which would put it in the process
    list.

  No code changed: the runtime still connects as `root` when `DOLT_USER` is
  unset.
- **A `core` integration test no longer writes `DATABASE_URL` into its own
  error context.** When `schema_round_trip` could not connect, the context it
  added to the error interpolated the full `DATABASE_URL`, including any
  password in it. That context now names the variable instead of its value.
  The underlying database driver error is still attached unchanged.

### Fixed

- **`npm run test:fast` runs inside the srt sandbox (BIT-806).** Three
  causes. A lane runner's group stop could not list processes (macOS refuses
  the setuid `ps` there) and killed its own lane, exit 137; when `ps` fails and
  the gate is still the runner's parent, the stop now leaves the group to the
  gate, whose teardown needs no `ps`, and it still kills the whole group when
  the gate is gone. A `ps` that cannot be spawned at all counts as a failed
  `ps`: inside srt, `execFile` throws that refusal (`spawn EPERM`)
  synchronously, which used to crash the group-stop helper before either
  fallback ran, and would have crashed the gate's sweep of stale lane
  records. The gate pinned its lanes' `TMPDIR` to `/tmp`, which the
  sandbox cannot write; it now forwards its own `TMPDIR`, as its real path,
  when a socket path under it fits (103 bytes with a 72-byte reserve) and
  falls back to `/tmp` otherwise. Tests that need a real sandbox or a Unix
  socket bind skip with a stated reason when the sandbox refuses it, shown as
  a `# SKIP` line and a skipped test in the run's count: a nested sandbox is
  detected by `sandbox-exec`, and a refused bind (only the bind's own `EPERM`)
  by a probe run in a child process. Under CI (`CI` or `GITHUB_ACTIONS`,
  forwarded to the unit, gate-orchestration and isolated-Dolt integration
  lanes) a refused bind or nested sandbox no longer skips, so a refusal fails
  those tests; the nested-sandbox test still skips when srt's own
  dependencies are missing. The descendant test fixtures in the gate's orchestration tests
  now fail at a 15 s deadline when their descendant never becomes ready,
  instead of hanging.

- **A runtime that refuses to start over its configuration reports one line
  (BIT-766).** A config error, such as a default max tool steps above the
  tool-step ceiling, surfaced as a raw Node stack trace. The runtime entry now
  writes a single `dyfj runtime: config: …` line to stderr and sets the exit
  status to 1 instead of calling `process.exit`, so Node exits once stderr
  has drained and nothing else keeps the event loop alive. It covers errors
  whose message starts with `config:`; any other startup failure is rethrown
  with its stack.

- **An MCP tool call's connect and version probe use the call bound.** They
  ran on the 5 s discovery bound, so a slow server failed a call before its
  30 s allowance began. Discovery keeps 5 s.
- **`/friction` retries a timed-out read once.** A timeout while reading the
  issue or its comments is retried one time; the comment write is never
  retried by that invocation. A failed write still prints a retry command, and
  following it after an uncertain timeout can post the comment again.

- **`dyfj dev` says it once when a change reloads the runtime and the REPL.**
  A change that touched both halves restarted the runtime and then replaced
  the REPL, and the operator got only the supervisor's `REPL rebuilt` line,
  or, when the old REPL reconnected first, a `runtime reloaded` notice that
  the replacement then repeated. The supervisor now marks the
  `reloading` message to the old REPL `replaced`, so it stays quiet, and starts
  the new REPL with the reason in `DYFJ_DEV_RELOADED`. That REPL prints one
  line before its posture line: `runtime and REPL reloaded (1 file
  changed); resumed session <id>`. A REPL-only change still prints `REPL
  rebuilt (...)`, and a runtime-only change still prints `runtime reloaded
  (...)`.

- **`dyfj dev`'s missing-server-entry error is a sentence.** When the runtime's
  launch arguments lack `src/server/main.ts`, the last good code cannot be
  started, and the error now says so (`dyfj dev cannot run the last good code:
  the runtime's launch arguments do not include the server entry
  src/server/main.ts.`) in place of `the runtime's args name no server entry`.

- **A failed external MCP call says why.** Every failure of a configured
  `mcp.<server>.<tool>` command used to reach the model, the REPL, the event
  log and the runtime log as the fixed `External MCP tool call failed`. When
  the server reported the failure, its own text (Linear's `Could not find
  issue "…"`, `Provide exactly one of issueId, …`) was discarded. Now the model
  gets that text, single-lined, capped at 300 bytes and framed as untrusted
  data. A call that throws gets a class line, never the error's message: a
  timeout is named (`timed out after 30 s waiting for the server`), and so are a
  transport error code, an SDK or protocol error code, an egress refusal and the
  256 KiB response limit. Body size was ruled out as a cause: 3 KB and 60 KB
  `save_comment` bodies post through the runtime's own client path.

- **A failed tool call shows its reason in the REPL, and the runtime log
  records it.** The `✗` line was a mark and a duration. Now it carries a
  one-line reason, which travels on the `toolCallCompleted` frame as
  `failureReason`, and the runtime log gets `[tool-failed] <tool> (<ms> ms):
  <reason>` for each failure, with no arguments and no result. A server's
  error text is shown only on the live line, never recorded: the runtime log,
  the failed call's `tool_call` event and the stored receipt record `upstream
  error (server text not recorded)`, because a server can quote an excerpt of
  an argument that no check would recognise. A class line for a call that
  threw (a timeout, a transport error) quotes nothing and is recorded as
  shown. On the live line, a reason that echoes any argument value is withheld
  as well, naming only the top-level arguments the tool's schema declares (`an
  argument` otherwise): `upstream error (text withheld: it echoes argument
  issueId)`. The check reads the first 640 characters of the reason. It counts
  a string of eight or more characters anywhere, a shorter string or a number
  where it stands as a whole token, and a cut-off start of a value, three or
  more characters long, at the end of the 640; booleans and null never count,
  and an excerpt or a reformatted argument is not detected. The walk over the
  arguments is bounded: 8 levels, 256 string or number values, and one
  1,024-step budget for nodes visited and keys taken from `for…in`. Per-key
  work in our code stops at the budget; the engine's own key enumeration for
  `for…in` is not bounded by it. Past those limits the line is withheld:
  `upstream error (text withheld: arguments too large to check)`. Otherwise
  credential-shaped text is scrubbed and the line capped at 160 bytes. For a
  command other than an external MCP one that redacts an argument, the event
  keeps the error text (its first 638 characters when it runs past the
  640-character window) after the same check against the redacted values, or
  the withheld line; other commands' error text is stored in full.
  Credential-shaped text is scrubbed in both. Every durable sink records the
  same redacted text: the event's `tool_result` and `content` (whose default
  form, `<tool> failed: …` or `<tool> denied: …`, used to embed the raw
  reason), the runtime log line, and the turn-end notice in the stored
  receipt. Only the model and the live frame see more. Both REPLs render the
  live reason, and neither writes it to disk.

- **A turn that ends with no reply after a failed tool call says so.** When
  the latest tool step had a failed call and the model then gave no text, the
  operator used to get nothing at all. Now the turn ends with `turn ended after
  a failed tool call (<tool>: <reason>); the model gave no reply`, or `a refused
  tool call` when the call never ran (refused by policy, invalid arguments or
  not approved). It shows in
  the output, as a `WARNING:` line in the receipt (which both REPLs show), as
  the turn result's `notice`, and in the runtime log as `[turn-notice] …`.

- **The session and daily spend envelopes count every recorded paid call,
  failed and halted turns included, and the receipt shows the same figure.** The
  envelopes' baseline summed `model_response` costs, but a turn that fails or
  halts writes no `model_response`, so its paid calls dropped out of every
  later envelope and anomaly check. The REPL's `session $…` was its own sum of
  the receipts of completed turns, a third figure. For example, a session
  whose third turn halted after $3 of paid calls kept showing the first two
  turns' $1 on its receipt, and its envelope forgot the $3 from the next turn
  on, while the runaway-spend prompt during the halted turn had shown all $4.
  The baseline now sums `provider_call` costs, one row per
  paid call. That row is written best-effort; a skipped write already shows on
  the receipt as an audit-log gap. The turn result carries `cost.sessionUsd`, the tracker's figure
  that the envelope checks, and the receipt adds a `Session cost:` line. The
  REPLs show it as `session $…`; with an older runtime that sends none, they
  label their own sum `repl total $…`. **Behaviour change:** a session or day
  that had failed or halted paid turns now reaches its envelope sooner,
  because that spend was real. The budget tally's session part no longer
  shows token counts, which only ever covered the current turn.

- **Anthropic tool turns send thinking blocks back, and Claude Sonnet 5.5
  shows what it writes between tool calls.** The Anthropic adapter kept only
  a reply's `text` and `tool_use` blocks, so every later request in a tool
  turn left out the `thinking` and `redacted_thinking` blocks that Anthropic
  requires back unchanged within a tool turn
  ([Thinking](https://platform.claude.com/docs/en/build-with-claude/thinking#preserving-thinking-blocks)).
  This affected every Anthropic model with thinking on, Claude Sonnet 5 and
  Sonnet 5.5 among them. Now the adapter keeps a reply's blocks in order,
  signatures included, and the next request in the turn sends them back
  unchanged. They are sent only while the system prompt, the tools and the
  earlier messages are the ones the reply was produced under. A forced
  conclusion, a context fit or a compression changes that prefix, and from
  that point the request leaves the blocks out instead of drawing a 400. The
  blocks stay in memory for the turn only: nothing new is written to the
  event log, and a resumed session continues without them, which Anthropic
  allows across turns. Size estimates count a kept reply at the size of the
  blocks it sends; a forced conclusion clears kept replies before it is
  sized, since it sends none. A forced conclusion on an Anthropic model also
  names the turn's earlier tool calls by their wire names again (a dotted
  command id such as `memory.read` went out with its dot, which Anthropic
  rejects), as the OpenAI-compatible adapter already did.

  Claude Sonnet 5.5 returns the notes it writes between tool calls as
  thinking blocks, and empties them by default. The catalog now marks it
  `thinking-progress-updates`, on the fresh-install path and through migration
  `017_models_claude_sonnet_5_5_progress_updates.sql`. A model with that
  capability is sent `thinking: {"type": "adaptive", "display": "updates"}`
  with the `thinking-display-updates-2026-08-18` beta header. That returns the
  notes as text and keeps the reasoning hidden. The operator sees each
  tool-calling reply's text and notes before its tools run, then the reply.
  Other Anthropic models are sent no thinking configuration, as before.
  Thinking tokens were already counted: Anthropic includes them in
  `output_tokens`, which feed each `provider_call` event's tokens and
  `cost_total`, and tests now pin that.

- **A `DOLT_PASSWORD` secret pointer now reaches the Dolt connection.** The
  runtime read the Dolt connection settings, password included, before it
  resolved the `[secrets.pointers]` entries. When `DOLT_PASSWORD` came only from a
  pointer, the boot log said `secret DOLT_PASSWORD: resolved`, but the pool
  logged in with an empty password and every Dolt query failed. The runtime
  policy still takes the Dolt host and port before pointers resolve, as it
  needs them to compose the egress grant. The user, password and database are
  now read after resolution. A `DOLT_PASSWORD` already in the environment still
  wins over its pointer.

- **Ctrl-C stops a `dyfj start` runtime again, including the next one in the
  same terminal.** The `dyfj` client created a readline interface on the
  terminal at startup, even for commands that never read a line. On a
  terminal that switches it to raw mode, so in `dyfj start` the first Ctrl-C
  was a byte the unused readline consumed, not a signal. Worse, the runtime,
  spawned with the terminal as its stdio while it was raw, recorded raw mode
  as its startup state and restored it on exit. In zsh that left the
  terminal with signals off, so in the next `dyfj start` in that pane Ctrl-C
  only echoed `^C` and the runtime could not be stopped from its terminal.
  The client now creates its readline only when it first reads a line or
  listens for a turn's Ctrl-C, so `start`, `status`, `stop`, `models` and
  `sessions` never change the terminal's modes.
- **A foreground runtime can always be stopped from its terminal.**
  `dyfj start` now ignores Ctrl-C itself and holds the terminal until its
  runtime exits; before, the client died on the first Ctrl-C and gave the
  terminal back to the shell while the runtime was still shutting down. In
  the runtime, a second Ctrl-C while the shutdown is pending prints what it
  is waiting on (the server's connections and warm ACP sessions, or the
  store's connection pool), and a third exits at once with status 130,
  without finishing the cleanup.
- **Gate-lane helpers no longer outlive an interrupted gate run.** A test-lane
  token carrier waited only for its lane's group to empty, so a gate killed
  mid-lane, or killed between its teardown's TERM and KILL, left the runner,
  the carrier and any process that ignored TERM running indefinitely, holding
  a lane token, unless a later gate run recovered them. Now a runner checks
  every 200 ms that its gate is still there and, once it is gone, ends its
  current step, stops its group and exits; the carrier checks its runner the
  same way and stops the group itself if the runner is killed; and the group
  stop is bounded on its own. Each compares its parent with the one it must
  have (the gate passes its pid to the runner as `DYFJ_LANE_PARENT_PID`), so a
  parent that died before the helper started is caught too, and each checks
  once as it starts. The group stop fails closed: when `ps` cannot list the
  lane's processes it says so and KILLs the whole group, which fails the
  lane, instead of taking the group for empty. New tests SIGKILL a gate driver
  mid-lane, and the gate and its runner together, start a runner and a
  carrier whose parent has already exited, and stop a group with `ps`
  failing, and check by pid that no helper or lane process survives.
- **`dyfj --socket <path> start` listens on that path.** The runtime took its
  socket from the environment, so a socket given only by `--socket` was not
  the one it bound. The launcher now passes the resolved socket to the
  runtime as `DYFJ_SOCKET`, and the fallback command `dyfj start` prints when
  it cannot start the runtime sets `DYFJ_SOCKET` to that socket, quoted for
  the shell.

- **The ACP fixture agent's parent-death watchdog reaps its process group
  without starting a process.** It signals its group with
  `process.kill(-pid, "SIGKILL")` in place of running `/bin/kill`, which a
  runtime or permission model that grants no spawn refused, leaving a group
  member alive after its parent died.

- **`dyfj start` works with a non-default Dolt endpoint.** The runtime's
  network grant held only the default `127.0.0.1:3306`, so a configured
  `DOLT_HOST` or `DOLT_PORT` elsewhere was refused at the first query. The
  launcher now reads the configured endpoint (ambient, then `prototype/.env`)
  and grants it. An invalid `DOLT_PORT` now fails at start instead of at the
  first query.

- **The per-file Node handle check no longer fails a file for its own
  in-flight test output.** Under `node --test`, a file's stdout is the
  runner's channel to its parent, and on macOS pipe writes are asynchronous.
  When that output was still being written as the file's last test ended,
  the check counted the pending write (`SimpleWriteWrap`) as a leaked
  resource and failed a clean file, intermittently. The check now waits for
  the file's stdout and stderr to flush before it compares. A pending write
  to any other stream is still a leak. A file that does leak now sets a
  failing exit code and exits after a bounded grace period, with its output
  flushed, instead of exiting at once: the hard exit had cut off the
  runner's report of the file's other tests, so a leaking file's passing
  tests went missing from the lane's count.

- **A timed-out secrets resolver no longer holds pipes open in the runtime.**
  On a resolver timeout the runtime kills the resolver and stops waiting for
  its output, so a stuck resolver can never hold the boot. It did not close its
  own ends of the resolver's stdout and stderr pipes, though. A resolver that
  left a descendant running, such as a shell wrapper, kept both pipe fds open
  in the runtime, and kept buffering whatever the descendant wrote, for as long
  as the descendant lived. The runtime now closes both pipes and stops
  collecting output at the timeout; the timeout reason and the fail-closed
  result are unchanged. `config/secrets.integration.test.ts` now registers
  with `node:test` and runs under `node --test`, where the per-file handle
  check failed it on the two leaked pipes before this fix (decision D32).

- **The launcher's pseudo-terminal tests no longer hang on macOS when
  `python3` is Python 3.9.** The tests ran the launcher under Python's
  `pty.spawn`. On macOS, Python 3.9's copy loop reaches an empty `select`
  and waits forever once the child exits while stdin is already at EOF.
  macOS's own `/usr/bin/python3` is 3.9. That stalled the Isolated Dolt
  integration lane until its 900 s deadline in local gate runs, though CI's
  newer Pythons passed. The tests now fork the pty themselves and stop
  reading at the terminal's end of file, whatever the Python version.

- **The Rust REPL prints a turn receipt's safety warning.** The runtime puts
  a skipped-event-write warning in the receipt string, beside the answer
  text. The REPL read the answer and dropped that string, so a turn whose
  audit records were not all written showed its answer with no warning.
  Lines in that string that begin with `WARNING:` are now printed,
  sanitized, whether the answer streamed or arrived only with the receipt.
  Event writes stay best-effort. The runtime builds the receipt before its
  last session write, so a failure of that write is still not reported in
  the receipt; the runtime's own diagnostic records it.
- **Ctrl-C at the Rust REPL's approval prompt cancels the turn, and `n` denies that call.**
  While an approval was being read, Ctrl-C was readline's interrupt and was
  answered as a denial (`operator declined`). The keypress was not delivered as
  SIGINT, because the read had cleared ISIG, so the turn's cancel path did not
  run and the turn kept going. Ctrl-C now answers that approval with `abort`
  and sends `turn/cancel` for the turn the REPL started, then waits for the
  turn to settle and returns to the prompt. `n`, and any other line that is not
  `y` or `yes`, denies that call. The request text is written and flushed,
  then queued input is discarded, then the answer is read. A key typed before
  the request is visible is not the answer. A key typed after the text is
  shown and before that discard returns is dropped, and the operator retypes.
  If the text cannot be flushed, the prompt is not read. Ctrl-D and a lost
  terminal still deny, with the
  reason `approval prompt was not answered`. A `toolCallCompleted` frame with
  `verdict: "approval_denied"` is shown as `⊘ <tool> not approved`, replacing
  the `declined by the operator` rendering in the tool-refusal note under
  Changed: the frame does not say whether the operator declined or the prompt
  produced no decision. During `/friction`, Ctrl-C at the approval prompt
  denies that approval and later ones for the command, and waits for the
  runtime to settle the post.
- **The CLI wraps at 80 columns on a terminal that reports no width.** A pty
  with no size set reports 0 columns, and the markdown renderer took the smaller
  of that and 100, so a turn's text wrapped at zero columns. An unknown width
  and a zero width now both fall back to 80; a wider terminal is still capped
  at 100. The width now comes from `process.stdout.columns`.
- **A complete textual tool call that runs no tool now raises the unparsed
  tool-call markup warning.** A local model can write a whole
  `<tool_call><function=…>…</function></tool_call>` block as text. The
  OpenAI-compatible adapter recovers such a block only when the request
  offers that tool, and a forced conclusion (the step limit, or a step that
  only repeated earlier calls) offers none, so the turn ended on the markup as
  if it were an answer, with no warning: the warning counted only two or more
  unmatched `<tool_call>` openings and assumed a complete block had been
  recovered. It now also counts every function element of a complete block
  left in the text after recovery, whether no tools were offered, the name was
  not offered, or the arguments were unrecoverable; each element counts once,
  toward its innermost wrapper, however the wrappers nest. A forced conclusion still runs no tool; the
  operator is told one went unrun. A wrapper with no function element inside
  stays prose. The count is still carried as `unparsedToolCallMarkup` and
  recorded in `unparsed_tool_call_count` (no schema change), whose meaning
  widens to unrun function elements plus unmatched openings, and the CLI warning now reads
  "N unrun tool call(s)" instead of "N unmatched opening(s)".
- **A resumed session comes back on the model it last ran on, not the
  configured default.** The model choice lived only in the REPL client, so
  `dyfj --session <id>` restored a session's workspace and history but routed
  it to the default model, whose window a history built on a hosted model can
  overflow on the first prompt. Every provider call and every completed turn
  is already recorded, as `provider_call` and `model_response` events; the
  engine now reads the model of the session's latest completed one (a new
  `EventReader.latestRun`, no schema change and no new write path; the
  turn's `model_response` is an integrity write, so a skipped best-effort
  `provider_call` write does not lose the turn) and routes a resumed turn that names no model, tier
  or hint of its own to it, with the route reason `session_model`. A model a
  turn only selected does not count: a turn whose provider call failed, or
  whose request was refused as too large for the model's window before it was
  sent, leaves the session's model where it was, as do compression calls. A
  session whose latest turn ran on an external-agent runner, whose own model
  the log does not record, refuses a bare resume rather than route the
  runner's conversation to an older native model. A recorded model
  that is no longer routable (left the catalog, deactivated or unpriced) fails
  the turn with a message naming it, instead of falling back.
  `sessions/inspect` now reports the recorded model, and the runner profile
  when the latest turn ran on one. The Rust REPL restores it
  on `--session` and `/session switch`, names it on the posture line
  (`restored from session`) and leaves the routing to the runtime so the
  receipt reports `session_model`, refuses an unroutable one at startup or at
  the switch with the available models listed, refuses to resume or switch
  when the session's recorded model cannot be read, never carries a model chosen
  for one session into another, and lets an explicit `--model` win;
  a session with no recorded model resumes on the default and the posture line
  says so. Sessions created before this change are restored too, because their
  turns already wrote the events. Golden scenarios 05, 10 and 11 were
  re-snapshotted for the new route reason and `sessions/inspect` field.

- **`--socket` validity now uses last-wins semantics.** An empty `--socket` no
  longer permanently invalidates the invocation; only the final `--socket`
  value determines whether `LAUNCHER_ARGS_INVALID` is set.
- **`runtime_log_path` no longer produces a double-slash path when `HOME=/`.**
  A root `HOME` is collapsed to the empty string before the `printf`
  template, yielding `/.dyfj/log/...` instead of `//.dyfj/log/...`.
- **A provider's failure reaches the operator as a readable condition with a
  recovery hint, not as `[Error, N bytes]`.** A rejected request printed
  `turn failed: [Error, 260 bytes]` in the REPL and recorded the same label
  in the `error` event, because the adapters threw plain `Error`s carrying
  the provider's text, which the wire boundary withholds by design. The
  three adapters now classify every failure through one shared classifier
  (`providers/shared/failure.ts`), from the HTTP status and the body's
  documented markers for the OpenAI-compatible (llama-server, OpenRouter),
  Anthropic and Gemini shapes, and throw a `ProviderFailureError` subclass
  whose message Workbench writes: context exceeded with the provider's
  request and window sizes, authentication failed (a 403 names denied
  access rather than a bad key), rate limited (or out of quota, or
  overloaded), model not found at the provider (only when the body names
  the model; a bare 404 stays unclassified), unreachable
  (connection refused, host unresolved, network failure, or the header
  deadline), a redirect the adapter refused to follow, and request too
  large. Each message names the provider, the
  model and the status and ends with what to do next; none carries the
  provider's text. An unclassified failure keeps the opaque treatment of
  the foreign part (the body's byte count, or the `[Error, N bytes]` label
  of a transport throw) and now adds the provider and the status. Every
  adapter reads a non-2xx body to a 64 KiB cap (the Anthropic and Gemini
  adapters read it whole before), cancelling the rest and reporting the cut.
  The `error` event records the class in `provider_error_class` beside the
  message, and the server console no longer logs a classified provider
  failure as an unexpected error. A context-size rejection whose refit
  cannot bring the request under the window now fails the turn with the
  provider's measured sizes (the 2026-10-03 case: 82366 tokens against a
  32768-token window) instead of the fit's own estimate.
- **The agent loop fits each request to the model's context window before
  sending it, and recovers when a provider rejects one as too large.** On a
  32K-window local model, a few `grep_files` or `read_file` results, or one
  test run's output, grew the next request past the window, and the provider
  refused it (llama-server: `request (82366 tokens) exceeds the available
  context size (32768 tokens)`). Nothing fitted the request first, and the
  oversized results stayed in the session's history, so every later turn in
  that session failed the same way. Three changes, in `engine/fit-request.ts`
  and `context/request-fit.ts`:
  - Before each loop call, the engine estimates the request as its adapter
    will send it, tool definitions included, against the model's
    `contextWindow` less the output cap the request transmits. The estimate
    is four characters per token with a margin. A request over that budget
    is shrunk before it is sent: earlier turns' tool results first, oldest
    first, to a 1 KiB prefix and a marker; then elder turns, through the
    existing compressor; then the current turn's results. A request that
    still does not fit by the estimate fails the turn with
    `ContextWindowOverflowError`, which names the window, without being
    sent. Gemini sends only the prompt, so it is sized by the prompt alone
    and never proactively compressed. Length-recovery retries are fitted the
    same way, by shrinking only. The compressor's own request is sized
    against its window too: an elder transcript larger than that window is
    compressed from its oldest turns in passes.
  - Each tool result is bounded, as it is produced, to its share of the
    window left for the turn, not only to the tool's fixed cap. A marker
    states how much was cut and how to get the rest: `read_file` by
    `offset` and `limit`, search tools by a narrower query, `bash` through
    `head`, `tail` or `grep`, `git` by paths or a smaller `limit`. A result
    cut more than once keeps reporting its original size.
  - Because the estimate is not the provider's tokenizer, a provider can
    still reject a request that passed it. That rejection (from
    llama-server, OpenAI, Anthropic or Gemini) is now classified as
    `ProviderContextExceededError` instead of a generic error. On an adapter
    that sends the transcript (OpenAI-compatible, including llama-server,
    and Anthropic), the request is refitted against the counts the provider
    reported and retried once; a second rejection fails the turn as context
    overflow. Gemini sends only the prompt, so there is nothing to refit:
    its rejection fails the turn as context overflow without a retry.

  A session whose history is already over the window recovers on its next
  turn through the same path. The durable `tool_call` events are untouched:
  shrinking decides what the model sees, not what the log keeps. Two
  runtime events, `toolResultTrimmed` and `contextFitted`, report what was
  cut, and both clients show them. Golden scenario 12's fixture window was
  raised from 2,000 to 12,000 tokens (`specs/03-testing.md` §4): the old
  window could not hold the fixed request prefix, which only the fake model
  server had let pass.

### Changed

- **The npm dependencies install from one npm workspace at the repository
  root.** A root `package.json` names `prototype` as its workspace member and
  holds the tooling devDependencies, exact-pinned: `typescript` 7.0.2 and
  `@types/node` 26.6.5. `npm ci` now runs at the repository root, locally and
  in both CI jobs, from one root `package-lock.json` into the root
  `node_modules`; `prototype/package-lock.json` is gone. Every runtime
  dependency resolves to the same version, tarball and integrity hash as
  before. The install settings (`save-exact`, `ignore-scripts`,
  `min-release-age=3`) move to a root `.npmrc`, because npm ignores an
  `.npmrc` inside a workspace member. The npm install precondition lane
  checks the root install and its remedy reads `` run `npm ci` at the
  repository root ``. It also checks the link npm installs for the
  workspace member: the link must be a symlink resolving to exactly the
  member directory the lockfile names, inside the repository, so a link into
  any other directory fails the lane. Dependabot's npm lane watches `/`. TypeScript 7 is the
  native compiler: `typescript` 7.0.2 ships its `tsc` binary through 20
  per-platform optional packages (`@typescript/typescript-<os>-<arch>`), each
  locked with an integrity hash, of which npm installs only the one for the
  running platform. Install scripts stay off; none of them declares one.
- **Deno's lockfile is the root `deno.lock`, and Deno runs with it frozen.**
  The npm workspace makes the repository root Deno's workspace root, so
  `prototype/deno.lock` moves to the root (every JSR version and integrity
  hash unchanged) and `nodeModulesDir: "manual"` moves to the root
  `deno.json`. The root `deno.json` sets `"lock": { "frozen": true }`: a Deno
  run now fails when the lock is missing or out of date, where before it would
  silently resolve the JSR ranges again. It also declares `compilerOptions`
  (`strict`, Deno's default), so Deno keeps its own type-checking settings
  rather than reading the root `tsconfig.json`. Dependabot's deno lane watches
  `/`.
- **`dependency.policy` understands npm workspaces.** A workspace member is
  held to its workspace root's lockfile and `.npmrc`, and its npm update lane
  is the root's. A tracked `.npmrc` or `package-lock.json` beside a member
  fails (`npm-workspace-member-config`), because npm would ignore it, and a
  `workspaces` field that is not a list of plain relative directories fails
  (`npm-workspaces-unsupported`), including an entry with a `.`, `..` or
  empty segment anywhere in its path. The manifest's npm surface is now
  `npm.workspace`.
- **The `codex-chatgpt` runner finds its pinned adapter in the workspace
  install.** It looks for `@agentclientprotocol/codex-acp` in
  `prototype/node_modules` first, where npm nests a member-only copy, then in
  the workspace root's `node_modules`, where npm hoists it, and never further
  up. The version check and the bounded metadata read are unchanged. The
  `codex-chatgpt-login` task's read grant adds the root `node_modules` for
  the same reason.
- **The `deno check` source typecheck covers `prototype/examples/`.** An API
  change that broke an example used to pass the gate.
- **Root `npm test` and `npm run test:fast` run the gate**, as
  `deno task test` and `deno task test:fast` until the gate itself moves to
  Node.

- **The runtime and the `dyfj` CLI run on Node 26.** The launcher
  (`prototype/scripts/dyfj-launcher.sh`) runs the client as
  `node src/cli/main.ts`, and `dyfj start` starts the runtime as
  `node src/server/main.ts`, on the client's own Node executable. The
  launcher stops with a message naming the problem when `node` is not on
  `PATH` or is not Node 26. The runtime runs as plain `node`, with no
  `--permission`: its network, process and environment limits are the
  product's own seams (the guarded fetch, the Dolt connect check, the guarded
  spawn and the explicit environment), which Node's permission model cannot
  express, and Node hands a process's permission flags to every Node process
  it starts through `NODE_OPTIONS`, so a sandboxed runtime would have
  sandboxed the ACP agents and any `node` or `npm` a tool runs, refusing their
  native addons. `dyfj start` and autostart's background start run the client
  as plain `node` for the same reason. The client's other routes (the REPL,
  `exec`, `status`, the parse check and the probe) run under
  `node --permission --allow-fs-read=* --allow-net`. The runtime's
  environment no longer carries `DENO_DIR`. Test support and the golden
  harness start the engine and the CLI the same way, on Node; golden
  snapshots are unchanged. The gate and test tooling still run on Deno.

- **Product tests run on `node:test` only; the Deno test path is narrowed to
  the gate-tooling tests.** Test discovery (`prototype/scripts/test-files.ts`)
  now routes by path and content: a test file under `prototype/scripts/` that
  calls `Deno.test` or imports `@std/testing/bdd` runs under `deno test` until
  the gate tooling moves to Node; every other test file runs under
  `node --test` with the per-file handle check; and a `Deno.test` or bdd
  registration in any other test file fails discovery with the file's path
  (decision D32). The conformance-kit import rule and the mixed-file case are
  gone. The golden runner (`testing/golden/run.ts`) no longer spawns
  `deno test`, and refuses any suite argument other than `--update`. The
  unit and integration runners keep a `deno test` run only for their
  gate-tooling files, and the integration lane's `deno test` grants drop what
  only product tests needed (the MCP and Unix-socket test directories, the
  ambient-secret and ACP probe variables, the MCP child wrapper, `/bin/sleep`
  and `--allow-sys=uid`). The unit gate lane is now labelled
  `Prototype unit test suite (test.unit)`. Lane test counts are unchanged,
  apart from the routing tests (`prototype/scripts/test-routing.test.ts`),
  whose four cases for the deleted kit-import and mixed-file rules go with
  them.

- **The CLI may read every environment variable.** The `cli` permission
  profile, `compile-cli` and the launcher's source route now grant the CLI the
  whole environment, where it named 14 variables before. To start the runtime
  with an explicit environment the CLI must read each value it forwards,
  including the operator's `[secrets].inherit_env` names, which no static
  list can name. The CLI is the operator's own process and already holds that
  environment; tools never run in it. The launcher's parse check and status
  probe keep the narrow list.

- **The schema tooling's Dolt helper and the first-product contract package
  run on either runtime, and the model-catalog and contract tests register
  with `node:test`.** `schema/dolt-apply.ts` is written to `node:` builtins:
  it spawns `dolt` through `node:child_process`, makes and removes its
  disposable repository through `node:fs`, and keeps its error messages and
  exit codes (a signalled `dolt` still reports 128 plus the signal number).
  The `dolt` child now gets `PATH`, `HOME`, `TMPDIR`, `TEMP` and `TMP` only,
  not the caller's whole environment. Every grant list that reaches the
  helper (the model-catalog, current-schema, historical-replay,
  `schema.codegen` and `schema.equivalence` gate lanes, and the `test:schema`,
  `validate-schema`, `schema:codegen` and `schema:equivalence` tasks) now
  grants those variables, `NODE_V8_COVERAGE`, which Deno's
  `node:child_process` reads on every spawn, and read on the temp roots, which
  the recursive remove lists. In `contracts/workbench/first-product/v1`,
  `validate.ts` and `executable-closure-report.ts` read through
  `node:fs/promises` and take the working directory and arguments from
  `node:process`. The package is frozen in meaning, so no contract
  semantics, schema, fixture or report content changes. The committed
  closure report changes only in its `contract_source_manifest` (`sha256` and
  `line_count`), because the report hashes the package's own source and that
  source changed. The registrations codemod moved
  `schema/model-catalog.test.ts` and the three contract test files onto
  `node:test` (24 registrations). Each one passes under `node --test` with the
  per-file leak check, and still passes under `deno test`. They now run there:
  the "Local model catalog data validation" and "Contract package tests" gate
  lanes and the root `deno task test:schema` (all four schema test files) run
  through the shared Node runner (`scripts/run-node-test-files.ts`), each with
  a count line, in place of `deno test`. The contract closure-report
  comparison stays a `deno run` with write denied, because its generator now
  runs on either runtime. Lane totals are unchanged: 2 catalog tests,
  22 contract tests and 22 `test:schema` tests. The
  `runtime.neutral` count falls from 1,154 to 1,104 (decision D32).

- **The launcher's grant readers use `node:` builtins, and their tests run
  under `node --test`, with the per-file leak check.** `cli/launcher/grants.ts`
  read `deno.json`, resolved paths and checked file modes through the existing
  runtime's global, so its two test files could not leave that runtime's
  runner. It now reads through `node:fs/promises` (`readFile`, `realpath`,
  `stat`, `lstat`) and checks the platform through `node:process`. Behavior is
  unchanged: the same symlink refusal, execute-bit check, delimiter checks and
  error messages, and the launcher still runs under the existing runtime,
  whose `node:fs` is subject to the same permission grants. The registrations
  codemod moved `grants.test.ts` and `grants.integration.test.ts` onto Node.
  New tests pin refusals that had none: a missing, directory or
  non-executable `DYFJ_NODE_PATH`; a `serve-unix` profile without a string
  grant list; and a Codex toolchain or Rustup directory whose canonical path
  carries a delimiter. The `runtime.neutral` count falls from 1,167 to 1,154
  (decision D32).

- **The golden suite and the schema unit tests register with `node:test` and
  run under `node --test`, with the per-file leak check, and a code guard now
  keeps a plain golden run from writing a snapshot.** The registrations
  codemod moved four files onto Node: `testing/golden/golden.test.ts` (one
  runner registration and one step) and `schema/validate-schema.test.ts`,
  `codegen.test.ts` and `equivalence.test.ts` (20 runner registrations), and
  flagged none for hand conversion. The golden lane's Node subset runs them;
  the "Schema unit tests" gate lane runs the schema files through the shared
  Node runner (`scripts/run-node-test-files.ts`) with a count line, in place
  of `deno test` and its read grant. `node --test` has no permission sandbox
  and passes a test file no arguments, so `deno task test:golden --update` now
  reaches the suite as `DYFJ_GOLDEN_UPDATE=1`, and every snapshot write goes
  through one function (`testing/golden/snapshots.ts`) that throws unless that
  variable is `1`. Before, the runner's write grant on the snapshot directory
  enforced the rule. A plain run still fails on a missing or changed snapshot
  and writes nothing, and new tests pin both cases and the update path. The
  golden runner no longer refuses `--update` while a golden file runs under
  `node --test`; it refuses only other suite arguments, which nothing could
  pass on. `schema/model-catalog.test.ts`, the contract package tests and the
  root `test:schema` task stay on the existing runner for now: the modules
  they import still call that runtime's global. The isolated Dolt fixture
  (`prototype/scripts/isolated-dolt-fixture.ts`), which the golden harness
  starts in-process, now uses `node:` builtins (`node:child_process`,
  `node:net`, `node:fs/promises`) in place of that global. It behaves the same
  on both runtimes: the integration lane's runner still starts it on the
  existing runtime. `scripts/arch-layers.json` names it as an
  entrypoint for `node:child_process` and `node:net`, as it already does for
  the shared Node runner. Snapshots are unchanged. The `runtime.neutral` count falls
  from 1,203 to 1,167 (decision D32).

- **The ACP fixture agent runs on either runtime, and the ACP tests that
  drive it register with `node:test`.** `scripts/acp-fixture-agent.ts` is
  written to `node:` builtins. The fixture profile now starts it on the
  runtime running the product: `node <script>` under Node, and the existing
  `run --cached-only` argv under Deno. Before, the profile always used that
  argv with the current executable, so under `node --test` the agent never
  answered. One helper, `fixtureAgentCommand` in the new
  `src/acp-fixture-command.ts`, builds the command, and the tests that start
  the fixture themselves use it too. The Deno argv now also
  grants `NODE_V8_COVERAGE`, which Deno's `node:child_process` reads on every
  spawn. The `acp-client`, `acp-runner`, `acp-session-map` and
  `external-agent-runtime` test files (seven files) run under `node --test`
  with the per-file leak check. A new integration test pins the agent's
  parent-death watchdog: when its parent dies, the agent kills its own
  process group, and a second member of that group must be gone too. The
  `runtime.neutral` count falls from 1,236 to 1,203 (decision D32).

- **The remaining product tests register with `node:test` and run under
  `node --test`, with the per-file leak check.** This covers the `context/`,
  `extensions/`, `server/`, `store/` and `transport/` tests and those under
  `testing/`, `mcp/` and `diagnostics/`. The registrations codemod moved 50
  files onto Node, with 387 runner registrations and 10 bdd imports. It flagged
  two registrations that passed an options object to the existing runner, both
  in the Unix-socket listener's integration tests, and these were converted by
  hand. Every case still runs and the lane totals are unchanged. No converted
  file leaves a resource live. Only the tests that drive the ACP fixture agent,
  the golden suite, the launcher grant tests, the gate tooling's own tests and
  the `schema/` and `contracts/` tests stay on the existing runner. The
  `runtime.neutral` count falls from 1,633 to 1,236 (decision D32).

- **The `providers/`, `engine/` and `contract/` tests register with
  `node:test` and run under `node --test`, with the per-file leak check.** The
  registrations codemod moved 54 files onto Node, with 319 runner
  registrations and 24 bdd imports, and flagged none for hand conversion. Every
  case still runs and the lane totals are unchanged. No file stays on the
  existing runner, and no converted file leaves a resource live. The
  `runtime.neutral` count falls from 1,952 to 1,633 (decision D32).

- **The `cli/`, `config/` and `budget/` tests, with `cli.test.ts`, register
  with `node:test` and run under `node --test`, with the per-file leak
  check.** The registrations codemod moved 38 files onto Node, with 188 runner
  registrations and 26 bdd imports. Every case still runs; the integration
  lane's count falls by two because the existing runner's bdd adds a
  synthetic test for each file with a top-level hook (the `status` and `stop`
  command integration tests), which `node:test` does not. Two files stay on
  the existing runner: `cli/launcher/grants.test.ts` and
  `grants.integration.test.ts` wait for the launcher's grant readers, which
  still read files and paths through the existing runtime's global, to move
  onto `node:` builtins. The `runtime.neutral` count falls from 2,140 to
  1,952 (decision D32).

- **The conformance kits and every test file that calls one run under
  `node --test`.** The seven kits under `prototype/testing/conformance/`
  (clock, DNS resolver, env, HTTP transport, provider adapter, store, tool)
  registered their cases with the existing runtime's test function, so each
  caller ran them in its own process and could not move without them. The
  kits and their callers now register with `node:test` together, with the
  per-file leak check: 16 callers, including four that import a kit by a
  shorter relative path than `testing/conformance/` (the tool kit's own
  tests, the scripted HTTP transport fake's tests, the synthetic provider
  adapter and the text-stats example tool). The tool kit's
  per-command steps become `node:test` subtests. Lane routing now sends a file
  that imports a kit to `node --test` even when it registers nothing of its
  own, resolving relative imports against the caller's path, and a kit caller
  that also registers on the existing runner fails discovery as mixed
  (decision D32, `specs/03-testing.md` §1). The real `node:dns` resolver's
  conformance cases no longer run in the integration lane: under
  `node --test` nothing sandboxes the resolver, so its old "ungranted" mode
  cannot be asserted, and real lookups would make the lane depend on the
  network. They are reported skipped unless `DYFJ_TEST_REAL_DNS=1` is set,
  which runs them against the system resolver; the denied-lookup mapping stays
  pinned by injected errors in `dns-system.test.ts`. The `runtime.neutral`
  count falls from 2,171 to 2,140.

- **The bounded regex matcher runs in a `node:worker_threads` worker, so
  `grep_files` works under Node as well as the current runtime.** The matcher
  ran in a web `Worker`, a global Node does not have, so under Node every
  search failed closed with "regex matcher unavailable". It now starts a
  `node:worker_threads` worker from the same embedded `data:` URL source,
  with `parentPort` in place of `self`. The hard time budget, termination of
  a worker that overruns it, and failing closed when no worker can start are
  unchanged, and the worker is still not a file a workspace edit can rewrite.
  A worker that ends on its own, even between searches, now fails the next
  search at once as unavailable; before, it waited out the budget and was
  reported as too expensive. The four test files that grep through the matcher
  (`kernel/bounded-regex.test.ts`, `tools/builtin/file.test.ts`,
  `file-hardening.test.ts` and `file-search.integration.test.ts`) now
  register with `node:test` and run under `node --test` with the per-file
  leak check. The `runtime.neutral` count falls from 2,177 to 2,171
  (decision D32).

- **The `kernel/` and `tools/` tests register with `node:test` and run under
  `node --test`, with the per-file leak check.** A new codemod,
  `scripts/codemod/deno-test-registrations.ts`, rewrites a test file's
  registrations: the existing runner's test function becomes `test`, an
  `@std/testing/bdd` import becomes a `node:test` import (merged with any
  existing one, with `beforeAll` and `afterAll` renamed `before` and `after`),
  a bdd `{ ignore }` option becomes `{ skip }`, and `t.step` on a test context
  becomes `t.test`. It converts a file whole or leaves it as it is: an option
  bag, an object-form registration, a context used for anything but steps or
  any other runtime reference is flagged for hand conversion, because a file
  left with both registration styles fails lane discovery. Each rule and flag
  has a fixture (`scripts/codemod/registration-fixtures/`), run in the gate's
  orchestration lane. Applied to `prototype/src/kernel/` and
  `prototype/src/tools/`, it moved 33 files, with 78 runner registrations and
  21 bdd imports, onto Node; no file leaked under the handle check. Eight
  files stay where they are: the three that only call a conformance kit and
  `tools/conformance.test.ts` wait for the kits, which still register with the
  existing runner, and the four that grep through the bounded regex matcher
  (`kernel/bounded-regex.test.ts`, `tools/builtin/file.test.ts`,
  `file-hardening.test.ts` and `file-search.integration.test.ts`) wait for its
  worker, which uses the web `Worker` global that Node does not have. The
  `runtime.neutral` count falls from 2,255 to 2,177 (decision D32).

- **Shared test support runs on `node:` builtins.** The loopback model, MCP
  and scripted HTTP servers, the raw socket listeners, the golden harness and
  its JSON-RPC client, the process helpers and the engine builders under
  `prototype/testing/` now use `node:http`, `node:net`, `node:child_process`,
  `node:fs` and the `Env` port, and the shared conformance suites assert with
  `node:assert/strict` and fake time with `mock.timers` from `node:test`. The
  test servers' start functions are now async, because a `node:http` or
  `node:net` server knows its port only once it is listening. Support code that
  runs the product (the golden harness and the stale-socket fixture) takes the
  `deno` executable from `DENO_BIN` and fails with an error naming it when it
  is unset; `deno task test:golden` and every gate lane set it. Tests still
  register with the existing runner, so its sanitizers check every listener
  and child. The manual Node load probe now covers `prototype/testing`: all of
  it loads under Node 26 apart from the golden lane's runner, which still runs
  under `deno` (decision D32).

- **npm is the only resolver of npm packages, and config TOML is parsed by
  smol-toml.** Node can read neither the Deno import map nor `deno.lock`. The
  npm dependencies now live in `prototype/package.json`, pinned to exact
  versions, and in `prototype/package-lock.json`, which npm generates.
  `deno.json` sets `nodeModulesDir: "manual"`, so the test lanes run against
  the install `npm ci` makes: the tree under test is the tree Node will run.
  `prototype/.npmrc` keeps installs exact, turns install scripts off (no
  dependency needs one) and holds back releases younger than three days.
  Four transitive packages move up one patch release each, because npm
  resolves newer patches than the old lock held. The unused dax import is
  gone, and `deno.lock` now holds only the JSR test dependencies. The
  typecheck lanes now read Node's built-in module types from the installed
  `@types/node` rather than the runtime's bundled copy; one test listener that
  assumed a socket chunk is always bytes now accepts a string too.
  - **Parser:** smol-toml (TOML 1.0, no dependencies) replaces `@std/toml`
    behind the lazily loaded config parser. Every TOML shape the repository
    reads parses to the same values under both parsers, and those shapes
    stay as golden cases. smol-toml returns null-prototype tables. A bare
    TOML local time (`07:32:00`) now parses as a date object rather than a
    string, so a string-typed config key rejects it.
  - **Gate:** a new first lane, the npm install precondition, fails with
    `` run `npm ci` in prototype/ `` when `node_modules` is missing or out of
    date with the lockfile, including a package directory deleted after the
    install. It only reads, runs in `test:fast` too, and
    reports under `test.aggregate`. `dependency.policy` gains an `npm`
    surface under the registry contract and 72-hour floor. It also gains
    rules that fail on a non-exact npm version, an `overrides` field
    (rejected until a policy for overrides exists), a `package.json` without a
    tracked lockfile, and a `.npmrc` that does not set `ignore-scripts=true`
    and a `min-release-age` of at least 3.
  - **CI:** both CI jobs install Node 26.11.1 through a digest-pinned
    `actions/setup-node` and run `npm ci` before the gate.
  - **Operator step:** run `npm ci` in `prototype/` in every checkout,
    including the one a `dyfj` on `PATH` runs from, after any change to
    `package-lock.json` (decision D32).

- **A new `erasable.syntax` gate lane rejects constructor parameter
  properties in tracked TypeScript.** Node runs `.ts` files by stripping types
  without transforming them, and a parameter property is the one construct in
  the codebase that stripping cannot erase. The 24 constructors that used one
  now declare the field in the class body and assign it in the constructor,
  with the same visibility, `readonly`, and own-property order, so the
  serialized shape of every error is unchanged. All 215 non-test modules
  under `prototype/src` and `contracts/` now load under Node 22 and 26. The
  lane checks parameter properties only; other syntax that needs a transform
  goes unchecked until `tsc --erasableSyntaxOnly` takes over. The new
  `scripts/node-load-probe.ts` is a manual check of those two roots, not a
  gate lane. The lane runs in the full gate and in `test:fast`, under the
  `test.aggregate` check id (decision D32).

- **The Rust core depends on sqlx 0.9.0.** Connections still use the Tokio
  runtime and rustls (`tls-rustls`: ring, with the webpki roots sqlx 0.9
  enables). A URL that keeps the default `utf8mb4` charset and does not set a
  collation still sends `SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci` after
  connect, the collation sqlx 0.8 used for that charset; a URL with another
  charset gets no collation added. The handshake charset byte sqlx sends
  before that statement is `utf8mb4_general_ci`; 0.9 does not expose a setting
  for it. Plaintext `caching_sha2_password` RSA authentication stays available
  through the `mysql-rsa` feature, which 0.9 no longer compiles in by default.
  The committed `.sqlx/` cache was regenerated for the 0.9 describe format,
  which records a collation id. The event read still types string columns as
  `String` and `created_at` as `DateTime<Utc>`.
- **`core` depends on `ulid` 3.0.0.** Generation calls `Ulid::generate`, the 3.0
  name of `Ulid::new`. Event and session ids are still 26-character Crockford
  Base32 strings with the same 48-bit millisecond timestamp prefix, so their
  stored text and sort order are unchanged.
- **The unit test lane (`test.unit`) may read `TMPDIR`, `TMP` and `TEMP`.**
  Part of the move of the TypeScript tier to Node.js (decision D32): the tests
  are being rewritten onto `node:` builtins inside their existing
  registrations, and a converted test makes its temp directory with
  `node:os` `tmpdir()`, which reads those variables (`TMP` and `TEMP` when
  `TMPDIR` is unset). The lane's child gains `--allow-env=TMPDIR,TMP,TEMP`
  and nothing else; it still has no run or net grant, and the integration
  lane already granted the same three. The first converted tests, `kernel/`
  and `context/`, assert with `node:assert/strict` and mock with `node:test`;
  `runtime.neutral` drops by the context files' 64 references (the kernel
  files held only registrations), and the lane's totals are in the pull
  request.
- **The ACP runners run on `node:` builtins, and the `serve-unix` profile
  grants `/bin/sleep`.** Part of the move of the TypeScript tier to Node.js
  (decision D32). Before it spawns an agent, the runner checks that
  `/bin/kill` can signal a negative process group by probing an inert child in
  its own group. That child was the runtime itself running an `eval` script,
  an argv only one runtime accepts; it is now `/bin/sleep 30`, which exits on
  its own if the runtime dies mid-probe. The `serve-unix` spawn grant, and so
  `dyfj start`, and the integration lane's run flags now name `/bin/sleep`;
  without it the probe fails closed with "ACP process-group signaling is
  unavailable", as before. The `/bin/kill` signaler spawns through
  `node:child_process`; a signaler that cannot start now fails with the fixed
  "ACP process-group signaling failed" diagnostic instead of the raw spawn
  error. The Codex profile's executable, directory and ownership checks use
  `node:fs/promises` and `process.getuid()`, and its private shim and shell
  profiles are written to an exclusively created random sibling (`wx`, mode
  `0600`) before the rename, as before with no existing file followed. The
  fixture profile starts the fixture agent with `process.execPath` and keeps
  the current runtime's `run --cached-only` argv until the fixture agent moves
  onto Node. `runtime.neutral` drops by the two files' 51 references; the
  lane's totals are in the pull request.
- **The web tools' DNS lookups go through a `node:dns` `Resolver`, and the
  `serve-unix` profile grants `sys` `networkInterfaces`.** Part of the move of
  the TypeScript tier to Node.js (decision D32). The `DnsResolver` port's real
  adapter (`src/tools/web/dns.ts`) now makes a `Resolver` per lookup on the
  system's default nameservers, so an abort cancels only that lookup, and it
  reads those nameservers before querying: a process that may not read them
  reports the resolver unavailable, as before. Reading them needs the
  `networkInterfaces` system-information grant, which the `serve-unix`
  profile, and so `dyfj start`, now carries; the test profile already did.
  The integration lane's grants are unchanged. One message can change: under
  `serve-unix`, a nameserver missing from the launch-time net grants (for
  example, `/etc/resolv.conf` changed after the runtime started) now reads
  "DNS lookup failed" rather than "unavailable"; the address check refuses the
  target either way. `runtime.neutral` drops by the file's seven references;
  the lane's totals are in the pull request.
- **The CLI and the server's process surface run on `node:process`.** Part of
  the move of the TypeScript tier to Node.js (decision D32). The CLI and the
  runtime read their arguments from `process.argv`, the working directory from
  `process.cwd()`, terminal detection from `isTTY`, and exit with
  `process.exit`; Ctrl-C is handled with `process.on("SIGINT")`, and the
  client's signal source is renamed `processSigintSource`. The CLI's
  stdout and stderr writes, its status and error lines included, go through a
  synchronous write-all loop over `node:fs` `writeSync` that writes the rest
  after a partial write and waits briefly on `EAGAIN`, because under Node one
  write to a slow pipe can take only one pipe buffer, and `console.error` to a
  pipe is asynchronous and can be cut off by `process.exit`; output under Deno
  is unchanged. The server's shutdown
  still tolerates a closed-resource error from the close path, now matched by
  the error's name. Grants and lane flags are unchanged. `runtime.neutral`
  drops by the seven files' references (23); the lane's totals are in the pull
  request.
- **A tool call that is not approved reaches the model as a refusal, and tool
  use ends for that turn.** Before, the model received exactly the client's
  reason, `operator declined`, which reads like what a command printed; on
  the local route nothing marked it as an error, so the model drew conclusions
  from it and kept issuing variants of the command, each raising another
  approval. Now the result starts `approval_denied: this <tool> call was not
  approved, so it did not run; this is not its output`, tells the model not to
  retry it or a variant, and gives the reason. It says "not approved" and not
  "the operator declined", because with no terminal nobody declined. A step in
  which any call was refused is followed by the same no-tools concluding call
  the loop already makes at the step limit and on a repeated step, with a third
  reason, so every refusal hands control back to the operator; calls already
  requested in that step still complete, and the stop reason stays `stop`.
  `toolCallCompleted` gains an optional `verdict: "approval_denied"`, present
  only on a refused call, so the bytes of every other frame are unchanged. The
  Rust REPL renders it as `⊘ <tool> declined by the operator` with no duration
  (the time on it is the approval wait), and the TypeScript CLI as
  `⊘ <tool> not approved`; a real failure still renders as a failure. The
  durable `tool_call` event keeps `action: "deny"` and `authz_basis:
  "policy:deny:approval-denied"`, and its `tool_result` carries the refusal; so
  does its `content`, except for a tool that defines its own event content (the
  connector tools), which keeps that provenance text and shows the denial in
  `action` and `tool_result`. The concluding call is final: a tool call it still
  asks for is dropped, so a model that ignores the instruction cannot raise
  another approval. Golden scenario `03-strict-mutation-rejected` is re-snapshotted for
  this (the refusal text in its text, event content and tool result, and its
  second provider call is now a `forced_conclusion`), and `13-bash-denied` is
  added (`specs/03-testing.md` §4).
- **The configuration directory's environment, resolver spawn and file reads
  run on `node:` builtins.** Part of the move of the TypeScript tier to Node.js
  (decision D32). `processEnv` reads and writes `process.env`; the three
  config loaders and the nameserver reader share one default text-file reader
  (`readTextFile`, from `node:fs/promises`), and a missing `config.toml` is
  recognised by the error's `code` (`ENOENT`), so an injected reader that
  throws a Deno `NotFound` keeps working. The secrets resolver starts its
  command with `node:child_process` under the same isolated environment. A
  command that cannot start, because it is missing or not permitted, still
  reads "cannot run the resolver command (not found or not permitted)" at once
  and never carries the configured path: the runtime reports that failure as an
  event and not as a thrown error, so the runner now handles the event instead
  of waiting for its timeout. A resolver killed by a signal reads "resolver was
  killed by <signal>". The "cannot read config" label names the error's `code`
  (for example `EACCES`) when it has one. `node:child_process` is now also
  allowed in `config/` by `scripts/arch-layers.json`. The boot summary, the
  grants and the config surface are unchanged. `runtime.neutral` drops by the
  eight `config/` files' references (23); the lane's totals are in the pull
  request.
- **The builtin tools' process spawning and file access run on `node:`
  builtins.** Part of the move of the TypeScript tier to Node.js (decision
  D32). `bash` and `git` start their command with `node:child_process` in its
  own process group, and at a timeout the group is stopped with three kinds of
  `/bin/kill` run, as the ACP runner signals its agent's group: TERM, a probe
  (`kill -0`) through the grace, then KILL. The short-lived helper process that
  carried the signals is gone. The file tools read, list, search and write
  through `node:fs/promises`, with one shared stat shape (`FileStat`) and error
  reasons chosen from the error's `code`; a device or inode of zero counts as
  an identity that cannot be verified, so the read is refused as before. The
  tools' limits, the exclusion contract, the status lines and the
  path-free error text are unchanged. Visible differences: a command that
  cannot be started reports Node's message (for example `spawn bash ENOENT`),
  and a group made only of unreaped zombies at the settle bound now reads as
  still present, for the milliseconds until they are reaped, where it read
  "stopped". `node:child_process` is confined to `tools/` and the ACP runner by
  `scripts/arch-layers.json`. `runtime.neutral` drops by the seven builtin
  files' references (51); the lane's totals are in the pull request.
- **The Unix-socket JSON-RPC transport runs on `node:net` behind a
  `ByteConnection` port.** Part of the move of the TypeScript tier to Node.js
  (decision D32). `transport/connection.ts` names what the peer, client and
  listener need from a socket: `read()` returns the next chunk or null at end
  of stream, `write()` resolves once every byte is accepted, `close()` is
  idempotent, and `SocketHost` dials and binds a path. The one adapter,
  `transport/node-socket.ts`, is the only non-test module that imports
  `node:net` (`scripts/arch-layers.json` now confines the package to `transport/`). Every
  socket opens with `allowHalfOpen`, so a request that arrives just before the
  client's FIN is still answered. The peer no longer owns a read buffer or a
  partial-write loop, and socket-file hygiene and the 0700 socket directory use
  `node:fs`. The wire, the socket path, the grants and the lane flags are
  unchanged. One visible difference: a missing socket now fails with an error
  whose `code` is `ENOENT` (message `connect ENOENT <path>`), which the CLI's
  existing "runtime not reachable" check already matches. `runtime.neutral`
  drops from 3,225 references in 253 files to 3,219 in 250: the four transport
  source files leave the list, and the new adapter test and the lowered peer
  fakes account for the rest.

### Added

- **A `typecheck.tsc` gate lane.** It runs `tsc --noEmit` with Node's types
  over the root `tsconfig.json`, which covers `prototype/src`, `testing`,
  `examples`, `mcp`, `diagnostics` and `scripts`, plus `schema/`,
  `contracts/` and `scripts/`, with `strict`, `nodenext`,
  `verbatimModuleSyntax`, `allowImportingTsExtensions` and
  `erasableSyntaxOnly`. It runs in the full gate and `test:fast`, alongside
  the `deno check` lanes. Files that still use the `Deno` global or `@std/*`,
  and the files that import them, are on the tsconfig's `exclude` list until
  they port. Four type names that only Deno's DOM library declared
  (`ReadableStreamReadResult`, `RequestRedirect`,
  `TextEncoderEncodeIntoResult`) are now derived from globals both checkers
  know; no behaviour changed.

- **The runtime enforces its egress, spawn and environment limits at its own
  seams.** Before, the only limits on which hosts the runtime reached, which
  binaries it started and which environment variables it saw were the Deno
  permission flags, which Node's permission model cannot express (it has
  all-or-nothing network and child-process switches and no env control). One
  product-owned policy (`prototype/src/config/runtime-policy.ts`) now holds
  the static lists and composes the operator's entries. The launcher builds
  the runtime's Deno grants from it, and the engine composes the same policy
  at boot and checks it in code:
  - every HTTP request (provider calls, external MCP discovery and calls,
    memory recall, the web tools' direct fetch) goes through one guarded
    fetch that refuses a `host:port` outside the policy and rechecks each
    redirect hop. The refusal names only the `host:port` and the
    `[network] allow` key, never the URL's path, query or credentials. A
    refused provider call fails as the new `egress_refused` provider failure;
  - the Dolt pool refuses any endpoint but the configured `DOLT_HOST` and
    `DOLT_PORT`, and that endpoint is a network policy entry, so the
    runtime's permission flags grant it too;
  - every child process (the `bash` and `git` tools and their stopper, the
    secrets resolver, the ACP agent, signaler and probe, the CLI's start of
    the runtime) goes through one guarded spawn that refuses a binary outside
    the run list before anything starts. The secrets resolver's refusal, like
    its other reasons, does not name the resolver's path;
  - `dyfj start` gives the runtime an explicit environment, exactly the
    policy's names plus `TMPDIR`, `TMP`, `TEMP` and `DENO_DIR`, and nothing
    inherited. The launcher reads `prototype/.env` itself (ambient values
    win) and no longer passes `--env-file` to the runtime, so a `.env` name
    outside the policy does not reach it either.

  A test fails when the policy module and the `deno.json` profiles disagree.
  Accepted risks: a compromised dependency can still open its own connection
  or process, and the web tools' DNS preflight queries the system nameservers
  without a guard; an OS-level sandbox is the planned follow-up for both.

- **`[network] allow` in `~/.dyfj/config.toml` adds hosts to the runtime's
  network policy**, for example a local model server on a port the static
  list does not name: `allow = ["127.0.0.1:1234"]`. Each entry is exactly
  `host:port` (port required, IPv6 bracketed; no scheme, path, wildcard,
  comma or whitespace); an invalid entry fails the config load. Both the
  launcher's Deno grant and the engine's guard read the list. Restart the
  runtime after changing it. Runtime data such as a model catalog row's
  `base_url` never adds a host.

- **Test files that register with `node:test` now run under `node --test`,
  with a per-file leak check.** Deno's sanitizers do not see `node:`
  resources: a leaked `node:net` server or socket, or a `node:child_process`
  child, passed unnoticed, and in a file that registers with `node:test` they
  checked nothing. The unit, integration and golden lanes now route each
  discovered file by its own content (`prototype/scripts/test-files.ts`): a
  file that registers a test or hook with `node:test` runs under
  `node --test`, one process per file, after the lane's `deno test` subset; the
  rest run under `deno test` exactly as before; a file that registers with
  both fails discovery, naming the file. Each Node file's process preloads a
  handle check (`prototype/testing/node-handle-check.ts`) that fails the file
  when a server, socket, timer or child process is still live after its last
  test, names the leaked resource types, and exits so the run cannot hang. The
  check is per file, coarser than a per-test sanitizer. Each lane prints a
  count line for its Node files beside `deno test`'s own, parsed from the TAP
  summary, and fails when the summary is missing, so moving files cannot drop
  tests from a lane's output unnoticed. The runners require Node 26 and say
  so when it is missing, and `node` joins their run grants. `node --test`
  and its per-file processes stay in the lane's process group, and a gate
  test shows a hung Node test file stopped at the lane deadline. Four test
  files already registered with `node:test` and now run under Node, and two
  more were converted by hand so CI exercises the Node path in the unit and
  integration lanes: `src/cli-idea-local.test.ts` and
  `src/server/events-asof.integration.test.ts`. `deno task test:file` now
  rejects any `*.integration.test.ts` path before either runtime starts, exiting
  2 with a message that names the file and the integration lane; it used to rely
  on the permission sandbox denying the file's first access, which a Node-routed
  file does not have. The testing spec and README now describe `Deno.test`
  and `node:test` as coexisting during the move, with assertions and mocks
  from `node:`, instead of `Deno.test` with `@std/assert` as the only
  framework. Test discovery reads the tree with
  `node:fs`. The docs that said the sanitizers catch every leaked resource are
  corrected.

- **Dependabot now watches `prototype/`'s npm packages, and its npm and deno
  lanes declare the 72-hour release-age floor as a cooldown.** Since npm became the
  only resolver of npm packages, `prototype/package.json` and
  `package-lock.json` had no update lane, so the shipped dependency tree got no
  update pull requests. `.github/dependabot.yml` adds a weekly npm lane for
  `prototype/` with `cooldown: default-days: 3` and
  `versioning-strategy: increase`, which rewrites an exact pin to the new exact
  version. The `@agentclientprotocol/codex-acp` ignore rule moves from the deno
  lane to the npm lane, where that package now lives, and the deno lane gains
  the same 3-day cooldown. `dependency.policy` now checks the config: a tracked
  `package.json` with no npm lane for its directory fails
  (`dependabot-npm-unwatched`), as does an npm or deno lane without a cooldown
  of at least 3 days or with `include`/`exclude` carve-outs
  (`dependabot-cooldown`), an npm lane with any versioning strategy other than
  `increase` (`dependabot-versioning-strategy`). A lane key or a value the
  policy decides on that the check cannot read fails as `dependabot-unparsed`
  rather than being skipped. That includes a double-quoted scalar with a
  backslash escape: the check rejects escapes rather than decoding them, so a
  spelling such as an escaped `deno` cannot slip a lane past the cooldown
  rule. Settings the policy does not decide on, such as `schedule` and
  `ignore`, are not read.

- **A `runtime.neutral` gate lane ratchets references to the `Deno` global
  down to zero.** Decision D32 moves the TypeScript tier from Deno to Node.js
  on a `node:`-only API surface, and nothing yet measured that progress or
  stopped a new branch adding a reference. `scripts/runtime-neutral.ts`
  counts each whole-word `Deno` (identifier boundaries, comments and strings
  included) in every git-tracked `.ts` file, so a member access, an optional
  chain, an index, a value passed on, a destructuring and an alias all count,
  and compares each file to the committed
  `scripts/runtime-neutral-exceptions.json` (`path`, `count`, `reason`). The
  ratchet is exact: a file with references and no entry, a count above its
  entry, a count below it (the entry must be lowered in the same change), an
  entry for a file that is gone or has no references, and a malformed or
  duplicate entry all fail. It prints one report line on every run and is
  reported under `test.aggregate`, so the receipt check ids are unchanged; it
  is in the `test:fast` subset beside `arch.imports`. The baseline is 3,225
  references in 253 files, all recorded in the list; later port leaves lower
  their files' entries, and once none remain the list is `[]`. The lane and
  its test use `node:` builtins only, so they add no reference and need no
  change when the gate itself is ported.
- **`bash` takes a per-call `timeoutSec`, shown in the approval prompt.** The
  agent-loop `bash` tool accepts an optional whole number of seconds before
  the command and its whole process tree are stopped. Absent, the 120 s
  default stands; a value above the 600 s ceiling, zero, a negative number or
  a fraction is refused before the approval prompt with a reason that names
  the accepted range (`timeoutSec must be at most 600`), never clamped, so the
  model learns the limit. The approval request's title now carries the
  effective deadline, `Run Bash Command (timeout 300 s)`, and both the Rust
  REPL and the TypeScript client show it as sent, so the operator approves the
  duration along with the command. The tool description states the default
  and the ceiling, and the value is recorded on the durable `tool_call`
  event's arguments like any other argument. For tool authors, a
  `CommandDefinition` may now set `approvalTitle(call)` to vary the prompt's
  title per call, and `integer` and `number` schema properties may declare
  inclusive `minimum` and `maximum` bounds, which argument validation
  enforces and the corrective feedback renders (`1 to 600`). The `git` tool's
  30 s deadline is unchanged.

- **llama.cpp is a local provider, with Qwen3.6 35B-A3B as its default.**
  The `llama-cpp` provider reaches `llama-server`'s OpenAI-compatible endpoint
  on `http://localhost:8080/v1`, and the engine's net grants allow loopback
  port 8080. `llama-cpp/qwen3.6-35b-a3b` declares the served 32K context and
  tool calls; migration `014` adds it to existing databases and deactivates
  the previous DeepSeek row without deleting it. An unconfigured bare turn
  prefers this row, then Ollama's separate `qwen3.6:35b-a3b` row. The
  operator's configured default still wins over this preference order.

- **A bare `dyfj` on a terminal opens the Rust REPL.** When a `dyfj-repl`
  binary is available (`DYFJ_REPL_BIN`, `core/target/release/dyfj-repl` or
  `PATH`), every argument is one it takes (`--model`, `--approve-paid`,
  `--fast`, `--session`, `--workspace`, `--socket`) and neither
  `DYFJ_WORKBENCH_TIER` nor `DYFJ_WORKBENCH_HINT` holds a value the
  TypeScript client applies, the launcher hands the
  interactive session to it after autostart; otherwise the TypeScript REPL
  opens as before. `DYFJ_REPL=ts` keeps the TypeScript REPL and
  `DYFJ_REPL=rust` requires the Rust one for interactive sessions on a
  terminal; piped input stays on the TypeScript REPL either way. The Rust
  REPL also refuses an unknown or unroutable `--model` at launch, listing the
  available models, instead of failing the first turn.
- **The Rust REPL can be a daily driver.** `dyfj-repl` now sends the same
  turn request as the TypeScript client: the chosen model and fast tier, the
  per-session paid opt-in, and the workspace for a new session, set with
  `--model`, `--fast`, `--approve-paid`, `--workspace` and `--session` (or
  `DYFJ_WORKBENCH_MODEL` and `DYFJ_WORKSPACE`); `--session` takes the id or
  the slug `dyfj sessions` lists and refuses anything else at startup, and the
  startup posture line names the chosen model, fast tier and paid opt-in
  rather than the runtime's defaults. Each turn ends with a receipt
  line naming the model, turn and session cost, tokens, prompt-cache reads and
  writes when reported, tool steps and the route reason. The commands
  `/model`, `/fast`, `/session` (show, list, switch), `/friction`, `/idea mark`,
  `/idea list` and `/help` are recognised only when typed alone on one line, so
  pasted text that contains them stays prompt text and an unknown `/word` is
  sent as a prompt; the input length limit applies to them too. Ctrl-C
  while a read-only command waits on the runtime abandons it without
  cancelling the next turn. The two writes do not return early:
  `/friction` waits for the runtime to settle its post and denies the
  approval it then asks for, and `/idea mark` waits for the runtime to
  record the idea, so a retry cannot record it twice. `/friction` names a
  slash command in its context only when it was typed just before, with no
  turn in between. `/model` refuses unknown and unroutable slugs.
  `/friction` posts only the workspace's name, never its path. A request
  abandoned mid-write no longer leaves a partial frame on the connection.
- **A runtime that started with secrets unavailable says so up front.**
  When a declared secret pointer fails to resolve at boot (a locked vault, a
  timed-out resolver), `runtime/status` now lists it under
  `unavailableSecrets` with the env var (or, for a `[secrets.named]`
  credential, its name) and the resolver's value-free reason. `dyfj status` and the Rust REPL print one line per failed pointer at
  startup, with the recovery: fix what the reason names (a locked vault, a
  failing resolver command, a bad pointer) and restart the runtime, since
  pointers resolve only at boot. A clean start leaves the field out.
- **Test lanes have deadlines and outlive neither a hang nor a killed gate.**
  The aggregate gate stops `test.unit` at 120 s and the isolated-Dolt
  integration and golden lanes at 900 s (`DYFJ_TEST_BOUND_SEC` overrides all
  three, in whole seconds up to 2147423), tearing the lane down as on an
  interruption and failing it with a message naming the deadline. The gate
  starts each of the three runners directly as the leader of its lane's
  process group and hands it a backstop 60 s past that deadline and a random
  lane token, which an idle same-group token carrier holds on its command line
  for the whole run. When its work is done the runner stops its own process
  group (TERM, then KILL to whatever is left), so a same-group descendant does
  not outlive the lane even when the gate was killed; if the gate is gone and a
  test hangs, the backstop stops the child the runner is waiting on and then
  its group, and a runner still running 30 s past its backstop stops its group
  and exits regardless. The gate records each running test lane's group and
  token under `$HOME/.dyfj/run/gate-lanes/` and, at its next start, stops a
  group left by a gate that is no longer running, only when a live member of
  that group still carries the lane token. New gate orchestration tests cover
  each case with a lane whose test leaves a same-group grandchild that ignores
  TERM.

- **The CI gate can be run manually**: `.github/workflows/gate.yml` accepts
  `workflow_dispatch` on any branch, with a required `range_base` input that
  binds the release range a manual run has no push or pull-request base for.
  It runs the same `deno task test` jobs with the same read-only token and no
  secrets. This lets repeated-run evidence (such as a count of consecutive
  gate runs without timeout-class failures) come from real CI runners without
  pushing commits to a pull request.

- **Git hooks against AI-tool attribution**: `.githooks/commit-msg` refuses a
  commit whose author or committer is an AI tool identity (including one given
  with `--author`, and merge commits), since GitHub turns each distinct commit
  author into a `Co-authored-by` trailer when a pull request is squash-merged,
  and strips `Co-authored-by` trailers naming a tool, `Claude-Session` trailers
  and "Generated with/by Claude Code" footers from commit messages.
  `.githooks/pre-push` checks the commits being pushed for the same identities
  and message lines, catching commits that skipped `commit-msg`. Tools are
  recognized by exact name or address, so a person whose name contains a
  tool's name is unaffected. Enable them per clone with
  `git config core.hooksPath .githooks`.
- **Row types generated from the DDL, with two schema gate lanes**:
  `schema/codegen.ts` applies `schema/current/` then `schema/catalog/` to a
  disposable Dolt repository, reads `information_schema`, and writes
  `prototype/src/store/generated/rows.ts`: per table a `<Table>Row` (as the
  driver decodes it) and `<Table>Insert` (NOT NULL columns without a default
  required), the column-name tuple, each column's declaration, and the SQL
  enum unions (`EventType`, `MemoryVisibility`, `MemoryInject`, ...). The
  `schema.codegen` lane regenerates it and fails when the committed file
  differs, so a DDL change without `deno task schema:codegen` fails the gate.
  The `schema.equivalence` lane (`deno task schema:equivalence`) applies
  `current/` + `catalog/` and `history/` + `migrations/` to two repositories
  and fails on any difference in tables, columns, types, nullability,
  defaults, ON UPDATE clauses, indexes, enums, constraints (with their key
  columns and, for foreign keys, the referenced table, columns and rules) or
  check constraints. Catalog data is not compared.
- **Typed event writes**: `journal.commit` takes the generated `EventInsert`,
  and every event the runtime appends is built by its per-type constructor in
  `prototype/src/store/events/builders.ts` (`sessionStartEvent`,
  `toolCallEvent`, `providerCallEvent`, ...), which requires the fields that
  type always carries. A misspelled column, a wrong value type or a missing
  NOT NULL field is now a compile error instead of a rejected INSERT. The
  builders only set `event_type`; the rows written are unchanged.

- **Rust REPL front-end (`core/dyfj-repl`)**: an interactive client that owns
  the terminal and speaks the existing Workbench UDS protocol. The agent loop
  is untouched — it stays server-side in `prototype/`, and this is a second
  client of it.

  It exists to make a pasted prompt behave like a typed one. The TypeScript
  REPL borrows Node's `readline` through Deno's compatibility layer, which
  splits a multi-line paste into one turn per line; the layer also lacks the
  bracketed-paste markers Node added in 2023, so enabling them there corrupts
  input rather than fixing it. Owning the terminal in Rust gets paste, line
  editing and history from `rustyline` instead of reimplementing them.

  At startup it prints a posture line from `runtime/status`: the default
  model, its tier and locality, whether paid inference is approved or off
  (hosted turns fail closed), the permission level and the tool-step limit.

  An approval is read only when both the question and the answer are on an
  interactive terminal. Without terminal input there is no operator and a
  prewritten line on a pipe would answer the request; without terminal output
  the request's details go somewhere the answering operator cannot see, so
  redirecting output would collect consent for a command, an amount and a limit
  that were never displayed. A line typed at the terminal while a turn is running does not answer
  a later prompt either: the request is written and flushed, then pending
  input is discarded, and the answer is read after that. If showing the
  request or discarding that input fails, the prompt is not read at all and
  the request is denied, because a warning would not stop a queued keystroke
  from answering. Approval arguments are shown in full rather than
  clipped, and control characters are replaced in the runtime-supplied text
  that reaches the terminal — approval titles and arguments, streamed answers,
  receipt text, tool names, error messages and the posture line — so neither
  truncation nor an escape sequence can hide what is being approved. Sanitising
  only the approval would leave a streamed answer, or an error, able to change
  terminal state before the prompt appears. Answer text keeps its newlines and
  tabs so paragraphs and code blocks render; carriage returns are dropped from
  it, and everywhere else newlines and tabs become spaces.

  A budget request is not a tool call and is not rendered as one. Its amounts,
  limits and crossed scopes arrive in named fields with a preformatted warning
  rather than in `arguments`, so it is shown with that warning and a line
  naming what approving authorises. A spending request whose warning cannot be
  read is denied rather than reduced to a bare question: an approval nobody
  could read is not consent. A request that offers options is refused unless
  every option can be read, as the TypeScript CLI requires: each needs an id, a
  name and a known kind, ids are unique, and there are at most 16. It does not
  fall back to yes/no, where `y` would grant broader consent than any option
  offered.

  Ctrl-C cancels an in-flight turn through `turn/cancel` and leaves the session
  alive; a second press abandons the wait. Inside an approval prompt Ctrl-C
  denies that approval instead, which is a different path. Ctrl-D at the
  ordinary prompt exits. A panic restores echo, line editing and the cursor;
  there is no termination-signal handler, so a SIGTERM mid-read exits without
  restoring.

  One approval is handled at a time, on the loop that issued the turn, so the
  prompt on screen is the request being answered. That costs an earlier warning
  — a runtime disconnecting mid-approval is not reported until the operator
  answers. Approvals carry no turn id, so a delayed approval from an abandoned
  turn can still be presented during a later one; tagging them is a protocol
  change rather than a client fix.

  When the runtime abandons an attempt and starts again, the answer shown so
  far is marked as abandoned and the turn is treated as having displayed
  nothing authoritative — otherwise a replacement that arrives only in the
  receipt would be suppressed, leaving the abandoned attempt on screen as the
  answer. Tool-call markup that executed nothing is reported rather than left
  to read as tool activity.

  Known limits are recorded in the source where they are met, not left to be
  rediscovered: approvals and frames carry no turn id, so a delayed one from an
  abandoned turn can appear during a later turn; no closed state is recorded
  after the reader ends; and the submission ceiling bounds what is remembered
  rather than what is allocated.

  Frames from the runtime are capped at 16 MiB, the TypeScript peer's
  ceiling; a larger one, or a stream that passes the ceiling without a newline,
  closes the connection and fails the requests waiting on it. So does a frame
  that is not valid JSON, which could be the response a request is waiting
  for; skipping it would leave that request waiting with nothing on screen.

  Not yet: model switching, session resume and the other interactive commands
  remain in the TypeScript CLI, which is unchanged and still the entry point.

- **A `Deno.test` unit lane and shared test fakes**: new tests can now be
  written with `Deno.test`, `@std/assert` and `@std/testing` (pinned in the
  prototype import map) and run in a fast lane of their own.
  `deno task test:unit` in `prototype/` runs every non-integration, non-golden
  `Deno.test` file with `deno test --parallel`, the op and resource sanitizers
  enabled (opt-in in the pinned Deno), and no run, net, or env permission; the
  aggregate gate runs it as `Prototype unit Deno.test suite (test.unit)`,
  including under `deno task test:fast`, and the prototype `deno task test` runs
  it before Vitest. `prototype/testing/fakes/` provides the first port fakes,
  each with its own tests: `ManualClock`, `SequentialIds`, `MapEnv`, and
  `fakeIo`. The three copies each of the `fakeIo` and `buildClock` test helpers
  now import these instead. During the transition a test file's framework is
  read from its imports as `deno info --json` reports them: files whose static
  imports reach `vitest`, directly or through a helper module, stay under
  Vitest, which now excludes every other `*.test.ts`.
- **`arch.imports` gate lane (ratchet mode)**: `scripts/arch-imports.ts` builds
  the module graph of `prototype/src`, `prototype/mcp`, `prototype/scripts`,
  and `prototype/diagnostics` (once it exists) with `deno info --json`, plus a
  `deno lint` plugin that reports every dynamic `import()`, and checks it
  against the layer rules in `specs/01-architecture.md` §3–4, kept as
  data in `scripts/arch-layers.json`. It detects import cycles (type-only edges
  included), upward and non-listed same-layer edges, `cli/` imports outside its
  allow-list, and dynamic local imports. Today's violations are committed in
  `scripts/arch-imports-baseline.json` — three cycles (`mcp-tools` ⇄
  `web-tools`, `workbench` ⇄ `external-agent-runtime`, `sessions` ⇄
  `idea-packet`) and 32 entries in all. The lane fails on any violation not in
  the baseline and on any baseline entry that no longer occurs, so the count
  can only go down. Intentional cycles need a named entry in
  `scripts/arch-cycles.json` with exact edges inside an import cycle, a
  justification, and an existing test file; an entry exempts those edges from
  the cycle and dynamic-import rules only. The list starts empty. Deep imports
  that bypass a `mod.ts` and a size report (modules over 600 lines, functions
  over 150 lines) are printed without failing. The lane runs in both
  `deno task test` and `deno task test:fast` under the existing
  `test.aggregate` check id.

### Changed

- **Dependabot no longer proposes bumps for `@agentclientprotocol/codex-acp`.**
  The `codex-chatgpt` runner asserts an exact adapter version at launch and
  two test fixtures pin the same string, so a bot bump of that package alone
  cannot pass the gate. External-agent work is deferred; the adapter is
  upgraded deliberately, pin and fixtures together, when it resumes. The other
  Deno, Cargo and workflow-action surfaces are unchanged.
- **The Rust REPL restores the whole terminal, not a subset of its flags.** On
  exit and on panic it now replays the termios captured before rustyline took
  the terminal, comparing every field (including `c_line` on Linux) rather than
  re-enabling only echo, line editing and signal generation — so an input flag
  or a VMIN/VTIME change an editor left behind no longer survives into the
  operator's shell. The termios replay happens only when the current settings
  differ from the snapshot, and reports a failed restore on stderr. The
  bracketed-paste and cursor reset is independent of termios, so it is written
  on every restore (to a terminal), whether or not a snapshot existed or
  changed.

- **The workspace file tools are split by job.** `tools/builtin/file.ts` was
  1,929 lines, past the 1,000-line module ceiling, and `executeGrepFiles` was
  past the 200-line function ceiling; both carried size exceptions. The module
  now holds only the six `define*` functions. The executors sit beside it:
  `file-read.ts` (`read_file`, `list_files`), `file-write.ts` (`write_file`,
  `edit_file`), `file-search.ts` (`grep_files`, `glob_files` and their
  traversal), and `file-glob.ts` (the glob matcher), all over the containment,
  verified reads and output escaping in `file-access.ts`. Grep's completeness
  notes are built by one helper from a tally of what the call skipped. Tool
  behavior and output are unchanged, and both size exceptions are gone.
- **Provider request and stream tests folded into the conformance kit.** The
  kit takes named `cases` beyond its required fixtures, each a recorded
  exchange run under the same invariants. The unit tests that called the
  Anthropic, Gemini and OpenAI-compatible request builders and stream-line
  parsers directly (`request.test.ts`, `stream.test.ts`,
  `stream-line.test.ts`) are now such cases in each adapter's
  `conformance.test.ts`, so they assert the request the adapter sends and the
  result and frames it returns, not a helper's return value. The
  OpenAI-compatible check that a legacy reasoning alias is not read twice is
  now pinned through the reasoning-token estimate the turn reports. Turn-level provider tests (limits,
  aborts, errors, usage, tool calls, text-markup recovery) already drive the
  adapter through the scripted transport and stay as they are. The
  `add-provider` recipe and `specs/03-testing.md` say where such cases go. No
  runtime code changed.

- **Inline test support moved into `prototype/testing/`.** Tests no longer
  define their own fake `fetch` functions or loopback servers. Code that takes
  `typeof fetch` rather than the `HttpTransport` port (the web fetch tool, the
  bounded MCP fetch, the diagnostics) is now tested through
  `ScriptedHttpTransport.fetchLike`, the same scripted fake behind the platform
  `fetch` signature, which passes the `HttpTransport` conformance suite.
  `testing/servers/` gains `scripted-http-server.ts` (the loopback server the
  real-`fetch` conformance run uses) and `listeners.ts` (a listener that accepts
  and never answers, a connected Unix-socket pair, and a stale socket file left
  by a killed listener); the canary test uses the shared loopback model server,
  and the MCP redirect tests use the shared loopback HTTP listener. The CLI
  `stop` test for a refused connection now runs against a genuinely stale
  socket: before, a cleanly closed listener removed its file, so the test
  exercised a missing socket instead. No runtime code changed.

- **Ten top-level prototype modules moved into their layer directories.**
  `src/secrets.ts` is now `src/config/secrets.ts`; `src/utils.ts` is
  `src/store/model-selected-event.ts`; the external MCP adapter
  (`src/mcp-tools.ts`), MCP trace-context rules (`src/mcp-conformance.ts`) and
  memory recall (`src/memory-search.ts`) are under `src/tools/mcp/` as
  `adapter.ts`, `conformance.ts` and `memory-search.ts`; and the memory record
  format (`src/memory.ts`) is `src/tools/builtin/memory-records.ts`. Their tests
  moved with them. Their callers outside the unit now import them through
  `config/mod.ts`, `store/mod.ts` and `tools/mod.ts`. The four manual diagnostic helpers
  (`model-response-modes`, `context-size-response`, `structured-output`,
  `workbench-events`) moved to the new `prototype/diagnostics/`, outside the
  runtime graph; the typecheck and unit-test file lists now include it.
  `scripts/arch-layers.json` maps only the ACP runner and the interactive REPL
  by name. No behavior changes.

- **The `arch.imports` lane fails at the runtime size limits.** A runtime module
  over 1,000 lines, or a function in one over 200 lines, now fails the gate
  unless `scripts/arch-size-exceptions.json` names it with its reason and the
  size it may not exceed. An excepted module or function may shrink but not
  grow, and an exception for one back under its limit must be removed. The
  file starts with 22 entries: the ACP runner (deferred with its
  restructuring), the interactive REPL (being replaced by the Rust client),
  and the file tools, web tools, idea/packet domain, OpenAI-compatible stream
  and adapter, MCP and secrets config parsers, external MCP commands and the
  memory MCP server, whose splits are deferred past phase 1. The 600- and
  150-line targets stay a non-failing report.

- **A Markdown-only pull request runs only the gate's policy lanes and the lanes
  that read Markdown.** When every path a pull request's release range changes
  is Markdown (deletions included; a rename to a `.md` name does not count),
  `deno task test` runs `subject.resolve`, `subject.digest`, the retired-surface
  scan, both public-safety tree scans, `secret.diff`, `diff.whitespace`,
  `markdown.links`, `shell.parse`, `dependency.policy` and `receipt.schema`,
  plus the two contract lanes, whose closure report reads `closure-claim`
  markers in the Markdown. It names each lane it skips (unit, integration,
  golden, schema, `arch.imports`, typecheck, orchestration and Rust lanes)
  before it starts. Its `gate-status` line reports `"mode":"docs-only"` and it
  makes its own success claim, not the full green bar's. The decision is made
  inside the gate (`scripts/change-scope.ts`), not by a workflow path filter, so
  both CI jobs still report a status. A push to `main`, a manual dispatch and
  every local run keep the full gate. The `test` task now reads
  `GITHUB_EVENT_NAME`.

- **The aggregate gate reports every failing lane.** A failing lane no longer
  stops `deno task test` or `deno task test:fast`: every remaining lane still
  runs, and the gate ends by listing each lane that failed (`✗ N of M lanes
  failed:`, one lane per line) before its `gate-status` line. The exit code is
  unchanged: it is still the first failing lane's code (124 past a deadline,
  127 for a lane that could not start). Only an interruption stops the gate
  early; one that arrives after a failure keeps that failure's code, and the
  `gate-status` result reads `interrupted` because the run is incomplete,
  with the failed check still reading `fail`.

- **The isolated-Dolt integration lane runs with the op and resource
  sanitizers**, so a test there that leaks an op, a timer, a resource or a
  child process fails at that test. The two test-side leaks this found are
  fixed: the isolated Dolt fixture clears its shutdown timeout once the server
  exits, and the memory-recall UAT fixture test releases its child's pipes. The
  secrets-resolver timeout case, where the resolver abandons a stuck child's
  output by design, runs in a suite of its own with both sanitizers off and a
  comment saying why.

- **`deno task test` in `prototype/` is the typecheck plus `test.unit`.**
  `deno task test:file <path>... [--filter <pattern>]` runs the named unit test
  files under the unit lane's grants and sanitizers, without the full
  typecheck. It takes only test file paths and one `--filter`, and exits 2 on
  anything else, so it cannot run every test or change the lane's flags.

- **The ACP client, session-map, external-agent runtime and ACP runner tests
  run on `Deno.test` instead of Vitest**, with every case kept. Each file is
  split by tier: the pure cases stay in `acp-client.test.ts` (22),
  `acp-session-map.test.ts` (30) and `external-agent-runtime.test.ts` (12) in
  `test.unit`, and the cases that spawn the ACP fixture agent, read the
  process environment or build symlinks move to `*.integration.test.ts` (71, 7
  and 78). `acp-runner.integration.test.ts` moves from Vitest to the
  integration lane's `Deno.test` invocation, the last integration file on
  Vitest, so the integration lane no longer starts Vitest at all. The runtime
  tests no longer mock `kernel/ids.ts` and `store/sessions.ts`; each test
  injects a `MemoryStore` and injects write failures through the journal it
  hands the runtime. That invocation now points `TMPDIR` at a directory of its
  own, removed afterwards, and grants read and write on it alone; the grants
  on the whole system temp roots, which the Dolt fixture, secret-resolver,
  launcher, launch-grant and repo-context tests had used, are dropped, since
  those tests now make their temp directories there too. It also gains
  `--allow-sys=uid` (the Codex profile builder checks directory ownership)
  and the env names the ACP tests read or set: `ACP_FIXTURE_AMBIENT_VALUE`,
  `ANTHROPIC_API_KEY`, `DYFJ_MEMORY_MCP_TOKEN`, `SSH_AUTH_SOCK`,
  `DYFJ_NODE_PATH`, `DYFJ_CODEX_TOOLCHAIN_PATH` and `DYFJ_CODEX_RUSTUP_HOME`.
  Product behavior is unchanged.

- **The REPL, launcher, launch-grant, repo-context and `deno.json` task tests
  run on `Deno.test` instead of Vitest**, with every case kept.
  `src/cli.test.ts` (the REPL) stays a unit test. Its `deno.json` task cases
  moved out: the one that only reads the committed task strings to
  `scripts/deno-tasks.test.ts` (unit), and the three that run
  `codex-chatgpt-login` through `/bin/sh` to
  `scripts/deno-tasks.integration.test.ts`. Three files moved to the
  integration tier because they spawn processes or build symlink fixtures:
  `scripts/dyfj-launcher.test.ts` became `dyfj-launcher.integration.test.ts`,
  and the Vitest-only `grants.platform.test.ts` and
  `repo-context.platform.test.ts` became `grants.integration.test.ts` and
  `repo-context.integration.test.ts`. The fixtures now use the system temp
  directory instead of the working tree, and create symlinks with `ln -s`. The
  integration lane's `Deno.test` invocation gains only what these tests use:
  run grants for `/bin/ps`, `/bin/sh`, `bash`, `/bin/bash` and `ln`, the temp
  roots, and the `DENO_DIR` and `DYFJ_WORKBENCH_CONTEXT_TOKENS` env names. The
  aggregate gate now forwards a caller's `DENO_DIR` to its lanes, and the
  integration lane passes it on to its children; when it is unset, the
  launcher tests fall back to Deno's own per-platform cache (`~/.cache/deno`
  off macOS) instead of the macOS path they used everywhere. Product behavior
  is unchanged.

- **Twelve more prototype test files run on `Deno.test` instead of Vitest**:
  `model-response-modes`, `runtime-sigint`, `workbench-events`, `secrets`,
  `memory-search`, `mcp-conformance`, `mcp-tools`, `context-size-response`,
  `structured-output`, `scripts/add-import-extensions`,
  `scripts/deno-executable` and `scripts/isolated-dolt-fixture.integration`,
  with every case kept. Pure cases run in `test.unit`. The seven
  secret-resolver cases that spawn `bash` moved to
  `src/secrets.integration.test.ts`, and the redirect case that binds a
  loopback socket moved into `src/memory-search.integration.test.ts`.
  `scripts/isolated-dolt-fixture.integration.test.ts` now runs under the
  integration lane's `Deno.test` invocation instead of Vitest; its two
  fixture-setup cases keep their 30-second bound by aborting setup through the
  fixture's own signal, since `Deno.test` has no per-test timeout. That
  invocation gains only what these tests use: `dolt` and `bash` run grants,
  the temp roots, `../schema`, and the `TMPDIR`/`TEMP`/`TMP` and
  `LEAKY_AMBIENT` env names. Product behavior is unchanged.

- **The `dyfj` client's turn code moved out of `src/cli.ts`, which is now the
  interactive REPL only.** The turn request and socket turn with its
  cancellation (`src/cli/turn-client.ts`), the interactive mid-turn approval
  prompt (`src/cli/approval.ts`, shared by `exec` and the REPL), the one-shot
  `exec` command (`src/cli/commands/exec.ts`), and the turn's terminal
  rendering (`src/cli/render/`: streaming markdown and runtime-event lines,
  the busy spinner and its label sanitizing, the receipt line) are separate
  modules. `src/busy-spinner.ts` and `src/streaming-markdown.ts` moved into
  `src/cli/render/` unchanged. Turns, approvals, cancellation, output and exit
  codes are unchanged; the golden suite passes with no snapshot diff. Their
  tests moved to `Deno.test` beside them, with the shared turn fixtures in
  `prototype/testing/builders/turn-client.ts`; the real-socket turn round
  trip runs in the integration lane.

- **The `dyfj` client's entrypoint is `prototype/src/cli/main.ts`.** Argument
  parsing, config resolution and help (`src/cli/args.ts`), the client's
  terminal and socket ports (`src/cli/io.ts`), the `models`, `sessions`,
  `status`, `stop` and `start` subcommands (`src/cli/commands/`), and the
  runtime launch with its permission-grant computation (`src/cli/launcher/`)
  moved out of `src/cli.ts`, which keeps the interactive REPL and the one-shot
  turn and no longer runs as a program: `deno run src/cli.ts` does nothing.
  `deno task compile-cli`, the `dyfj` launcher (`--parse-check`, the status
  probe and the `deno run` route) and the golden harness run the new
  entrypoint. The launcher now treats the compiled binary as stale when it is
  older than any client source (`src/cli.ts` or a non-test module under
  `src/cli/`), not only `src/cli.ts`, so an edit to a moved module still
  routes through `deno run` until the binary is rebuilt. Commands, flags, exit
  codes, output and the runtime's launch grants are unchanged; the golden
  suite passes with no snapshot diff. The tests for the moved modules run on
  `Deno.test` beside them, the real-socket `stop` and `status` cases in the
  integration lane; the four launcher-grant cases that build symlink fixtures
  stay on Vitest in `src/cli/launcher/grants.platform.test.ts`.

- **Friction and Linear are extensions too; the core no longer imports any
  extension.** `friction/post` now comes from `prototype/src/extensions/friction/`
  and the Linear integration from `extensions/linear/`; `src/friction.ts`,
  `src/linear-tools.ts` and `src/server/rpc/legacy-extensions.ts` are gone.
  The linear extension resolves the Linear MCP commands friction calls once,
  when the engine starts, instead of friction building a registry of them on
  every post. MCP discovery (`buildExternalMcpCommands`) no longer builds the
  bounded Linear `create_issue` command itself: it takes a
  `buildIssueCreationCommand` port, which the engine fills with the linear
  extension's builder. A caller that omits it gets configured `create_issue`
  and `save_issue` tools withheld as unsupported. The `arch.imports` lane now
  fails when anything other than `src/server/` or `src/cli/` imports
  `extensions/`. `friction/post`'s payloads, numbering, approvals, receipts and
  error messages, and the REPL's `/friction` command, are unchanged.

- **Ideas and packets are an extension behind the new Extension interface.**
  `ideas/*` and `packets/*` now come from `prototype/src/extensions/ideas/`,
  which the engine's composition root builds and plugs in through
  `src/server/extensions.ts`. The idea/packet registry is owned by that
  extension instance, one per engine, instead of a process-wide singleton:
  two engines in one process (as some tests build) no longer share ideas and
  packets. It is still in memory only, so ideas and packets are still lost
  when the engine restarts. The REPL's in-process path (`unix: false`, used
  only by tests) keeps its own registry per REPL session. Method names,
  payloads, error messages and the REPL's `/idea` and `/packet` commands are
  unchanged. The shared RPC parameter sanitizers moved from
  `src/server/rpc/params.ts` to `src/transport/rpc-params.ts`.

- **The engine server's entrypoint is `prototype/src/server/main.ts`.** It
  replaces `src/uds-serve.ts` and `src/uds-server.ts`, which are gone. It is the
  composition root: it builds the store, the session owners, the turn runtime
  and the ACP session map, and it binds the socket. The RPC methods live in one
  module per namespace under `src/server/rpc/`. `deno task serve-unix` and
  `dyfj start` launch the new file with the same permission grants. Anything
  that ran `src/uds-serve.ts` directly must use the new path. The method set,
  payloads, stream frames and error messages are unchanged.

- **A new session's id is allocated when its turn is admitted.** A turn that
  names no session now gets its session id from the engine's session owners
  (`SessionOwners.runTurn`) at admission, and its session owner is registered
  under that id before the runtime starts, so a later turn naming that id is
  serialized behind it. The runtime (native and ACP) uses the allocated id,
  passed as the new `newSessionId` runtime input, instead of generating one.
  The id format, the events, their order and the `sessionStart` frame are
  unchanged.

- **The engine calls back to its caller only through declared ports.** On the
  runtime input (`WorkbenchRuntimeInput`), the five approval handlers
  (`confirmPaidEscalation`, `confirmBudgetCeiling`, `confirmRunawayAnomaly`,
  `confirmToolApproval`, `confirmExternalAgentPermission`) move under one
  `approver` port, and the three output sinks (`onRuntimeEvent`,
  `onTextDelta`, `log`) move under one `frames` port (`FrameSink`).
  `onCancellationClosed` is replaced by `cancellationWindow`, the turn's
  ticket, which the runtime closes by message. `fetchSpendBaselines` and
  `recoverContextOverflow` move from the input to the runtime services
  (`WorkbenchRuntimeServices`). `executeTurn`'s dependencies and the ACP
  runner's input take the same `approver` and `frames` shapes. This changes
  in-process call sites only: the wire protocol, event rows, receipts and the
  golden suite are unchanged.
- **`finalize` is the native turn's last named pipeline stage**
  (`engine/finalize.ts`), and `runNativeWorkbenchRuntime` is now only the
  composition of the six stages. `completeTurn` records a finished or
  cancelled turn, `failTurn` classifies a failure by its real class, and
  `finalize` writes `session_end`, the budget summary, the receipt and the
  session record before returning the result or rethrowing the turn's error.
  Event rows, receipts and the golden suite are unchanged. The engine's last
  Vitest file (`src/workbench.test.ts`, which mocked ten internal modules) is
  gone; its cases run on `Deno.test` against the engine fakes, including a
  new proof that a turn requested from inside a tool approval waits for the
  approving turn to finish.
- **`agentLoop` is the native turn's fifth named pipeline stage**
  (`engine/agent-loop.ts`): it drives model and tool steps until the model
  stops requesting tools, the model repeats prior tool calls, or the
  tool-step limit forces a no-tools conclusion. Each step runs its requested
  tools in order, stops starting new ones once the turn is cancelled, and
  replays the assistant's tool-call turn with its linked results into the
  next call. Event rows, receipts and the golden suite are unchanged.
- **The agent loop's provider calls are engine modules**: `observedTurn`
  (`engine/observed-turn.ts`) is one budget-gated, recorded loop call — the
  daily-spend refresh, the runaway-anomaly stop and the ceiling before the
  call; the turn aggregates, frames and the fail-closed unparsed-markup
  disclosure after it. `recoveredTurn` (`engine/recovered-turn.ts`) wraps it
  with length-stop recovery: one continuation retry when the output budget
  ran out, or one overflow-recovery retry, announced as a superseding retry,
  when the context window overflowed. Event rows, receipts and the golden
  suite are unchanged.
- **`loadTranscript` is the native turn's fourth named pipeline stage**
  (`engine/load-transcript.ts`): it seeds the first call's conversation
  (prior turns for companion turns only, then the current prompt) and
  compresses elder turns first when the transcript would cross half the
  model's context window. Transcript compression is its own module
  (`engine/compression.ts`), shared by that proactive trigger and the agent
  loop's overflow recovery: on-machine model choice, the gated and recorded
  compression call, and the durable `context_compressed` write with its
  by-id durability probe. Event rows, receipts and the golden suite are
  unchanged.
- **`budgetGate` is the native turn's third named pipeline stage**
  (`engine/budget-gate.ts`): it selects the turn's model, runs the entry
  checks in their existing order (runaway-anomaly hard stop, budget ceiling,
  paid consent), and records `model_selected`. The ceiling and anomaly gates
  it builds serve every later provider call of the turn. `SessionOwners` now
  also holds the budget-ceiling confirmation store: a turn reaches its
  session's scope only through `budgetScope`, and the runtime services take
  `budgetScopes` (the owners) in place of `ceilingConfirmations`. The UDS
  server builds one `SessionOwners` and shares it between the turn handlers
  and the runtime. Event rows, receipts and the golden suite are unchanged.
- **`buildContext` is the native turn's second named pipeline stage**
  (`engine/build-context.ts`): it resolves the transport-gated workspace root,
  then assembles repo context for ask and next-work turns, or memory, tools,
  elevated AGENTS.md instructions and the summary trust policy for companion
  turns, and composes the persisted-history omission notice. It writes into
  an engine-owned `TurnState` (`engine/turn-state.ts`), which the rest of the
  turn and its receipt read whatever the stages reached. Event rows, receipts
  and the golden suite are unchanged.
- **`openSession` is the native turn's first named pipeline stage**
  (`engine/open-session.ts`): it fixes the turn's identity, principal, auth,
  budget posture and tool-step limit as a `TurnSession`, announces the turn,
  and writes `session_start`. Failed event writes are counted and kept by a
  per-turn `TurnAudit` (`engine/turn-state.ts`). Event rows, receipts and the
  golden suite are unchanged.
- **The native runtime's helpers and types are separate engine modules**:
  receipt and tally formatting (`engine/receipt.ts`), the next-work worklet
  (`engine/next-work.ts`), runtime-event delivery (`engine/runtime-events.ts`)
  and the runtime's input, services and result types
  (`engine/runtime-types.ts`) moved out of `engine/native-runner.ts`. The
  runtime services accept an optional clock, environment and provider
  transport, and `loadAskRepoContext` an optional `env`; the defaults are the
  system clock, the process environment and the platform `fetch`, as before.
  Event rows, receipts and the golden suite are unchanged.
- **The turn entry and session ownership live in `prototype/src/engine/`**: the
  shared turn core (`turn-runner.ts`) is now `engine/turn.ts`, with request
  validation split into `engine/turn-request.ts`, and the native runtime
  (`workbench.ts`) is now `engine/native-runner.ts`. A new `SessionOwners`
  (`engine/session-owner.ts`), built once per set of turn handlers (the server
  builds one), is the single writer for each session's turn lock (previously
  module-level state in `turn-runner.ts`) and for each admitted turn's cancel
  signal (previously an `AbortController` and flag in the server's handler); the
  server routes `turn/cancel` to the turn's ticket. The external-agent
  permission prompt and selection types moved to `contract/`. Same-session
  serialization, the one-turn-per-connection rule, and cancel semantics are
  unchanged, and the golden suite passes with no snapshot change.
- **`web_fetch` refuses a target it cannot verify as public**: a hostname
  passes the address check only when its A and AAAA lookups both answer
  (either may have no records), together they return at least one address,
  and none is private, loopback or internal. A
  lookup that fails or cannot be made, a name with no addresses, or a lookup
  that outlives the fetch deadline refuses the target before the upstream
  fetch tool is called. A public IP literal is accepted without a lookup, and
  private-literal and localhost rejection is unchanged. For these lookups,
  both `dyfj start` and `deno task serve-unix` grant the engine `<ip>:53` for
  each `nameserver` in `/etc/resolv.conf` on its `--allow-net`
  (`prototype/src/config/nameservers.ts`); the task gets its flag from
  `prototype/scripts/serve-unix-net-flag.ts`, which repeats the profile's net
  list, and falls back to the profile's own list when that cannot be read.
- **The web tools look up hostnames through a `DnsResolver` port**
  (`prototype/src/tools/web/dns.ts`): the web tools' address check resolves a
  target's A and AAAA records through an injected resolver whose lookups never
  throw and report either an answer or why none was obtained. The real adapter wraps `Deno.resolveDns`; tests use the
  `ScriptedDnsResolver` fake (`prototype/testing/fakes/`) instead of replacing
  the `Deno.resolveDns` global, and the address check gains direct tests. Both
  pass the port's conformance suite
  (`prototype/testing/conformance/dns-resolver.ts`): the fake in the unit
  lane, the real adapter in the integration lane in whichever mode that lane's
  net grant allows. The Deno integration lane now runs with `--no-prompt`, so
  ungranted access fails locally as it does in CI instead of prompting.
- **Anthropic and Gemini requests follow the same host and redirect rules as
  the hosted OpenAI-compatible providers**: each key is pinned to its
  provider's canonical https endpoint, the same one `getModelAccessModality`
  classifies as frontier-hosted. `ANTHROPIC_API_KEY` goes only to
  `https://api.anthropic.com` and `GEMINI_API_KEY` only to
  `https://generativelanguage.googleapis.com`, on the default port with an
  empty base path. A catalog row for `anthropic` or `google` that names any
  other base URL fails with `WorkbenchHostedProviderBaseUrlError` before any
  request is sent. Both adapters now refuse redirects (`redirect: "error"`),
  as the OpenAI-compatible adapter already did, and the Gemini adapter encodes
  the model slug as a single path segment of the request URL. The provider
  conformance kit gains two required fixtures, an off-host https base URL
  (rejected before any request) and a redirect response (the turn fails), and
  checks that every request an adapter sends refuses redirects. Requests for
  the canonical endpoints are unchanged.
- **Route resolution and the observed provider call live in
  `prototype/src/engine/`**: `resolveRoute` (`engine/route.ts`) is the one
  step that chooses the runner for a turn. It serves both the native engine
  and the external-agent (ACP) runner, and replaces the two copies of the ACP
  paid-escalation preflight in `workbench.ts`. The native turn selects its
  model through `selectModelRoute`, and all three preflights now go through
  one `confirmPaidRoute`. `observedProviderCall` (`engine/observed-call.ts`)
  is the one implementation of "call the provider, write the `provider_call`
  event, record the usage with the budget tracker"; the agent loop and
  transcript compression both call it instead of each carrying a copy. The
  engine's error classes and `classifyErrorKind` moved to `engine/errors.ts`.
  Event rows, their order, receipts and cost accounting are unchanged, and the
  golden suite passes with no snapshot change.
- **Tools live in `prototype/src/tools/`, with one tool shape and one catalog
  builder**: `commands.ts` is split into the tool shape (`definition.ts`), the
  registry, argument validation, the call-shape policy, a shared redactor
  (`redaction.ts`) and invoke-with-event. The redactor is now the one place a
  tool call is reduced to its durable `tool_call` event: it applies each
  definition's declared argument redaction (`redact` on a schema property,
  `redactArguments`) and result redaction (`redactResult`), exactly as before.
  The builtin tools moved beside their executors as `define<Name>` builders:
  `tools/builtin/memory.ts` (`memory.read`, `memory.search`; `executeReadMemory`
  moved from `memory.ts`), `tools/builtin/file.ts` (was `file-tools.ts`),
  `tools/builtin/exec.ts` (was `exec-tools.ts`), `tools/builtin/git.ts` (was
  `git-tools.ts`); the web tools moved to `tools/web/web.ts` (was
  `web-tools.ts`). `buildToolCatalog` (`tools/catalog.ts`) replaces the three
  registry assemblies (the runtime's per-turn toolset, the `tools/list` and
  `tools/inspect` listing, and the friction command set), and `BUILTIN_TOOLS`
  lists the builtins in their existing order. The legacy `ToolDefinition` and
  `ToolResultMessage` types in `memory.ts` are gone. Tool names, schemas,
  policy verdicts, events, the tool definitions sent to providers and the
  `tools/list`/`tools/inspect` output are unchanged, and the golden suite
  passes with no snapshot change; the engine now imports the tool and memory
  modules statically. A tool conformance kit
  (`prototype/testing/conformance/tool.ts`) runs over a catalog and checks every
  command it holds: a valid schema that rejects invalid arguments before the
  executor or any approver, a declared and coherent effect envelope, the
  policy verdict under `strict` and `operator`, redaction reaching the event
  payload, and exactly one `tool_call` event per invocation. It covers the
  builtins and the MCP-derived commands (`src/tools/conformance.test.ts`), and
  its own self-test covers every effect class. The tests of the moved modules
  are `Deno.test` files in the unit lane beside the modules they cover;
  `buildSafeBashEnv` takes the `Env` port so its test uses `MapEnv`.
  `specs/recipes/add-tool.md` describes adding a tool, and a test-only
  `text.stats` tool under `prototype/testing/tools/text-stats/`, written from
  it, passes the kit.

- **Model providers live in `prototype/src/providers/`, one adapter per API
  family behind a `ProviderAdapter` interface**: the 3,797-line
  `provider.ts` is split into `registry/` (catalog parsing from the store's
  model reader, routing, the built-in local defaults, and dispatch),
  `http.ts` (the `HttpTransport` port and the header deadline), `shared/`
  (SSE line reading, text tool-call extraction, token estimates, wire-safe
  tool names, base-URL rules) and the `openai-compatible/`, `anthropic/` and
  `gemini/` adapters, each with its request, stream, usage and stop-reason
  code. `runWorkbenchTurn` selects the model and dispatches to the adapter
  serving its provider; a provider no adapter serves still fails closed
  before any request. Text tool-call extraction moved verbatim. Request
  bodies, headers, streams, results, errors and receipts are unchanged, and
  the golden suite passes with no snapshot change. The engine now imports the
  provider API statically. A provider conformance kit
  (`prototype/testing/conformance/provider-adapter.ts`) runs every adapter
  through recorded request/response fixtures (plain text, native and
  text-markup tool calls, usage and cost, a length stop, a mid-stream error,
  an abort, a base-URL rejection, plus the header deadline in both request
  modes and an abort before dispatch), replayed by a scripted `HttpTransport`
  fake. That fake passes the port's conformance suite
  (`prototype/testing/conformance/http-transport.ts`) in the unit lane, and
  real `fetch` passes the same suite against a loopback server in the
  isolated-Dolt integration lane. `provider.test.ts` (Vitest) is gone: its
  cases are kit fixtures or `Deno.test` unit tests beside the modules they
  cover, using the scripted transport and the `MapEnv` and `ManualClock`
  fakes. `specs/recipes/add-provider.md` describes adding a provider, and a
  test-only synthetic adapter under `prototype/testing/providers/synthetic/`,
  written from it, passes the kit.

- **Budget and context code live in `prototype/src/budget/` and
  `prototype/src/context/`**, with no change in behavior. `budget.ts` is split
  into the tracker (`tracker.ts`), spend baselines and the local-day boundary
  (`spend.ts`), the envelope gates (`envelope-gate.ts`), the ceiling
  confirmation store (`confirmations.ts`) and the runaway anomaly gate
  (`anomaly-gate.ts`). The confirmation store is no longer a pair of
  module-level maps: the composition root builds one `CeilingConfirmationStore`
  per engine and passes it to the runtime with its services, so confirmations
  still last for their scope periods across the engine's turns. `context/`
  gathers repo-context packing, companion prompt loading, transcript
  compression (`context-compression.ts` is now `compression.ts`), length
  recovery, and the conversation projection that
  rebuilds prior turns from session events (`conversation.ts`). `sessions.ts`
  is gone: its session-record helpers moved to `store/sessions.ts`, and the
  `WorkbenchSessionEvent` read shape moved to `contract/`, so the CLI and the
  ideas extension take it from the contract. Reading wall-clock time for the
  budget's local day now goes through a `Clock` port (`kernel/clock.ts`),
  which the system clock and the `ManualClock` fake both pass a shared
  conformance suite against; the budget's session-envelope warn-then-confirm
  and anomaly hard stop gain component tests over `ManualClock` and
  `MemoryStore`. The moved tests run under `Deno.test`, except two
  repo-context cases that need a subprocess and the process environment,
  which the `Deno.test` unit lane does not grant; they stay on the Vitest
  lane in `repo-context.platform.test.ts`. The engine now imports
  these modules statically rather than through `await import()`, and the
  `arch.imports` baseline shrinks from 23 entries to 13.

- **The engine refuses to start against an un-migrated database**: at boot,
  `serve-unix` compares the Dolt database's columns for the canonical tables
  (`events`, `memories`, `models`, `prompts`, `sessions`) with the generated
  column tuples. When the database is reachable and any are missing, the boot
  fails with a message naming the missing columns and pointing at
  `schema/migrations/`. Before, the event and model readers fell back to older
  column sets instead. A database that cannot be reached or used at boot
  (connection refused or lost, access denied, unknown database, or no answer
  within 5 seconds) is left to fail on first use, as before; any other failure
  of the check fails the boot. Extra columns are not reported.
- **One schema apply-order rule in the docs**: a fresh install applies
  `schema/current/` then `schema/catalog/`; an existing database replays
  forward through `schema/migrations/` on top of the structure `schema/history/`
  ends with. `schema/README.md`, `schema/migrations/README.md` and the README's
  "Initialize Dolt" section now all state it.

- **Every database read and write goes through one store port
  (`prototype/src/store/`), and every write through `journal.commit`**: the
  store is the only code that issues SQL. `Store` exposes `journal` (the one
  mutation path) and read-only readers for events, sessions, memories, the
  model catalog, prompts and spend baselines; each reader is one of the
  queries the runtime and the memory MCP server issued before, with the same
  SQL. `DoltStore` runs over one `mysql2` pool that the composition root
  builds and passes in: the engine server, the memory MCP server and the
  `verify-workbench-events` diagnostic each build theirs from the `DOLT_*`
  settings (`config/dolt.ts`; names and defaults unchanged). The module-level
  pool in `utils.ts`, the MCP server's private pool, `mcp/dolt-config.ts`, and
  the second raw connection that cancellable event writes opened are gone; a
  cancellable write now runs in a transaction on a pooled connection.
  `journal.commit` applies a batch's events, their projections and its
  declared mutations in one transaction. The writes that have no event type
  yet (session inserts and updates, from the runtime and from the MCP
  server's `start_session`/`update_session`, and the MCP `write_memory`
  upsert) pass through it as the three `UnjournaledMutation` kinds listed,
  each with its reason, in `store/unjournaled.ts`; `commit` rejects any other
  kind. The projector mechanism is in place with no phase-1 projectors,
  because no event written today reproduces a session or memory row. Memory
  clearance for loopback, non-loopback and standalone MCP stdio consumers is
  computed in one place, `store/memories.ts`. Rows, receipts, event sequences
  and MCP tool output are unchanged, and the golden suite passes with no
  snapshot change. `MemoryStore` holds the same port in memory for tests. A
  store conformance suite (`prototype/testing/conformance/store.ts`) runs
  against it in the unit lane and against `DoltStore` in the isolated Dolt
  integration lane, each case in its own database. It covers every reader,
  memory clearance for the three consumers, and the journal cases: atomicity
  (including a failing projector), no update or delete path for events,
  rejection of an undeclared mutation kind, and projector determinism. The
  `arch.imports` lane gains two rules, both starting with no baselined
  violations: `mysql2` may be imported only from `store/` (and the
  isolated-Dolt test fixture), and a string literal that begins with an SQL
  write statement may appear only in the store's journal (and that fixture).
  The second rule sees SQL written as literals. The `mysql2` confinement keeps
  any other SQL inside `store/`, and inside it the readers get only a handle
  that runs a single `SELECT` (checked on every call), so only the journal
  holds a write-capable connection.

- **The JSON-RPC/UDS transport lives in `prototype/src/transport/`**: the
  codec, request dispatch and duplex peer (`jsonrpc.ts`, `jsonrpc-peer.ts`),
  socket-path resolution (`uds-path.ts`), the client connect (`uds-client.ts`)
  and the server's socket bind/accept/close loop, split out of
  `uds-server.ts` into `uds-listener.ts`, sit behind `transport/mod.ts`. The
  CLI reaches the engine only through it, and `uds-server.ts` keeps the method
  handlers and calls the listener. The peer now builds its request frames with
  the codec's new `request()` envelope builder instead of an object literal;
  the bytes on the wire are unchanged (framing, method names, error codes and
  socket-path resolution included), which the Rust REPL client relies on, and
  unit tests pin the request, notification and response frames byte for byte.
  The transport tests moved to `Deno.test` beside their modules: protocol
  cases run in the unit lane over in-memory connections, and `uds-client`,
  which had no tests, gains unit and real-socket cases. The real-socket cases,
  including the stale-socket and bind-refusal checks that were in
  `uds-server.test.ts`, run in the isolated-Dolt integration lane, which now
  grants `unix:` access to the exact socket paths listed in
  `prototype/testing/servers/uds-sockets.ts` inside a lane-created directory
  passed as `DYFJ_UDS_TEST_SOCKET_DIR` (declared in `CONFIG_SCHEMA`'s `test`
  domain; no runtime permission profile grants it).

- **Configuration lives in `prototype/src/config/`, and runtime code reads the
  environment only through an `Env` port**: `config.ts` is split into the env-key
  schema (`schema.ts`), TOML loading (`toml.ts`), the engine config
  (`workbench.ts`), the `[secrets]` and `[mcp]` parsers, and the
  budget/agent/anomaly resolvers (`defaults.ts`), behind `config/mod.ts`. The
  port (`config/env.ts`) is the only runtime module that touches `Deno.env` or
  `process.env`; every other module, including the CLI, engine and memory MCP
  entrypoints, takes an `Env` or uses its process adapter. Its semantics are
  `Deno.env`'s exactly, so env var names, defaults, precedence and error
  messages are unchanged. The launcher's `.env` parser moved out of `cli.ts`
  into `config/env-file.ts`, together with the ambient-before-`.env` rule the
  launcher shares with the spawned runtime. `CONFIG_SCHEMA` now also declares
  `DYFJ_NODE_PATH`, `DYFJ_CODEX_TOOLCHAIN_PATH`, `DYFJ_CODEX_RUSTUP_HOME` (engine
  and client), `DYFJ_PROTOTYPE_ROOT` (client), `DYFJ_TEST_RUN_DIR` and
  `DYFJ_MCP_TEST_TEMP_DIR` (a new `test` domain) and the test harness's `DYFJ_TEST_BOUND_SEC`, `DYFJ_LOCK_TMP`,
  `DYFJ_LOCK_FILE` and `DYFJ_LOCK_RESULT` (a new `tooling` domain); no runtime
  permission profile grants a `test` or `tooling` key, and none changed. The `arch.imports` lane gains two rules: direct
  environment access outside `config/` and the entrypoints named in
  `scripts/arch-layers.json` (today only the `prototype/scripts` tooling), and
  a `DYFJ_*` key (a string literal, object key or member name) anywhere
  under the lane's `prototype/` roots (runtime, `mcp/` and `scripts/`) that
  the schema does not declare. Only modules that physically live in
  `config/` are exempt from the first rule; a legacy module mapped into the
  config unit by name is not. The root
  gate's own `DYFJ_GATE_*` keys are outside `prototype/` and out of scope.
  Both start with no baselined violations. The config tests moved to
  `Deno.test` next to the modules they cover, and an `Env` conformance suite
  (`prototype/testing/conformance/env.ts`) runs against the `MapEnv` fake in
  the unit lane and against the process adapter in the integration lane.

- **Typecheck file lists are derived, not hand-maintained**: the prototype
  `check` task and the aggregate gate's source typecheck each carried their own
  hand-written list of entry files, and the two had drifted apart. Both now run
  `deno task check:sources`, which typechecks every non-test module under
  `src/`, `mcp/`, `scripts/` and `testing/`, found by walking the tree; the
  test-file typecheck (`check:tests`) uses the same discovery module
  (`prototype/scripts/test-files.ts`, replacing `check-test-files.ts`). A new
  module is covered on arrival, and modules that were outside both lists are now
  typechecked too.

- **Local imports carry explicit extensions; `--sloppy-imports` is gone**: every
  local import under `prototype/` now names its file (`./utils.ts`), and the
  inline `npm:` specifiers for the MCP SDK, `zod`, `ulid` and `mysql2` moved into
  the `prototype/deno.json` import map. `--sloppy-imports` is no longer passed by
  any task (`compile-cli` included), by the CLI when it autostarts the server,
  by the launcher's `deno run` fallback, or by the typecheck, integration and golden
  lanes. Runtime behavior is unchanged. An extensionless local import now fails
  the typecheck instead of being guessed, which keeps file moves grep-safe.
  `prototype/scripts/add-import-extensions.ts` rewrites extensionless imports in
  bulk.
- **Vitest test and hook timeouts are sized to the suite**: the suite ran on
  Vitest's defaults of 5 seconds per test and 10 seconds per hook. Neither was
  chosen for a suite whose workers spawn and reap real processes. Measured on an
  idle machine with every test passing, the slowest single test takes 3.65
  seconds and the five next-slowest all exceed 2.3 seconds, leaving the 5-second
  default about 1.4x headroom. Separately, four files were seen failing under the full
  parallel run in one afternoon — one on the hook timeout, one on the test
  timeout, two on late timers during initialize — every one a timeout rather
  than a failed assertion, and every one green when the file ran on its own.
  Those failing files are not the same set as the slow tests measured above.
  The timeouts are now 30 seconds per test and 45 seconds per hook. The
  durations, the failures and the full-run results are recorded with their
  method in `prototype/VERIFICATION-2026-09-22.md`.

  What this does not establish is the cause. Three consecutive full runs pass at
  2192/2192 with these values, which is a correlation with parallel execution
  rather than an explanation of it. If these files start failing again, the
  cause is still open and that is where to look.

  The cost is that a test or hook which stays pending is reported later: it can
  run to 30 seconds, or 45 for a hook, before the suite says so. These are
  thresholds rather than cancellation or a required duration — work that
  finishes sooner still finishes sooner, and a timed-out teardown that left a
  child holding a resource still leaves it. The supervised Vitest phase keeps
  its own deadline, defaulting to 600 seconds for a full run and 180 for a
  recognised focused one.

- **A buffered provider request gets a larger header deadline**: every provider
  request was bounded by a 30-second wait for response headers, written to
  detect an unreachable provider. The endpoints reached by the buffered path
  defer headers until the response body exists, and the Anthropic and Google
  readers cannot stream tool-offering calls, so in practice that budget capped
  generation: an agent-loop turn could not emit an edit that took more than 30
  seconds to write, and died reporting a connection-shaped error. Buffered
  requests now wait up to 300 seconds for headers; streaming requests keep the
  30-second budget.

  What this does not do: the timer is cleared once headers arrive, in both
  modes, so body consumption afterwards remains unbounded exactly as before.
  The larger budget covers generation only because those endpoints withhold
  headers until they have a body — an observed property of the endpoints, not
  a guarantee this code enforces.

  The cost of the split is stated rather than hidden: before the first byte, a
  buffered request that is silent because the route is dead and one that is
  silent because it is generating look the same, so a buffered call left
  pending without headers can now wait up to 300 seconds before failing. A
  connection error the runtime reports promptly, such as a refused connection,
  still fails promptly. Streaming calls keep the tight budget. Both timeout
  messages now name the mode and the budget that elapsed, which the timer can
  observe, and offer a cause as a possibility rather than a finding.

- **Friction capture follows the Linear MCP tool set it actually finds**:
  `friction/post` posts through either `linear.create_comment` or
  `linear.save_comment`, and reads existing comments through
  `linear.list_comments` rather than expecting them inside the `get_issue`
  response. Both were upstream shapes that had moved, and the command failed
  before it could post.

  The comment read is paged and fail-closed. It follows the continuation shapes
  it recognises — a top-level `hasNextPage` and cursor, or a `pageInfo` object
  beside a `nodes`/`items` container — to the end, or it fails. The next number
  is the highest one on the issue plus one, so numbering from a partial list
  could reuse a number that already exists; a page promised without a cursor, a
  tool declaring no cursor argument, continuation still pending after forty
  pages, and a page clipped by the external-result ceiling each fail the read
  instead. A server signalling continuation some other way reads as finished,
  which the source states rather than hides.

### Removed

- **The `erasable.syntax` lane.** `erasableSyntaxOnly` in the `typecheck.tsc`
  lane now rejects constructor parameter properties, and every other construct
  Node's type stripping cannot erase, so the `deno lint` plugin lane
  (`scripts/erasable-syntax.ts`, its plugin, configuration and tests) is
  deleted. `scripts/typecheck-tsc.test.ts` pins the rejection with a
  parameter-property fixture.

- **The compiled CLI and its `compile-cli` task.** The launcher no longer has
  a compiled route (`dist/dyfj-bin`) or a Deno route; it runs the client on
  Node. Link `prototype/scripts/dyfj-launcher.sh` onto your `PATH` as `dyfj`
  in place of `prototype/dist/`.

- **Vitest is removed; `Deno.test` is the only test framework.** Gone:
  `npm:vitest` and its locked packages, `vitest.config.ts`, the Vitest runner and
  its process supervisor (`scripts/run-vitest.ts`,
  `scripts/test-process-harness.ts`, `scripts/test-process-reaper.ts` and their
  tests), the esbuild binary resolution, the `.vitest-tmp` directory, and the
  gate's two Vitest lanes. The hand-maintained
  `scripts/integration-test-assignment.ts` is deleted: the integration lane
  runs every `*.integration.test.ts` it finds by name, and test files are no
  longer classified by their imports. The ACP signal probe no longer appends a
  `DYFJ_TEST_RUN_DIR` value to its arguments, and the config schema drops that
  test key and the supervisor's tooling keys (`DYFJ_TEST_BOUND_SEC`,
  `DYFJ_LOCK_TMP`, `DYFJ_LOCK_FILE`, `DYFJ_LOCK_RESULT`).
  `scripts/add-import-extensions.ts` no longer rewrites Vitest module-helper
  paths. The launcher tests' process-scan cleanup moves to
  `testing/processes.ts`. The gate has no per-lane wall-clock bound until the
  supervision that replaces the Vitest supervisor lands.

- **Schema-drift fallbacks removed**: `events.bySession` (behind
  `events/query` and session history) no longer retries with NULL placeholders
  when a column from migrations 003-007 is missing, and the model catalog
  reader no longer falls back to the query without the hardware-profile
  columns. A live database is covered by the boot-time column check; an
  `events/query` read `AS OF` a snapshot that predates one of those migrations
  now fails with the driver's unknown-column error instead of returning NULLs
  for the missing columns.

- **Standalone in-process workbench CLI removed**: `deno task workbench` (root
  and `prototype/`), `deno task start` (`prototype/`), the `workbench`
  permission profile they ran under, and the argv CLI in `src/workbench.ts`
  (its entrypoint, `runWorkbench`, `resolveWorkbenchInvocation`,
  `buildWorkbenchRuntimeInput`, and the TTY consent prompt
  `promptPaidEscalationTty`) are gone. Run turns through the `dyfj` launcher
  over the UDS JSON-RPC seam (`dyfj exec`, or `deno task serve-unix` for the
  engine alone). `deno task verify-workbench-events` now calls the runtime
  directly with its routing read from `DYFJ_WORKBENCH_MODEL`, `_HINT` and
  `_TIER` as before; it no longer prompts for paid-inference consent, so a
  turn routed to a paid model is declined rather than asked about.
- **Unused helpers removed**: the CSV parsers (`parseCSVRows`, `parseCsvRow`),
  `extractText`, `extractThinking` and their `MessageContent` type, and
  `normaliseStopReason` (`utils.ts`); the `read_memory` definition and result
  builders (`buildReadMemoryTool`, `buildToolResult`) and the type-keyed memory
  loaders (`loadMemoriesByType`, `loadMemoryIndex`) (`memory.ts`); and
  `createProjectWorkbenchSession` (`sessions.ts`). None had a production caller.
  `buildModelSelectedEventPayload` and `getMemoryBySlug` are still used inside
  their modules and are no longer exported. The turn runtime type loses its
  HTTP-era name: `WorkbenchHttpRuntime` is now `TurnRuntime`.

### Fixed

- **The `bash` and `git` tool timeouts now bound the call and stop the whole
  command tree.** On timeout the tools killed only the direct child (the
  `bash -c` shell, or `git`) and then waited for the output pipes to close.
  Descendants inherited those pipes and kept running, so a pipeline such as
  `deno task test | tail` ran past the 120 s cap until it finished on its own,
  a command tree that never exits (a backgrounded `sleep`, a hung server, a
  watch-mode test) could hang the turn indefinitely, and the result reported
  both "killed" and the command's complete output. Both tools now start the
  command in its own process group outside Windows; at the deadline they stop
  the group the way the aggregate gate stops a test lane (SIGTERM, a grace of
  about a second that ends once the group is empty, then SIGKILL), stop
  collecting output at the deadline, and return after a bounded drain of the
  pipes. The status line reads `timed out after <ms>ms (killed; output shown up
  to the deadline)`, and says so when a group member outlived SIGKILL, when the
  group could not be signalled (Windows, or no signaller), when the command
  itself was still present after SIGKILL (its exit status is then unavailable),
  or when a process that left the group kept the output open and may still be
  running (or, when the group was emptied, that a process outside it did).
  Every wait after the deadline is bounded, the signaller's and the command's
  own exit included, so a process stuck in uninterruptible I/O cannot hold the
  call open: a timed-out call returns about 2.5 s after its deadline when the
  stop goes as designed, and within about 8 s if the signalling child itself
  hangs. `git`'s old `(git killed; descendants may survive)` wording is gone. A
  command that exits normally is not signalled, so a background process whose
  output is redirected elsewhere still keeps running. Output is still collected
  in full before it is clipped.
- **Friction's write-stage error no longer names a tool it may not have
  called.** `FrictionStageError`'s stage was `"create_comment"`, but the
  `save_comment` alias means the runtime may call either tool for the write;
  the stage is now `"comment write"`.
- A `/friction` that the Rust REPL rejects (no severity, or an unknown option)
  is no longer recorded as the last command, so its text no longer appears in
  the next friction's context line.
- **Deactivating a built-in local model row now sticks.** Workbench overlays
  its built-in local rows (the Ollama defaults) on the catalog when the catalog
  lacks them, but it treated a row the operator had set inactive as missing and
  added the built-in copy back, so ask and next-work routing, the ACP route
  check and the model picker could still select a deactivated model. The
  overlay now skips any slug the catalog lists as inactive; the store's model
  reader gains `listInactiveSlugs()` for this.

- **The missing-credential error points at the real recovery.** A hosted turn
  whose provider key is absent used to say to project the key with `op run` at
  process start. It now says that secrets resolve only at runtime start: fix
  the failure `dyfj status` reports, or set the key or declare it under
  `[secrets]`, then restart the runtime. The message stays inside the wire
  summary's size limit, so the restart advice is never cut off.
- **Hosted OpenAI-compatible turns meter prompt-cache traffic**: on OpenAI,
  OpenRouter and xAI the receipt reported zero cache reads and writes and
  charged every prompt token at the full input rate, because the adapter
  ignored `prompt_tokens_details` and the catalog's `cost_cache_read` /
  `cost_cache_write` columns were never loaded. A turn now splits
  `cached_tokens` (and OpenRouter's `cache_write_tokens`) out of
  `prompt_tokens` into `cacheRead` / `cacheWrite`, so `input` counts uncached
  tokens as it does for Anthropic, and prices each share at the row's cache
  rate. A row without a cache price (the schema default of zero) charges cache
  traffic at the input rate, so cost is never understated. Streaming requests
  to these providers now send `stream_options.include_usage`, which OpenAI
  needs before it reports usage on a stream; local servers are not sent it.
  `models/list` rows carry `costCacheRead` / `costCacheWrite` when the
  catalog prices them. The turn's receipt line now shows the cached share
  beside the token counts (`12→5 tok · cache 9,000 read, 100 write`) whenever
  a provider reported cache traffic, so the smaller uncached `input` figure is
  never the only prompt size on screen.

- **The file tools' workspace-root anchors are owned by the engine, not held
  in a process-global map.** `RootAnchors` (`tools/builtin/root-anchors.ts`)
  holds them; the composition root builds one per engine and hands it to each
  turn, so a root pinned on its first use stays pinned for the engine's
  lifetime, as before. A tool catalog that registers the file tools without
  anchors now fails closed. The regex worker's memoized Blob URL is now a
  constant `data:` URL. No runtime (non-test) module in `prototype/src/` holds
  module-level mutable state.

- **An interrupted ACP test run no longer leaves files in the working tree**:
  the ACP client, session-map and external-agent runtime tests created their
  pid files, method logs and scratch homes in `prototype/`, so a run stopped
  mid-test left them behind, where a broad `git add` could commit them. They
  now come from the system temp directory, which the integration lane points
  at a per-run directory it removes afterwards, so nothing lands in the
  working tree.

- **ACP agent stdout cancellation is handled cleanly**: when the ACP client
  closes its connection after the agent process exits but before the agent's
  stdout has closed (for example, a descendant still holds the pipe), the
  client now cancels its view of stdout by closing the underlying pipe
  directly instead of forwarding the cancel reason into Deno's Node-stream
  adapter. `prototype/src/acp-client.test.ts` covers the case with an agent
  launched behind a backgrounded descendant that keeps stdout open.
- **A prototype unit test no longer changes the process environment under the
  parallel run**: tests in `prototype/src/external-agent-runtime.test.ts` set
  `PATH`, `HOME`, `DENO_DIR`, `DYFJ_*`, and credential-shaped marker variables
  through `Deno.env.set` and restored them after an `await`. Vitest's worker threads share one process
  environment, so tests running at the same time in other files could see the
  temporary values; one intermittently failed to spawn `bash` by name. Those
  tests now overlay the values on the reads of their own worker only, with
  assertions unchanged. Test-only; runtime behavior is unchanged.

### Added

- **Golden characterization suite and its gate lane (`test.golden`)**:
  twelve black-box scenarios now pin the engine's observable behavior before
  the restructuring starts. They cover one-shot and multi-step turns, approval
  under both permission postures, session resume, the budget ceiling and paid
  consent gates, the runaway-anomaly hard stop, an ACP fixture turn,
  mid-stream cancellation, the read and extension RPC methods, and transcript
  compression. Each scenario drives the real engine server and `dyfj` CLI as
  child processes against an isolated Dolt fixture, a loopback
  OpenAI-compatible model server and a loopback Linear MCP server, and compares
  stream frames, RPC responses, rendered CLI output, and every `events` and
  `sessions` row it writes with committed snapshots. Only generated IDs,
  timestamps, durations, temp paths, PIDs and the fixtures' loopback endpoints
  are normalized; timestamps keep their format, so a change of wire format
  still fails the lane. The aggregate gate runs the lane under `test.aggregate`,
  and `deno task test:golden` (in `prototype/`) runs it alone. Three
  pre-existing defects it surfaced are recorded in `specs/bug-log.md` and are
  not fixed here.

- **DeepSeek V4.1 Flash and Gemini 3.8 Flash in the model catalog**: both are
  routable, on the fresh-install path and the upgrade path alike. DeepSeek
  reaches OpenRouter, Gemini reaches Google directly.

  Their prices carry more caveats than a catalog row can hold, so
  `schema/catalog/VERIFICATION-2026-09-19.md` records the source, capture date
  and figure for each field beside the SQL. Two are worth knowing before
  relying on a cost estimate. DeepSeek V4.1 Flash is priced by time of day —
  half rate at most hours and all weekend, double for seven hours of every
  weekday — and the row stores the peak, so off-peak turns cost half what the
  catalog predicts. Gemini's rates are promotional and double on 2027-01-01,
  after which the row understates cost until someone updates it.

  The Gemini row omits the `tools` capability although the model supports
  function calling, because this codebase's Google adapter sends no tool
  declarations and parses no function calls. That is catalog metadata only; no
  routing decision reads the field, so naming the model for tool-using work
  still selects it.

  This migration preserves each existing row's `active` state, so re-running it
  will not re-enable either model if an operator disabled it. That is specific
  to this migration; earlier ones do overwrite `active` on conflict.

- **`deno task test:file <path>`**: Runs a single Vitest file, skipping the
  whole-project typecheck that `deno task test` performs, for iteration while
  editing one file. `deno task test` is unchanged and remains the entry point
  before committing, since it typechecks the project and runs the full suite.
  `prototype/README.md` records which to use when.

- **Bounded `git` agent tool**: The agent loop can now inspect and record
  changes to the workspace through a `git` command with a closed subcommand set
  — `status`, `diff`, `log`, `add`, `commit`. Arguments are typed and the
  process argv is built from them, so no flags or shell syntax pass through;
  `--literal-pathspecs` and a leading-`:` rejection keep a path argument a
  filename rather than a pathspec expression, so magic prefixes such as
  `:(top)` cannot reach outside a nested workspace. The tool exposes only those five
  subcommands, so network ones (`push`, `pull`, `fetch`, `remote`) and
  history-rewriting or working-tree-destroying ones (`reset`, `rebase`,
  `checkout`, `clean`, `stash`) are rejected as invalid arguments before the
  approval prompt rather than costing an operator decision; the reason each is
  absent is recorded in the module for callers that bypass the schema. Like `bash`, it carries an
  exec-class effect and therefore always requires per-call operator approval,
  and its result is kept out of the durable event log; unlike `bash`, the
  approval names the exact operation and paths. The permission envelope
  declares `network: "external"` because git executes repository configuration
  — hooks, credential helpers, textconv — which the tool deliberately leaves
  enabled so an operator's own pre-commit checks still run. A `commit` without
  paths is a repository operation: when the workspace is a subdirectory, a
  best-effort probe says so in the result. Supplying paths to `commit` records
  their working-tree content rather than narrowing the staged snapshot. Output is collected in full and then clipped to a byte cap,
  and the timeout kills git but not descendants it spawned — the same two
  limits `bash` has. The `workbench` and `serve-unix` permission profiles now
  grant `run` access to `git`, which the runtime needs to execute the tool at
  all.

- **Bounded native Linear issue creation**: A configured external MCP
  `save_issue` (or legacy `create_issue`) can now back a create-only local tool
  on native loopback turns with a fixed team,
  an exact project-name-to-ID allowlist, strict local argument limits, and
  per-call operator approval before a connector write. Relation count is checked
  before item validation and approval; duplicate relations are rejected before
  the connector call. Workbench withholds unbound or schema-mismatched
  creation tools across configured servers, excludes update IDs and patch inputs,
  projects supported creation fields, reports fixed withholding reasons
  at boot, withholds creation tools when schema serialization fails,
  never retries ambiguous failures, validates returned
  team/project evidence, and returns and durably records only the validated
  issue identifier while retaining generic MCP argument/result redaction. Receipts
  accept issue-style `id` aliases and distinguish display labels from explicit
  association IDs. Malformed or conflicting values in explicit `teamId`, `team_id`,
  `projectId`, `project_id`, `team.id`, or `project.id` fields produce an
  indeterminate outcome even when another ID matches. In the streaming CLI and
  interactive REPL, failed creation calls
  display reconciliation guidance independently of model prose. Durable trace
  evidence requires the OTel event migration. This
  does not add the capability to bare ACP sessions or add a REPL command.
- <!-- closure-claim: semantic-contract-behavior --> **Workbench first-product
  semantic contract package**: A new versioned package at
  `contracts/workbench/first-product/v1/` states the first-product room,
  participant, membership, thread, agent-specification, task, run, route,
  capability-report, context-packet, grant, lease, artifact, event, projection,
  receipt, route-control, label, claim-source, and authority semantics as JSON
  Schema 2020-12 plus repository-owned TypeScript validators, with a synthetic
  fixture corpus in which every negative fixture names the stable rule id it
  must be rejected for and every one of the package's stable rule ids has a
  named negative fixture. An AgentSpec binds identity, declared behavior,
  posture, tools, and guardrails; a Task carries a complete execution envelope
  (objective, context scope, assigned agent specification, posture, route
  requirements, tools, workspace, budget, and guardrails) alongside its approval
  envelope; and a Run requires and reconciles its Task, agent specification,
  route session, an exclusively owned ContextPacket, and a CapabilityGrant. Task
  and Run lifecycles are separate state types with separate transitions; the
  required progression, Run-to-Task independence (including that a failed,
  interrupted, abandoned, or superseded Run always leaves a recorded causal
  consequence on its Task), per-Task run-attempt uniqueness, state-and-event
  pairing, label and claim-source preservation, route-phase ordering and route
  binding, continuity evidence, durable commit before acknowledgement, receipt
  family requirements and receipt subject reconciliation, and explicit deferrals
  are enforced, while the exceptional-state graph, adapter-specific context
  projection, and detailed process provenance are deliberately left open.
  `running` → `ready` and `completed` → `closed` are conditional edges: the
  first requires a failed or interrupted Run's causal evidence, the second an
  explicit attributable operator decision that never asserts or implies
  acceptance. A RouteSpec requires lane, modality, model, adapter, policy basis,
  and cost basis, plus at least one of runner or provider — lane identifies loop
  ownership and does not forbid either field.
  <!-- closure-claim: effective-event-authority --> Authorization is checked as effective rather than
  declared: a grant-authorized event must name a resolved grant issued to its
  own author, an authority-bearing event cannot rest on a denied policy
  decision, an `allowed-with-approval` basis must resolve to a human-authored
  approval recorded no later than its first reliance, and a machine-authored
  `operator-direct` event must resolve to a preceding human authorizing event
  for the same Task or Room. A false Task-envelope approval flag rejects, but
  the missing attributable approval event is recorded as blocked. A Run grant
  may transitively supersede its envelope grant when it keeps both principals
  and does not broaden authority. Run grants explicitly scope Task, Room, route,
  and any named provider; absent grant scopes and RouteSpec components require
  an explicit `not-applicable` or `opaque` disposition. A deterministic policy
  rejects an egress-capable grant (network reach plus an egress destination
  class) acting on content that is simultaneously private and untrusted, receipt
  evidence may never postdate the receipt's own commit sequence, a turn receipt
  carries lifecycle state only when a Run participates. Within a declared event
  family, the first inline writer establishes the package's cutover convention
  and later omissions or competitors reject; selecting that writer has no
  separate authority record and remains blocked. Structural alternatives —
  payload representations, speak policies, thread classes, internal versus
  external references, version evidence, and participant independence — are
  enforced by schema rather than described in prose, and inline payload bytes
  are forbidden wherever any secrecy tag applies rather than only for a fixed
  list of tag names. The positive acceptance matrix is decided by test-owned
  predicates over the fixture's own witnesses; a fixture's `proves` list is
  display metadata only. The package adds no dependency, implements no
  persistence, routing, or provider integration, grants no runtime authority,
  and does not displace the canonical Dolt DDL. Validating a document proves the
  document and nothing about a running system.
  <!-- closure-claim: closure-report-evidence --> A generated deterministic closure report computes all
  61 invariant results, all 31 preserved probe dispositions, and the 24-target
  rollup from observed validator results; checks every reject branch against an
  explicit expected-rule table and every invariant against explicit required
  mutation classes; maps every stable rule to invariant authority or structural
  safety; records ladder steps it does not execute as `not-evaluated`; and fails
  closed on missing or altered identifiers, witnesses, rules, classes, targets,
  or declared claim markers. Undeclared prose lies outside the trace. The report
  generator, preserved-probe test, report self-check, and focused validator
  tests run in the aggregate gate under the existing `test.aggregate` check, in
  both full and fast modes. The gate fails when the checked-in report differs
  byte-for-byte from a fresh regeneration without rewriting the tracked file.
- **REPL friction capture**: `/friction <sev> [--escaped] <text...>` now posts
  one numbered ritual-format entry through a narrow loopback `friction/post`
  method that reuses configured Linear MCP read/write authorization, prints an
  honest comment receipt, and retains the last successful receipt in the REPL.
  `DYFJ_FRICTION_ISSUE_ID` must identify the operator's friction-checkpoint
  issue.
- **macOS portability gate**: The full deterministic gate now runs in an
  independent macOS 15 arm64 clean checkout with digest-pinned Deno and Dolt
  archives, alongside the stable Linux required check on Ubuntu 24.04.

### Fixed

- **Fail-visible persisted-history continuation**: Malformed persisted tool
  records and fixed ACP history-gap markers are now withheld per record across
  runner kinds instead of invalidating an otherwise usable session. Resume
  preserves valid tool pairs, empty valid results, prompts, prose, and stored
  summaries. At the history-reconstruction boundary it refuses an
  unrepresentable retained pair or a transcript left empty by withholding, and
  it recomputes exact whole-history and selected-window record counts from
  immutable events without deduplication or a false minimum missing-call count.
  Continuing native companion, warm ACP, reconstructed ACP, and direct ACP
  requests carry one value-free Workbench-generated notice outside compressible
  history, while receipts report those counts separately from the actual
  history-delivery mode. Receipts label notice composition, not confirmed
  delivery. One-shot native ask and next-work requests remain transcript-free
  and omit the omission notice and receipt. Existing downstream checks and
  prompt bounds still apply to the final decorated ACP request, including the
  existing acquired-handle close behavior on an oversized prompt; persisted
  events are not changed or deleted.
- **Read-only closure comparison**: The deterministic gate compares the generated
  report in memory with the committed bytes, with writes denied. It no longer
  writes through a predictable temporary filename. Comparison rejects an output
  path; explicit report generation remains a separate write operation.
- **Event-family omission evidence**: The closure report removes each required
  family from a copy of the schema inventory and checks that the same inventory
  predicate rejects it before reporting the omission witness as passing.
- <!-- closure-claim: contract-evidence-closure --> **Workbench contract
  evidence closure**: Task-ending operator decisions now bind to the same Task
  and follow the causing Run, Run-to-RouteSession binding is bidirectional, Run
  receipts reconcile Route, ContextPacket, and capability posture, and
  independently verified material requires evidence from a distinct verifier.
  Event grant scopes, summons grantees, receipt Room and participation, spend
  reliance, receipt budget/tools/effects, receipt provenance and attribution,
  and durable commit ordering are reconciled. Abandoned and superseded Runs now
  require the same recorded Task consequence as failed and interrupted Runs. The
  closure generator uses explicit allowed-branch witnesses, requires every
  declared mutation class, runs internal report mutations, supports
  residual-bearing `blocked` and `not-applicable` results, and maps public
  claims to their supporting invariant results.
- **Bounded-field byte sizing fails closed on a short encoder read**: The
  UTF-8 byte-limit helper that bounds ACP continuity history and tool fields
  now documents the invariant it relies on (a 4,096-code-unit chunk fits a
  12,288-byte buffer because UTF-8 needs at most three bytes per UTF-16 code
  unit), advances by the encoder's reported read count, and treats a short
  read as an overflow so the caller refuses the field instead of undercounting.
  Non-ASCII bound tests cover three-byte characters, four-byte emoji, lone
  surrogates, a surrogate pair straddling the chunk boundary, exact-limit and
  one-byte-over inputs, and a forced short read.
- **ACP continuity after an expired handle**: A follow-up turn whose keyed ACP
  handle has been retired no longer starts an empty native session while the
  Workbench session is presented as continuous. Workbench now decides continuity
  against the handle it actually acquired and, when that handle is a
  replacement, projects a bounded transcript of the session's own prior turns
  into its prompt. Each external-agent turn records one observed state — `new`,
  `warm-reused`, `durably-resumed`, or `reconstructed` — with the durable-resume
  status, the projected message and tool-exchange counts, and the prior and new
  external session identifiers on the runner receipt. A durable native resume is
  claimed only when the runner advertises ACP `session/load` and the resumed
  external session identity is verified. Workbench now merges real ACP tool-call
  updates and persists their terminal raw input/output as a bounded pair only
  when the adapter supplied complete evidence and its values pass the explicit
  credential-shape gate. Incomplete, oversized, or credential-shaped evidence
  leaves only a fixed value-free gap marker; a replacement turn then refuses
  before model work instead of silently losing the exchange. Prior tool work
  travels as bounded, quoted historical evidence that preserves request/result
  pairing, ordering, and outcome status — labelled as Workbench's record of an
  expired session rather than as something the receiving agent did or may
  repeat — and no recorded call is re-executed. The `dyfj` footer exposes the
  continuity state, native-session disposition, and tool-evidence counts. Tool
  metadata uses an inert ASCII grammar;
  quotation protects the transcript structure but is not claimed as a semantic
  prompt-injection boundary. A reconstruction is refused before any prompt
  reaches the agent when it would exceed the prompt, 32-message, per-message,
  per-field, or tool-argument complexity bounds, or when persisted tool history
  is unpaired, malformed, or matches an explicitly checked credential shape.
  At the Dolt read boundary, persisted JSON tool arguments are projected as
  text and then validated by the session decoder. Malformed persisted tool
  history from any runner kind is rejected before reconstruction.
- **Portable process-group signaling**: Test-process cleanup now separates
  `/bin/kill` options from process targets explicitly. GNU/Linux therefore
  treats a negative process-group ID as the intended target instead of parsing
  it as another signal option and signaling the test gate itself. A new checkout
  can also reclaim a stale operator test lock without receiving write authority
  over the prior checkout's test artifacts, and lock-contender failures now
  report their bounded diagnostic instead of degrading into a generic timeout.
- **Test-process cleanup isolation**: The supervised test harness no longer
  sends a process-group signal when a matched child shares the current test
  runner's or supervisor's process group. Those children are reaped by PID, so
  platform differences in detached-process behavior cannot interrupt the gate.
  Process-supervision tests now run in a separate supervised Vitest invocation
  instead of concurrently with other process-spawning suites.
- **Release-range secret coverage**: `secret.diff` now scans the added lines of
  every commit made newly reachable by the bound range, including merge-only
  additions, so a secret introduced and removed before the range endpoint still
  fails the gate. Added source lines whose content begins with `++` are no
  longer mistaken for diff file headers and skipped.
- **Dependency command policy**: Network-to-shell detection now evaluates
  bounded logical workflow commands across YAML block, folded, quoted, and
  continued-line forms instead of scanning each physical line independently.
  Workflow shell structures the scanner cannot resolve fail closed, and Rust
  toolchain evidence is described as an exact pin plus a reported-version check
  rather than an archive-digest verification.
- **Assurance receipt semantics**: A required check that returns `warn` can no
  longer support a passing decision, and placeholder fixture family names no
  longer satisfy production different-family review claims.
- **Noninteractive Vitest gate**: The production Vitest launcher now disables
  runtime permission prompts and declares the previously implicit hostname and
  home-directory queries in its named test profile. Missing permissions fail
  immediately instead of hanging an unattended full gate.

### Added

- **Clean-checkout CI gate**: A GitHub Actions workflow
  (`.github/workflows/gate.yml`, stable required-check name `full-gate`) runs
  the repository-owned `deno task test` from a clean checkout on pull requests
  and pushes to `main`, with a read-only token, no secrets, no persisted
  checkout credential, a digest-pinned checkout action watched by Dependabot, a
  bounded runtime, and superseded-run cancellation kept distinct from failure.
  The workflow binds the exact checked-out commit and release-range base into
  the gate, installs Deno 2.9.6 and Dolt 2.3.1 from exact-version release URLs
  (no `latest` URLs, no scripts piped into a shell), checks each downloaded
  archive against a SHA-256 digest committed in the workflow before unpacking or
  executing it, and verifies each reported tool version as secondary evidence.
  The digests are repository-owned and never fetched at run time, so a checksum
  file or trust root served by the archive's own origin cannot launder a swapped
  archive; release signatures remain unverified and are declared as a known gap
  in the dependency manifest. Workflow-hygiene tests in the aggregate gate
  assert those properties — including that every downloaded archive has a
  committed-digest check between its download and its unpack — that the workflow
  never restates lane definitions in YAML, and that it never hands untrusted
  pull-request code an elevated context.
- **Deterministic policy checks with stable ids**: The aggregate gate now runs,
  ahead of the test suites: `subject.resolve`/`subject.digest` (bind the run to
  one immutable commit, recompute its digest from object bytes, and fail closed
  on a missing binding, mismatch, or dirty subject tree in CI; local runs are
  labeled non-authoritative), `secret.tree` (secret-shaped values in tracked
  files), `public.boundary` (operator-identifying material: non-example email
  addresses, absolute home-directory paths), `secret.diff` (secret shapes in
  what the release range adds), `diff.whitespace` (`git diff --check` equivalent
  for the range), `markdown.links` (changed-Markdown structure and
  repository-relative link validation), `shell.parse` (`bash -n` on changed
  shell files, failing closed when the parser is unavailable), and
  `dependency.policy` (rejects unpinned workflow actions, mutable installer
  URLs, network-to-shell piping, and a floating Rust toolchain, surfaces
  dependency-surface mutations in the range, and validates the committed
  dependency manifest — every source class must require
  `operator-inspect-before-apply`, and an inspect class declared as integrity or
  provenance evidence is rejected, since inspection records that a human looked
  and never grants apply authority on its own). The tree scans cover every
  tracked file with no allowlist and no path exemption — tests, binary-looking
  payloads, and the scanner's own source included — and scan a tracked symlink
  as its link-target text rather than following it. Diagnostics are value-free —
  rule id, path, and line only — and the gate emits one bounded machine-readable
  `gate-status` JSON line in which a failed, unavailable, or skipped required
  check can never compose into a pass and interruption stays distinct from
  failure. The `gate-status` line is a bounded diagnostic, not an assurance
  receipt. These are pipeline assurance checks; a green gate grants no runtime
  capability.
- **Assurance receipt schema validator**: `scripts/assurance-receipt.ts`
  validates the `dyfj.assurance.receipt/v1` evidence envelope fail-closed —
  unknown decisions or fields, missing required fields, unknown policy ids or
  policy versions other than 1, subject references not bound to the supplied
  immutable digest (for every subject kind, not only git), subject/digest
  mismatches, stale or future timestamps, negative finding counts, passing
  decisions carrying failed or missing required checks, unconfirmed redaction,
  unbounded reference lists, runner identity without a revision, independence
  objects missing their explicit fields (bounded sentinels such as `none` are
  required instead of omission), known-unknown entries without
  `evidence_needed`, degraded-condition entries without `scope`, mutable
  `approval_ref`/`bypass_ref` labels, unsupported independence evidence, and
  tampered payloads (recomputed canonical evidence digest) are all rejected,
  with value-free violation ids. The gate runs its focused positive/negative
  tests under the `receipt.schema` check id; validating the schema generates no
  receipt and claims no remote review, acceptance testing, publication, or
  runtime authority.
- **Fast gate subset**: `deno task test:fast` runs every deterministic policy
  check plus the prototype source typecheck for quick local feedback, reusing
  the production lane definitions verbatim; unknown gate arguments fail closed,
  and `deno task test` remains the single full green bar.
- **Retired-surface scan**: The aggregate test gate fails when demolished
  Workbench surface names reappear outside dated history, the superseded veneers
  note, or the scanner's own definition.
- **Warm ACP Session Reuse**: Sequential ACP turns in the same Workbench
  session, workspace, and execution profile reuse one live worker and ACP
  session. Concurrent same-session work fails as busy instead of queueing. Turn
  cancellation keeps a healthy handle; protocol or process failure replaces it.
  Idle sessions retire on a TTL and capacity fails closed without eviction. UDS
  close, SIGINT, and `dyfj stop` wait for in-flight creation and for every
  started close to settle, then surface a retained close failure instead of
  reporting success. A shutdown failure exits with status 1. A timed-out reused
  route-evidence replay aborts its callback signal so a late durable selection
  event does not land.
- **Bounded Test Runtime Supervision**: Prototype Vitest runs through
  `run-vitest.ts` now take an exclusive operator-scoped run lock
  (`$HOME/.dyfj/run/dyfj-vitest-run.lock`), a wall-clock bound
  (`DYFJ_TEST_BOUND_SEC`, default 10 minutes or 3 minutes for a focused
  file/name), and a detached sibling reaper. Force-killing the runner reaps
  launcher/runtime leftovers, test sockets, and run-scoped
  `start-test-runtime-*.lock` files. A second run refuses to start while a prior
  run is still alive, including across checkouts. A hung suite fails the bound
  instead of occupying a worker indefinitely. Stale-lock recovery
  TERM-then-KILLs the saved Vitest process group only when identity and the
  recovering run generation match. Survivor discovery is scoped to the run tmp
  dir, spawn manifest, and explicit command needles.
- **Live ACP Progress Indication**: Interactive TTY turns now show an ephemeral
  spinner status for the full in-flight turn (`thinking…`, a bounded tool title,
  or the truthful generic `working…`) with one live elapsed timer. The indicator
  yields while response text, status, or an approval prompt owns the terminal,
  then resumes until completion. Raw thought text is not rendered, persisted, or
  replayed, and progress events do not enter durable session history.
- **ACP Usage Receipts**: External-agent receipts now carry ACP-reported
  optional unstable prompt-response usage and the latest context-window snapshot
  with explicit ACP provenance. The terminal receipt renders those fields when
  reported. Optional ACP cost remains labeled as cumulative session cost;
  subscription-backed Codex turns state that USD cost was not reported instead
  of inventing a dollar figure.
- **Codex ACP GPT-5.6 Terra Model & Fast Speed Tier**: Added
  `codex-chatgpt/gpt-5.6-terra` model and `fast-speed` capability to GPT-5.6 Sol
  and Terra in the model catalog and Dolt migration `011`. Exposed `--fast` /
  `--no-fast` CLI flags, `/fast [on|off]` REPL command, and
  `/model <slug> [--fast|--no-fast]` options with posture indicators,
  propagating `service_tier = "fast"` into `CODEX_CONFIG` for supported Codex
  ACP runners.
- **Automatic ACP Model Dispatch**: Selecting an ACP-backed model (such as
  `codex-chatgpt/gpt-5.6-sol` or `fixture`) via `--model`, `/model`, or
  `default_model` in `config.toml` automatically dispatches turns to the ACP
  runner without requiring explicit `--runner` flags.
- **ACP REPL & Multi-Turn Session Resume**: Allowed `codex-chatgpt` in
  interactive REPL turns and multi-turn session resume, forwarding session
  identifiers without one-shot rejection.
- **Direct xAI (Grok) Provider**: Added native provider support for
  `https://api.x.ai/v1` (configured xAI API key) under `frontier-hosted`
  modality with session-affinity header forwarding (`x-grok-conv-id`).
- **OpenRouter Aggregator & Hosted Frontier Model Lineups**: Refreshed catalog
  seed entries in `schema/catalog/001_models.sql` and added migrations `009` and
  `010` for current Anthropic, OpenAI, Google Gemini, and xAI models, plus
  verified OpenRouter aggregator endpoints.
- **Access Modality Classification**: Annotated models with access categories
  (`local`, `frontier-hosted`, `aggregator-hosted`, `subscription-oauth`,
  `custom-hosted`) across CLI listings and JSON-RPC methods.
- **Session Ideas & Work Packets**: Added REPL commands (`/session`, `/idea`,
  `/packet`) and UDS JSON-RPC endpoints to inspect session metadata, mark
  candidate ideas, and draft structured work packets.
- **Launcher Lifecycle & Stop Command**: Added `dyfj stop` subcommand,
  `runtime/stop` RPC method, and socket-keyed autostart lock files under
  `~/.dyfj/run/` to cleanly manage background runtime lifecycles.
- **Streamable HTTP MCP Client**: Added support for strict MCP `2026-07-28`
  Streamable HTTP servers with configurable tool allowlists, approval policies,
  and bearer auth.
- **W3C Trace Context Conformance**: Added W3C trace context extraction and
  propagation support across memory recall spans.
- **Local Context Compression**: Added transcript compression generated only on
  local models before prompt dispatch; summaries travel with the session
  transcript to the active session model, including hosted providers.
- **Declared Secrets & Vault Resolution**: Added declarative secret pointers in
  `config.toml` resolved at startup into the runtime process only, with
  presence-only logging and an isolated resolver environment.
- **Budget Envelopes & Anomaly Gates**: Added session, daily, and per-call
  spending envelopes with warn-then-confirm prompts and runaway-anomaly hard
  stops.
- **Single-Command Launch**: Running `dyfj` automatically boots the background
  runtime over UDS when unreachable before opening the REPL or executing
  one-shot turns.
- **Read-Only Workspace File Tools**: Added `grep_files` (regex content search)
  and `glob_files` (pattern name search) alongside line-ranged `read_file` with
  automatic allow-listing under command policy.
- **Ambient Workspace Instructions**: Added optional `AGENTS.md` instruction
  loading in agent mode when `[workspace] trust_instructions = true` is
  configured.
- **Interactive Mutating Tool Approvals**: Added interactive `y/N` approval
  prompts over the UDS seam for mutating tools (such as `write_file`).
- **Google Generative AI (Gemini) Provider**: Native `generateContent` /
  `streamGenerateContent` adapter behind the paid-escalation gate.
- **Hosted OpenAI Inference**: Added hosted API route for OpenAI-compatible
  completions alongside local routes.

### Changed

- **Dependency updates**: Bumped `@david/dax` 0.42.0 → 0.50.0, `@std/toml`
  1.0.8 → 1.0.11, `mysql2` 3.22.3 → 3.24.4, and `ulid` 2.4.0 → 3.0.2 in the
  prototype, and `anyhow` 1.0.102 → 1.0.104, `rand` 0.10.1 → 0.10.2, and
  `thiserror` 2.0.18 → 2.0.20 in `core`.
- **Current Codex ACP adapter**: Upgraded the pinned `codex-chatgpt` adapter to
  `@agentclientprotocol/codex-acp` 1.11.0 and refreshed its locked compatible
  Codex CLI dependency.
- **Dependency refresh configuration**: Dependabot now targets the Deno
  workspace at `prototype/` (its dependency manifest and lockfile) and the
  Rust crate set at `core/`, instead of the repo-root `deno.json` (which
  declares only deno tasks). The weekly GitHub Actions digest lane is
  unchanged. The Rust toolchain pin and the Deno/Dolt archive pins in
  `.github/workflows/gate.yml` are not Dependabot-covered; applying a change
  to them is intended to be a manual, operator-inspected step.
- **Exact Rust toolchain pin**: `core/rust-toolchain.toml` now pins `1.98.0`
  instead of the floating `stable` channel, so local builds and clean-checkout
  CI compile with the same verified toolchain; the new `dependency.policy` check
  rejects a floating channel.
- **Configurable Companion Default Model**: Configured default models in
  `config.toml` (`[companion] default_model = "<slug>"`) are now honored on bare
  turns across local, subscription-oauth, and hosted routes when priced.
  Unconfigured turns continue to default safely to local tier 0
  (`qwen3.6:35b-a3b`).
- **Default Local Companion Promotion**: Promoted `qwen3.6:35b-a3b` (Ollama 35B
  MoE) as the primary default local companion, replacing
  `mlx-community/Qwen3-Coder-30B-A3B-Instruct-8bit`.
- **Preserved ACP Permission Options**: Interactive ACP permission requests now
  render the agent's full option list and return exact selected identifiers
  instead of collapsing to binary allow/deny.
- **Multi-Step Agent Tool Loop**: Extended the agent loop to iterate model tool
  calls sequentially up to a configurable step limit (`max_tool_steps`,
  default 32) before concluding.
- **Privacy-Class Memory Scoping**: Memory rows now enforce visibility
  clearances (`private`, `shareable`, `client_safe`, `public`), restricting
  non-loopback transports to client-safe and public projections.
- **Transport Seam Unification**: Lifted session execution, resume, budget
  tracking, and escalation gating into a transport-neutral `turn-runner.ts`
  shared across UDS and HTTP.
- **Prompt Storage in Dolt**: Companion system prompts now load from the
  versioned `prompts` table in Dolt rather than static strings.
- **Operator Permission Profile**: Added an `operator` permission profile that
  auto-approves contained mutating tools on loopback sessions instead of
  prompting per call.
- **Line-Buffered Streaming Markdown**: The CLI output path now wraps prose
  toward a 100-column maximum without splitting words, uses hanging indents for
  wrapped lists and quotes, renders horizontal rules, and turns safe web, mail,
  and absolute-local Markdown links into labeled OSC 8 terminal hyperlinks while
  preserving destinations in plain `NO_COLOR` output.
- **Semantic Memory Search**: Added `search_memory` tool for querying external
  vector/MCP memories on demand.

### Removed

- **Stale transport wording retired**: doc comments claiming an SSE frame
  transport and an operator-configurable serverUrl are gone from the turn seam;
  the retired-surface scan now denies that wording in tracked text files outside
  its documented allow rules.
- **HTTP peer server and CLI HTTP client retired**: `http.ts` is gone, and the
  `dyfj` CLI no longer reaches a remote HTTP runtime (`--server`, `--unix`,
  `--key`). UDS JSON-RPC is the only seam; `events/query` already carries
  `asOf`. A remote or browser surface returns later as a thin gateway client of
  that seam.
- **Workbench shell retired**: `runWorkbenchShell` is gone. The `dyfj` CLI REPL
  (`runRepl`) over UDS is the interactive surface.
- **Session coordination retired**: `session-coordination.ts` is gone. It had no
  remaining production importers.
- **Legacy stdio MCP client retired**: `mcp-client.ts` (stdio client to the
  in-repo memory server) is gone. Streamable HTTP `mcp-tools` and the memory
  server remain.
- Dropped vestigial `reflections`, `skills`, and capability scaffolding tables
  from Dolt schema (`schema/018_drop_vestigial.sql`).
- Removed `settings.example.json` in favor of `config.toml` and `.env`.

### Fixed

- **Vitest launcher from a fresh checkout**: `run-vitest.ts` no longer fails at
  module load when prototype npm packages are not yet materialized. esbuild
  resolution is deferred past load: an absent install drops the esbuild run
  grant and `ESBUILD_BINARY_PATH` from unsupervised passthrough invocations — so
  `--version` launcher probes, including the aggregate gate's focused
  selected-Deno tests, work from a clean checkout — while a supervised `run`
  still refuses to start without the installed binary and an ambiguous install
  keeps failing closed. The full `deno task test` gate is now deterministic from
  a fresh clone.
- **ACP warm-session ingress caps**: Protocol-input, session-update, and
  60,000-byte agent-response caps now reset at each prompt on a reused ACP
  session, so sequential turns do not inherit the previous exchange's budget. A
  single oversized exchange still fails closed.
- **ACP route evidence after dead-session replacement**: Replacing a dead idle
  ACP session no longer replays route evidence a second time, so a replacement
  turn records one `runner_selected` event.
- **ACP spawn under the Unix runtime**: The process-group signaler probe treats
  an ungranted `DYFJ_TEST_RUN_DIR` read as unset, so `dyfj start` can launch
  fixture and Codex ACP children. The serve-unix env allowlist does not include
  that test-only name, and Deno throws on an ungranted read even when the
  variable is absent.
- **Test-runtime sweep verification and ACP probe argv**: The post-sweep
  survivor report is taken before the spawn manifest is cleared, so a
  manifest-only leftover cannot vanish from verification. Normal supervised
  cleanup passes the run generation so manifest identity can authorize a kill.
  The ACP process-group probe receives the run directory as a `deno eval`
  argument rather than interpolated source.
- **Test-runtime spawn-manifest and generation authority**: A stale spawn
  manifest authorizes process signaling only when the record's PID still matches
  a live process whose start time, command, recovery directory, and run
  generation all match. Bare PID or PGID matches are not kill authority. Saved
  Vitest groups are signaled only when a recovering run generation is supplied
  and matches; malformed-lock recovery therefore leaves the numeric group alive.
  The sibling reaper CLI requires `--generation`.
- **Test-runtime lock and process-group identity**: Acquire/reclaim/release
  serialize on an exclusive claim directory; release removes a lock only when
  the generation matches. Saved Vitest groups are signaled only when a
  recovering run generation is supplied and the recovery directory, run
  generation, leader start time, and command still match. If the saved leader is
  gone, the numeric group is left alive. Supervised runs fail closed without an
  absolute `HOME`. Stale `*.writing` lock staging files are swept.
- Made ACP progress delivery best-effort so a hanging or rejecting observer
  cannot stall or fail the turn. Progress fields and spinner labels now consume
  at most 256 code points.
- Bounded client-side UDS status and liveness probing with a 5-second
  `AbortSignal` deadline to prevent indefinite hangs on stalled sockets.
- Capped and bounded tool results to prevent large `read_file` outputs from
  overflowing the Dolt events table column or terminating turns.
- Corrected temporal `TIMESTAMP(6)` decoding in Rust event writes for
  leading-zero fractional seconds.
- Handled mid-turn Ctrl-C cancellation cleanly in REPL and one-shot turns
  without crashing the background daemon.
- Fixed OpenAI-compatible tool call streaming and recovery for fragmented
  `<tool_call>` chunks.
- Fixed JSON-RPC error envelope parsing to reject malformed error payloads
  without orphaning pending client requests.
- Validated `DOLT_PORT` as an integer before spawning Deno child network grants.
- Fixed multibyte UTF-8 decoding across socket chunk read boundaries on the
  UDS/JSON-RPC transport.
- Bound provider HTTP response header timeouts to 30 seconds to prevent
  blackholed connections from hanging turns.
- Fixed REPL clean exit on Ctrl-D (EOF).

### Security

- **The Rust REPL scopes a spending approval to the options it was offered.**
  A budget-ceiling or runaway-spend approval that carries a set of scoped
  `options` is now answered by choosing one of them, through the same consent
  path as every other approval, instead of a bare yes/no. A `y` to such a
  request previously sent an unrestricted `approve` — broader consent than any
  option the request presented and than the operator was shown. An options set
  that cannot be read in full is refused rather than falling back to yes/no.
- **The runtime's Unix-socket server no longer keeps a connection open after
  its client disconnects.** Before this fix, `serve-unix` left its side of
  every client connection open until the runtime stopped, so each `dyfj`
  command that connected to the runtime held one file descriptor for the life
  of the runtime. A long-running
  runtime, or any local process able to connect to its socket, could exhaust
  the process's descriptor limit, after which the runtime could no longer accept
  connections or open files. The server now closes a connection once its client
  disconnects and the requests the client already sent have been answered.
- **A new session's first turn is serialized with later turns that name it**:
  a turn that started a new session previously ran outside that session's turn
  lock, because its session id was generated only once the turn was running. A
  second turn naming that id, sent from another connection while the first was
  still running, could run alongside it: its resume read could see a partially
  written first turn, and both turns appended to the same session. The id is
  now allocated when the turn is admitted, so later turns naming it wait for
  it.
- **Anthropic and Gemini credentials pinned to their providers' hosts**: the
  Anthropic and Gemini adapters previously accepted any https base URL from the
  model catalog and followed redirects, so a catalog row naming another host, or
  a redirect from the provider, could send `ANTHROPIC_API_KEY` or
  `GEMINI_API_KEY` and the request body to that host. Each key now goes only to
  its provider's canonical endpoint, redirects are refused, and the Gemini model
  slug is encoded as a single URL path segment.
- **The web tools' private-address check fails closed**: the check that keeps
  `web_fetch` away from private, loopback and internal addresses previously
  passed a hostname whenever its DNS lookup failed or could not be made. The
  engine's host-pinned network grant made every such lookup fail, so a hostname
  resolving to a private address was not refused. Targets the check cannot
  verify are now refused, lookups go through a `DnsResolver` port, and the
  engine is granted its system nameservers so lookups can run.
- **Value-free scan diagnostics**: the retired-surface scan reports path, line,
  and needle only — matched line content never reaches terminal or CI output.
  Paths are control-stripped and bounded, hit collection and reporting are
  capped, and a git failure reports its exit code only — stderr is never
  relayed.
- **CLI network authority narrowed**: the `dyfj` CLI's Deno grants (launcher and
  compiled binary) no longer include loopback TCP; the Unix socket is the CLI's
  only network grant, and comma-bearing socket paths are rejected from every
  source before any grant is built, so path syntax cannot smuggle extra entries
  into the comma-delimited grant list. The runtime server keeps its own explicit
  per-host grants.
- Enforced strict loopback-only transport boundaries for mutating tool execution
  and private/shareable memory injection.
- Redacted schema-flagged payload arguments (such as `write_file` content) from
  durable tool-call events and session replays.
- Anchored and re-verified workspace root identity on file-tool operations,
  refused enumerated symlinks and absolute paths, and rejected path traversal.
- Standardized error classification with `DomainError` to prevent internal
  runtime error messages from leaking sensitive paths or credentials across the
  wire.
- Restricted MCP memory tools on standalone stdio connections to `client_safe`
  and `public` data.
- Enforced HTTPS and rejected HTTP redirects for remote memory recall endpoints.

## [2026-06-12]

### Added

- Multi-interface bind for the Workbench HTTP server: `DYFJ_WORKBENCH_HTTP_HOST`
  accepts a comma-separated host list, and a failed bind on one interface no
  longer takes the others down.
- Bearer-key authentication for non-loopback requests via
  `DYFJ_WORKBENCH_API_KEY` and `DYFJ_WORKBENCH_ALLOWED_HOSTS`. Loopback remains
  the keyless local-dev path; a presented bearer is always verified, even on
  loopback.
- Runtime events now populate the authn metadata columns from
  `schema/011_events_authn.sql` (`authn_status`, `authn_mechanism`,
  `authn_issuer_ref`) plus a transport-derived `authz_basis`, threaded through
  the new `WorkbenchAuthContext`.
- API-key entry bar in the minimal HTML surface for remote access; the key
  persists in browser `localStorage` and the bar reappears on a 401.

### Security

- The HTTP server fails closed: non-loopback binds are refused entirely when no
  API key is configured, and unknown hostnames are rejected regardless of
  credentials.

## [2026-06-11]

### Added

- Native Anthropic Messages provider adapter behind the paid-escalation path:
  prompt caching with a stable system-prefix cache block, cache-aware cost
  accounting (reads at 0.1x input, 5-minute-TTL writes at 1.25x), and SSE
  streaming.
- `GET /api/models` registry endpoint serving active registry rows plus the
  local defaults, for model pickers.
- Model registry refresh (`schema/012_models_2026_06_refresh.sql`): MLX Qwen3.5
  4B local default at tier 0; Claude Sonnet 4.6 (tier 1), Claude Opus 4.8 and
  Claude Fable 5 (tier 2) with per-model cache economics. The stale Opus 4.5 row
  is deactivated.
- Session receipts and runtime results now carry prompt-cache token telemetry
  (`cacheRead`/`cacheWrite`).

### Fixed

- DYFJ command ids (for example `memory.read`) are mapped onto the Anthropic
  tool-name wire format and back, instead of failing the request with an
  HTTP 400.
- Explicit tier requests honor the local preference chain (MLX first, then
  Ollama fallbacks) instead of taking the first registry row.

### Changed

- README, prototype README, and `.env.example` brought current with the hosted
  provider path and `op run`-style key projection.

## [2026-06-09]

### Changed

- MLX-LM (Qwen3.5 4B on Apple silicon) became the local provider default; Ollama
  remains the supported fallback.

### Security

- Hardened Workbench local HTTP boundaries: loopback host/origin/content-type
  intent checks on turn and read endpoints.

## [2026-06-08]

### Added

- Expanded Workbench HTTP surface beyond the initial smoke path.

## [2026-06-05]

### Changed

- Defaulted Workbench to Laguna XS.2 (superseded 2026-06-09 by the MLX default).

### Security

- Hardened Workbench memory boundaries.

## [2026-06-04]

### Changed

- Workbench runtime split into a shared single-turn boundary with CLI/shell and
  local HTTP veneers; presentation layers pass inputs and render results while
  the runtime owns routing, execution, persistence, budget, and receipts. C4/D2
  runtime diagrams added.

## [2026-06-01]

### Added

- Barebones Workbench harness shell (`deno task workbench shell`).
- Solo operator context kit example.

## [2026-05-30]

### Added

- Authn metadata columns on the events table (`schema/011_events_authn.sql`).
- Repo-native schema validation: `deno task validate-schema` and
  `deno task test:schema`.

## [2026-05-25] through [2026-05-28]

### Added

- Workbench MVP arc: budget tally and per-call/session limits, paid-escalation
  preflight with interactive consent, session receipts, event-sequence
  verification, model routing MVP, repo-local `ask` command, and a
  model-literacy diagnostics suite (response modes, context-size response,
  structured output, streaming TPOT).
- Deno permission sets for prototype tasks.

## [2026-04-26] through [2026-04-27]

### Added

- Initial operating-context README with Layer 0 stances, repo structure
  (`prototype/` TypeScript on Deno, `core/` Rust substrate, `schema/` canonical
  Dolt DDL), and MIT license.
