# Document Revision History

Full revision history of the root `README.md` operating context. Code and behavior changes are tracked in [CHANGELOG.md](../CHANGELOG.md).

- 2026-04-26 - Draft 1 from initial brain dump.
- 2026-04-27 - Draft 2: Non-goals added; Layer 0 stances stabilized at five;
  "schema in data layer" promoted into Layer 0; cost visibility promoted from
  cross-cutting concern to Layer 0 stance.
- 2026-04-27 - Draft 3: lineage framing stripped; Influences section added.
- 2026-04-27 - Restructured into an operating-context document; Decisions block
  (Section 1) authoritative.
- 2026-04-27 - Repo structured: TypeScript prototype in `prototype/`; Rust
  substrate at `core/`; schema/ at root as canonical, language-agnostic source
  of truth.
- 2026-04-27 - Section 4 Engineering posture added - tests + evals as stated
  practice.
- 2026-05-25 - Runtime clarified as Deno; Workbench tracer bullet owns the Deno
  task entrypoint; legacy router path closed; paid preflight, receipts, and
  event-sequence verification added.
- 2026-05-25 - Rust core tracer bullet shipped:
  `dyfj_core::events::{write, read_by_id}` plus demo and ignored live-Dolt
  integration tests.
- 2026-05-30 - Event authn metadata shipped; repo-native schema validation added
  with `deno task validate-schema` and `deno task test:schema`.
- 2026-06-04 - Workbench runtime split into a shared single-turn boundary with
  CLI/shell and local HTTP veneers; C4/D2 runtime diagrams added.
- 2026-06-12 - Remote-access posture documented (authenticated non-loopback
  interfaces); change tracking split out into CHANGELOG.md, leaving this section
  to document revisions.
- 2026-06-16 - Freshness pass: tagline reframed to optionality; Status updated
  for the `dyfj` CLI client, SSE streaming, the multi-step agent loop with
  read-only file tools, three hosted providers (Anthropic/OpenAI/Gemini), memory
  privacy-class scoping, and the prompts table; local default corrected to
  Qwen3-Coder-30B-A3B; hosted-inference section generalized across providers.
- 2026-06-21 - Transport seam documented: a duplex JSON-RPC 2.0 protocol over a
  Unix domain socket as the canonical loopback transport, the shared
  `turn-runner` core both transports run, and the `serve-unix` launcher +
  engine-free CLI-over-socket; Status, Repo layout, the Layer 1 runtime
  boundary, and Run-it updated to match (per the transport-seam decision,
  2026-06-21).
- 2026-06-30 - Schema refactored into a readable current baseline
  (`schema/current/`), mutable catalog seeds (`schema/catalog/`), forward
  migrations (`schema/migrations/`), and preserved replay history
  (`schema/history/`).
- 2026-07-03 - Cost posture revised: Layer 0 stance #2 rewritten from
  local-first-by-default with per-call paid escalation to operator-routed
  inference inside budget envelopes (per-session and per-day) with a
  runaway-anomaly hard stop; stance #1, Boundaries, the tagline, and the Layer 2
  cost/budget entry aligned. Local inference remains first-class and
  fail-closed; non-loopback transports remain fail-closed; unpriced models are
  not routable. Cost visibility is unchanged as a Layer 0 stance — the consent
  ceremony is demoted, not the accounting. Envelope enforcement is marked as
  in-progress runtime work.
- 2026-08-02 - Run-it configuration now documents the bounded Workbench
  tool-step limit and receipt visibility.
- 2026-08-03 - Validation commands now state that the default check covers both
  production and test import graphs.
- 2026-08-02 - Operator guidance now leads with the autostarting `dyfj`/UDS
  path, retains HTTP as an explicit supported server, and distinguishes
  boot-time secret pointers from standalone-process key projection.
- 2026-08-06 - The external-agent section now documents the bounded Codex ACP
  route requiring adapter-reported ChatGPT authentication, its profile-declared
  subscription classification, dedicated authentication home, fail-closed
  pre-session authentication-type verification, trust requirement, and evidence
  limits.
- 2026-08-08 - The external-agent section now documents profile-aware ACP
  session-update ceilings and the shared ingress/consumer enforcement boundary.
- 2026-08-09 - The external-agent section now documents the optional,
  operator-authorized Codex toolchain-directory projection and its count-only
  evidence.
- 2026-08-10 - The external-agent section now documents profile-aware ACP
  protocol-message ceilings and their independent containment boundaries.
- 2026-08-12 - Validation guidance now documents the aggregate gate's
  selected-Deno executable authority.
- 2026-08-12 - The external-agent section now documents exact operator selection
  from bounded ACP permission options and its fail-closed terminal defaults.
- 2026-08-20 - Sequential ACP turns that share a Workbench session, workspace,
  and execution profile reuse one live worker and ACP session. Concurrent
  same-session work fails as busy. Turn cancellation keeps a healthy handle;
  protocol or process failure replaces it. Idle sessions retire on a TTL and
  capacity fails closed without eviction. UDS close, SIGINT, and `dyfj stop`
  wait for in-flight creation and for every started close to settle, then
  surface a retained close failure. A shutdown failure exits with status 1.
  Standalone HTTP has no close hook; idle TTL and process exit retire those
  handles.
- 2026-08-22 - The terminal client now keeps ACP activity visible through
  completion, renders bounded richer streaming Markdown, and displays optional
  ACP token/context/cumulative-cost evidence without treating it as native
  accounting.
- 2026-08-19 - Validation guidance now says survivor discovery is not matched by
  generic process name.
- 2026-08-19 - Validation guidance now documents required run-generation for
  saved Vitest group signaling, spawn-manifest identity before PID kill
  authority, and malformed-lock recovery that does not signal saved groups.
- 2026-08-19 - Validation guidance now documents fail-closed Vitest group
  recovery when the saved leader is gone or identity metadata does not match the
  recovering run.
- 2026-08-19 - Validation guidance now documents operator-scoped exclusive
  Vitest locking, run-scoped survivor cleanup, and next-run recovery of a saved
  Vitest process group.
- 2026-08-18 - The CLI/UDS turn path now documents ephemeral ACP progress
  indication on an interactive TTY spinner. Raw thought text is not a display or
  history surface.
- 2026-08-18 - Validation guidance now documents exclusive, wall-clock-bounded
  prototype Vitest runs and zero-survivor reaping of test runtimes.
- 2026-08-27 - Dropped remaining current-state HTTP server, Workbench shell, and
  workbench API-key claims from operating docs. MCP
  `minimum_clearance = "remote"` remains a policy value reserved for a future
  gateway client, not a shipped remote transport.
- 2026-08-29 - Validation guidance now documents the stable deterministic policy
  checks (subject binding and digest recomputation, tree/diff secret scans,
  public-boundary scan, whitespace/Markdown/shell range checks, dependency
  policy, receipt-schema validator), the value-free `gate-status` line, the
  `test:fast` local-feedback subset, the pinned-toolchain clean-checkout CI run
  under the stable `full-gate` check name, and the boundary that a green
  pipeline gate grants no runtime capability and claims nothing about private
  gates.
- 2026-08-31 - The external-agent section now documents ACP turn continuity:
  bounded reconstruction of a session's own prior turns into a replacement
  native session, prior tool work carried as labelled non-executable historical
  evidence with its pairing and outcome status, the `new` / `warm-reused` /
  `durably-resumed` / `reconstructed` states recorded on the runner receipt with
  projection counts and prior and new external session identifiers, and the
  fail-closed limits on what a reconstruction may carry.
- 2026-08-29 - Validation guidance now documents that the tree scans carry no
  allowlist and no path exemption (tests, binary-looking payloads, and the
  scanner source included), that tracked symlinks are scanned as link-target
  text rather than followed, and that the `gate-status` line is a bounded
  diagnostic, not an assurance receipt.
- 2026-08-30 - Repo layout and Layer 1 now describe `contracts/`: versioned
  semantic contract packages that state domain and authority semantics and are
  validated by repository-owned code, without displacing the canonical Dolt DDL
  or granting runtime authority. Layer 1 records that authorization in those
  packages is checked as effective rather than declared, and that receipt fields
  are reconciled against the history they describe.
- 2026-08-30 - Layer 1's contract-package entry now names the agent surface
  explicitly and records the corrected boundary: approval ordering before
  reliance, receipt evidence that may never postdate its own commit, the
  deterministic private-and-untrusted-and-egress grant policy, and sole-writer
  authority per event family and cutover.
- 2026-09-03 - The first-product semantic-package boundary, effective event
  authority, and receipt reconciliation claims were brought current with the
  executable closure evidence surface.
- 2026-09-03 - The run-it and transport sections now document the REPL friction
  capture command, its narrow UDS method, configurable checkpoint, and retained
  external-MCP authorization boundary.
- 2026-09-08 - The external-agent continuation section now documents per-record
  persisted tool-evidence withholding, immutable-event omission notices,
  whole-history and selected-window counts, native companion and ACP notice
  scope, the narrowed syntactic refusal conditions, and the unchanged final
  prompt-size and acquired-handle lifecycle.
- 2026-09-08 - The configured external-MCP section now documents native-runner
  bounded Linear issue creation: fixed team/project IDs, local input limits,
  per-call approval, schema/response validation, identifier-only receipts,
  reconciliation-required ambiguity, and the ACP and `/idea` deferrals.
- 2026-09-12 - Clarified approval and relation-validation ordering and rejection
  of malformed association ID evidence for native Linear issue creation.
- 2026-09-15 - Status corrected: the agent loop's workspace file tools are no
  longer read-only, and the loop now carries an approval-gated `bash` escape
  hatch and a bounded `git` tool limited to status, diff, log, add and commit.
- 2026-09-25 - Restructuring specifications added under `specs/`: baseline
  findings, target architecture, data layer, test architecture, phase-1 PRDs,
  and sequenced agent work orders. README §4 testing bullets are superseded by
  `specs/03-testing.md` §1 once its first work order lands.
- 2026-09-25 - AGENTS.md engineering doctrine replaced (module graph acyclic
  with named exceptions, runtime ownership as a tree, single writer per piece of
  state, the event log as the write path); Section 1 now marks the
  log-as-ground-truth decision with its current runtime status; specs updated
  to match, including an event-first data layer and the Rust boundary at the
  JSON-RPC seam.
- 2026-09-26 - `specs/README.md` gains a structure-and-terminology section:
  the authority chain from Section 1 down to work orders, artifact types,
  phases, numbering conventions, and the rule that a work order conflicting
  with a higher document stops for a recorded decision rather than deviating.
- 2026-09-26 - AGENTS.md tracker-ID rule scoped rather than absolute: IDs are
  allowed in branch names, commits, and PRs so the tracker's GitHub integration
  can link work, stay out of code, docs, `CHANGELOG.md`, and `specs/`, and
  never replace a public-safe explanation of the why.
- 2026-09-26 - AGENTS.md adds two safeguards: security-shaped findings stay in
  the private tracker until fixed, and agents take instructions only from
  AGENTS.md, README Section 1, and `specs/` on the default branch, with
  `.github/CODEOWNERS` requiring maintainer review of those files.
- 2026-09-26 - Specs aligned with the privately tracked product roadmap: work
  orders are enablers that state the capability they enable; the ACP lane is
  deferred rather than retired; the log-as-ground-truth PRD and the phase-2
  outline are withdrawn in favor of roadmap work; the contract package is open
  to roadmap contract work; the interactive REPL moves to a separate client.
- 2026-09-26 - Section 4 testing bullets revised to the doctrine in
  `specs/03-testing.md` §1 (fakes at declared ports, conformance-proven fakes,
  loopback fakes for third-party services, golden tests pinning behavior);
  validation guidance documents the golden characterization lane.
- 2026-09-26 - Section 4 notes where shared fakes live and that new tests use
  `Deno.test`; the validation notes describe the glob-derived typecheck lists
  and the `test.unit` lane.
- 2026-09-26 - Test spec freshened: conformance suites land with their ports
  (decision D24), and the sanitizer rule names the explicit flags the pinned
  Deno requires instead of calling them the default.
- 2026-09-26 - Validation guidance now documents the `arch.imports` gate lane:
  the layer mapping, the ratchet baseline that may only shrink, the named-cycle
  allow-list, and the non-failing deep-import and size reports.
- 2026-09-26 - WO-02's acceptance now counts three baseline cycles, matching the
  three listed in `specs/00-baseline-findings.md` and the tree; "four" was a
  miscount introduced when the ACP cycle was reinstated.
- 2026-09-27 - Specs decision D25 replaces D3's "TypeScript only" wording: phase
  1 changes only the TypeScript tier, TypeScript is the temporary tier under
  Layer 0 stance #3, and no enabler may make moving a stabilized component to
  Rust harder.
- 2026-09-27 - `specs/01-architecture.md` §3 names `workspaceRootForTransport`
  in the `contract/` row, where WO-08 placed it as trust-boundary policy.
- 2026-09-27 - Docs drift corrected against the code: Ollama `qwen3.6:35b-a3b`
  is the local default and xAI is listed among hosted providers; the retired
  HTTP engine is gone from the tool-step and config text; a fresh database
  applies the baseline and catalogs only; the UDS method list, `/idea` and
  `/packet`, and `web_search`/`web_fetch` are documented; the macOS gate job is
  named; Section 6 items carry runtime-status notes; the stale D2 flow diagram
  is removed in favor of the C4 workspace.
- 2026-09-27 - Architecture spec §3 moves error summarizing from the `kernel/`
  (L0) row to the `contract/` (L1) row: deciding which error messages cross the
  wire as trusted is trust-boundary policy, not a policy-free helper.
- 2026-09-27 - Repo layout and Build the core describe `core/` as a Cargo
  workspace with the `dyfj-repl` front-end, and how to run it.
- 2026-09-27 - Specs decision D26 records the REPL-client exception to D25:
  the existing `dyfj-core` source stays untouched in phase 1, and the D23 REPL
  client `core/dyfj-repl` is the one phase-1 addition to `core/`. D25 is marked
  superseded in part; architecture §1 cites both.
- 2026-09-27 - Validation guidance now documents the `arch.imports` rules that
  confine `mysql2` to `prototype/src/store/` and SQL write statements to the
  store's journal, and the existing environment rules: direct environment
  access only in `config/` and the tooling, and every `DYFJ_*` key declared.
- 2026-09-27 - Schema apply order stated as one rule in §5 and the schema
  READMEs: a fresh install applies `current/` then `catalog/`; an existing
  database replays forward through `migrations/` on top of `history/`. The
  validation guidance documents the `schema.codegen` and `schema.equivalence`
  gate lanes, and §5 the engine's boot-time column check.
- 2026-09-27 - `specs/recipes/add-provider.md` added: adding a provider on an
  existing API family is a catalog/pricing migration plus, for a hosted one, a
  host pin; a new API family is one adapter directory, one registry line, and
  the provider conformance kit. `specs/03-testing.md` §4 points the loopback
  base-URL rule at its new home in `prototype/src/providers/`.
- 2026-09-27 - Specs decision D27 records the provider-dispatch contract as
  built: the registry looks adapters up by the catalog `provider` column, and
  `ProviderIO` carries `env` and a monotonic clock. Architecture §5.2 and the
  add-provider recipe updated to match.
- 2026-09-28 - `specs/recipes/add-tool.md` added: a tool served by an MCP
  server needs only configuration; a builtin tool is one module exporting its
  `define<Name>` beside its executor, one `BUILTIN_TOOLS` line, and the tool
  conformance kit. `specs/01-architecture.md` §5.4 now names where the tool
  builders and the catalog builder live, and `specs/bug-log.md` records five
  findings from the move and its review.
- 2026-09-28 - `specs/bug-log.md` records two findings from extracting route
  resolution and the observed provider call into `prototype/src/engine/`: the
  swallowed model-registry load failure in route resolution, and the unparsed
  tool-call markup counts missing from compression `provider_call` rows.
- 2026-09-28 - Hosted-provider keys: §5 states that each key is sent only to
  its provider's own https host with redirects refused.
  `specs/recipes/add-provider.md` documents the Anthropic and Gemini host and
  path contracts and the rule to encode catalog values placed in a request
  URL, and it and `specs/03-testing.md` §5 add the off-host base-URL and
  redirect-response cases to the provider conformance kit.
- 2026-09-28 - `specs/01-architecture.md` §5.6 adds the `DnsResolver` port and
  `specs/03-testing.md` §3 its `ScriptedDnsResolver` fake and conformance
  suite. The web tools section now states that `web_fetch` refuses a target
  it cannot verify as public, and that `dyfj start` and `deno task serve-unix`
  grant the engine the system nameservers for the lookups.
- 2026-09-28 - Layer 1 runtime boundary names the engine's turn entry
  (`prototype/src/engine/turn.ts`), which replaces `turn-runner`.
- 2026-09-28 - `specs/bug-log.md` records that `model_selected` names the
  environment's principal rather than the turn's, found extracting the
  `budgetGate` stage.
- 2026-09-29 - Prototype setup enables the repository's git hooks
  (`git config core.hooksPath .githooks`).
- 2026-09-29 - `specs/01-architecture.md` §6 settles the Extension interface's
  `rpc` return type (`RpcHandlers`), that no extension imports another or
  `server/`, and that `ideas` and `packets` share `extensions/ideas/` and one
  factory because they share one registry; §3 places the RPC parameter
  sanitizers in `transport/`. The bug-log entry on ideas and packets being
  lost on restart points at their new location.
- 2026-09-29 - `specs/01-architecture.md` §6 records what `ExtensionDeps`
  carries (the session readers, the Linear commands, the tool approver), that
  Linear issue creation enters through the MCP discovery port rather than
  `commands`, and that the `arch.imports` lane now enforces that only
  `server/` and `cli/` import `extensions/`.
- 2026-09-29 - The remote-gate description covers manual `workflow_dispatch`
  runs and their required `range_base` input.
- 2026-09-30 - `specs/notes/test-supervision-evidence.md` records, per leak
  class, what the `Deno.test` suite catches without the Vitest supervisor, and
  the approved decision: keep the wall-clock bound, as a per-lane deadline in
  the gate with a backstop in each test-lane runner; move the end-of-run
  process-group stop into those runners and saved-group recovery into the gate;
  and remove the lock, the detached reaper and the manifest sweep.
- 2026-09-30 - `specs/notes/test-supervision-evidence.md` corrects its list of
  what integration-lane sanitizers flag: the Unix-connection leaks were a product
  leak, since fixed, and the secrets-resolver timeout case, which leaks by
  design, was missing.
- 2026-09-30 - Engineering posture names `Deno.test` as the only test
  framework, and the gate description drops the retired unit-suite lane and its
  supervisor, finds integration files by name with sanitizers on, and states
  that the lanes have no wall-clock bound yet.
- 2026-09-30 - The gate description covers the test lanes' deadlines, the
  runners' token carrier, own-group stop and backstop, and the gate's recovery of an orphaned
  lane group, replacing the note that the lanes had no bound yet.
- 2026-09-30 - The gate description states that a failing lane no longer stops
  the gate: every lane runs, the failed lanes are listed, and the exit code is
  the first failing lane's; a run interrupted after a failure reads
  `interrupted`.
- 2026-09-30 - `specs/01-architecture.md` §5.7 lists the file tools' root
  anchors and the regex worker's URL among the module-level state moved under
  an owner, and `specs/bug-log.md` records the root-anchor entry as fixed.
- 2026-09-30 - The `arch.imports` description and `specs/01-architecture.md` §4
  state that the PRD-11 R2 size limits now fail the lane, with the committed
  exceptions file and its only-shrink rule; `specs/README.md` records decision
  D28, the phase-1 exit deferrals those exceptions and the exit audit cite.
- 2026-09-30 - Repo layout and §6.2 "Workbench runtime boundary" describe the
  layered `prototype/src/` directory architecture: the layers and what each
  holds, the modules not yet moved, the single composition root, the staged
  turn pipeline, single-writer session ownership, the one store mutation path
  and the Extension boundary. Repo layout adds `specs/` and `scripts/`, and
  Status (with `prototype/README.md`) states that the standalone workbench CLI
  and its `start` / `workbench` tasks are removed.
- 2026-10-01 - `specs/README.md` records the phase-1 exit audit: every PRD-10 to
  PRD-14 requirement and success metric with its measured value and verdict,
  the deferrals under D20, D23 and D28, and the findings at exit.
- 2026-10-01 - AGENTS.md drops its "Restructuring in progress" section: phase 1
  has exited (`specs/README.md`, Phase-1 exit), and `specs/` stays listed under
  Instruction Sources.
- 2026-10-02 - Repo layout lists only the ACP runner and the interactive REPL as
  modules not yet moved, and names `prototype/diagnostics/`; the `arch.imports`
  description no longer says that directory is yet to exist.
- 2026-10-02 - The `[secrets]` section says how a runtime that started with a
  pointer unavailable reports it (`runtime/status`, `dyfj status`, the Rust
  REPL's startup lines) and that recovery is a restart.
- 2026-10-02 - The Rust REPL description lists what it now covers (the per-turn
  receipt line and the `/model`, `/fast`, `/session`, `/friction` and `/idea`
  commands) and no longer says those stay in the TypeScript CLI.
- 2026-10-02 - Section 1's done-line names the one route daily use is measured
  on, hosted inference over an OpenAI-compatible provider with OpenRouter as its
  default provider, selected by configuration rather than as the bare-turn
  default, and `specs/README.md` records decision D29, which defers the
  external-agent (ACP) routes from the route plan and supersedes that part of
  D20.
- 2026-10-02 - The interactive-terminal section says a bare `dyfj` now opens the
  Rust REPL when it can, and how `DYFJ_REPL` and `DYFJ_REPL_BIN` choose or
  require a front end.
- 2026-10-03 - The runtime-boundary section links a headless consumer contract
  that separates existing native-turn ports from proposed host, context and
  deployment decisions; the specs index identifies it as exploratory.
- 2026-10-03 - `specs/README.md` records, beside the phase-1 exit measures,
  that the D28 code splits have landed: no D28 entry remains in
  `scripts/arch-size-exceptions.json`, and PRD-11 R2 and the largest-file
  metric are met outside the D20 and D23 exceptions.
- 2026-10-03 - The local-default section says a catalog row set inactive stays
  out of routing even when Workbench has a built-in row for that model.
- 2026-10-03 - The local default is now DeepSeek-R1 Distill 32B served by
  llama.cpp's `llama-server` on port 8080; the prerequisites, run instructions
  and provider check say how to start it, and that Ollama users select the
  Ollama row explicitly.
- 2026-10-03 - `specs/03-testing.md` and the testing section of
  `prototype/README.md` list only the shared fakes that exist and exempt
  `SequentialIds` from a conformance suite until its port lands; PRD-14 R2
  states the exemption, and `specs/README.md` records R2 as met since exit
  except `fakeIo`, whose suite stays deferred.
- 2026-10-03 - Local llama.cpp instructions now name the Qwen3.6 route, its
  served 32K context and non-thinking flag, and distinguish it from Ollama's
  separate Qwen3.6 row.
- 2026-10-03 - The Qwen3.6 llama.cpp launch command now passes `--jinja`
  explicitly for its documented tool-calling endpoint.
- 2026-10-04 - AGENTS.md gains an "Agent skills" section pointing at a new
  `docs/agents/` directory that configures the engineering skills: the private
  Linear tracker (`BIT-###`) reached through the `linear` skill, the five
  canonical triage labels, and single-context domain docs (`GLOSSARY.md` plus
  `docs/adr/`).
- 2026-10-04 - AGENTS.md tracker-ID rule loosened: a `BIT-###` ID may now appear
  anywhere it helps, code comments and other durable content included, provided
  it accompanies the why rather than replacing it; the one hard limit is that a
  private tracker link (a Linear URL or other deep link a public reader cannot
  open) never reaches a public artifact.
- 2026-10-04 - `specs/README.md` records decision D30, which amends D18 to match
  the loosened tracker-ID rule: a `BIT-###` ID may appear in code, docs and
  `specs/` when it accompanies the why, and the one hard limit is that a private
  tracker link never reaches a public artifact. Standing rule 5 in
  `specs/work-orders.md`, which agents read before every work order, is updated
  to match. The "Agent skills" issue-tracker wording now also distinguishes the
  private Linear roadmap from the public engineering specifications under
  `specs/`.
- 2026-10-04 - Section 1 gains a current milestone beneath the goal done-line:
  close the loop (a real Workbench change made from inside Workbench) through
  2026-12-31, with the inside/outside boundary, the Rust REPL as the surface,
  the items deferred past the milestone, and daily use measured on the
  operator-configured default route rather than one named hosted provider
  (`specs/README.md` decision D31, which supersedes that part of D29 and keeps
  its ACP deferral).
- 2026-10-09 - The dependency-updates section records that Dependabot ignores
  `@agentclientprotocol/codex-acp`, because the `codex-chatgpt` runner pins the
  adapter version in code and bot bumps cannot pass the gate; the adapter is
  upgraded deliberately when external-agent work resumes.
- 2026-10-09 - The UDS-seam section says `sessions/inspect` reports a session's
  recorded model (the model of its latest completed provider call or model
  response) and, when
  its latest turn ran on an external-agent runner, that runner; that a resumed
  turn naming no model runs on the recorded model or refuses; and the
  interactive-terminal and runtime-status passages say `--session` and
  `/session switch` resume a session on the model it last ran on.
- 2026-10-09 - AGENTS.md gains a "Rooms" pointer to `docs/agents/rooms.md`,
  which states the seats (implementer, reviewer, coordinator, maintainer), the
  maintainer's exclusive acts, and the nine rules every agent follows from
  issue to merge.
- 2026-10-10 - `specs/README.md` records decision D32: the TypeScript tier moves
  from Deno to Node.js LTS, written to the `node:` API surface only, delivered
  as a strangler with the golden suite as the witness, with the capability
  posture carried by Node's `--permission` flags and an in-process egress
  grant; D6 is superseded. `docs/adr/0001-node-runtime-for-the-typescript-tier.md`
  records the alternatives considered. The run instructions, repo layout and
  testing spec still describe Deno and are amended by the changes that make
  the move true, not ahead of them.
- 2026-10-10 - Validation guidance documents the `runtime.neutral` gate lane,
  the exact ratchet on whole-word `Deno` references in tracked TypeScript that
  tracks the move to Node.js under decision D32.
- 2026-10-10 - AGENTS.md, `docs/agents/` and `specs/work-orders.md` state, and
  `specs/README.md` records as D33, that a pull request names only
  the ID of the issue it delivers, in its branch name, title and description:
  the tracker's GitHub integration closes any issue whose ID is in a merged
  pull request's branch name or title, or follows a closing word in its
  description. A change whose natural home is a parent issue gets its own
  child issue. This narrows the 2026-10-04 entry's "anywhere it helps" for
  pull requests only.
- 2026-10-11 - Status text describes approval refusal: a tool call that is not
  approved reaches the model as an `approval_denied` refusal and ends tool use
  for that turn (the model's concluding call is final), instead of a bare
  reason the model read as command output.
- 2026-10-11 - D32 and ADR 0001 link Deno's own announcement, and the ADR
  states its grounds for declining Bun as cited facts. The `node:net` importer
  claims now separate today's sole importer from the boundary the import rule
  enforces.
- 2026-10-11 - D32 and ADR 0001 qualify runtime portability: source and tests
  carry over to another Node-compatible runtime without a port, while the
  launcher's capability grants are runtime-specific.
- 2026-10-11 - The web tools section names the `networkInterfaces` system
  grant the `serve-unix` profile gives the engine's DNS lookups, and
  `specs/01-architecture.md` §5.6 names the `node:dns` `Resolver` as the
  `DnsResolver` port's real adapter.
- 2026-10-12 - The `--runner codex-chatgpt` and ACP containment passages name
  `/bin/sleep` as the process-group probe child and its place beside
  `/bin/kill` in the `serve-unix` spawn grant.
- 2026-10-12 - The aggregate gate's description of `test.unit` names its env
  grant: `TMPDIR`, `TMP` and `TEMP`, which `node:os` `tmpdir()` reads.
- 2026-10-14 - Validation guidance documents the `erasable.syntax` gate lane,
  which rejects constructor parameter properties in tracked TypeScript under
  decision D32, and the manual Node load probe for non-test modules under
  `prototype/src` and `contracts/`.
- 2026-10-14 - Setup and validation guidance: npm is the only resolver of npm
  packages. Setup runs `npm ci` in `prototype/` (Node 26 is a prerequisite),
  and every checkout runs it again after a lockfile change. The gate's npm
  install precondition, the npm `dependency.policy` rules, and the CI
  setup-node and `npm ci` steps are documented, and so is the absence of a
  Dependabot lane for npm.
- 2026-10-14 - The dependency-updates section adds the npm Dependabot lane for
  `prototype/`, its 3-day cooldown and `increase` versioning strategy, the
  cooldown on the deno lane, and the move of the `codex-acp` ignore rule to the
  npm lane. The `dependency.policy` description lists the Dependabot checks.
- 2026-10-14 - The manual Node load probe covers `prototype/testing` too, with
  the golden runner as its one expected failure, and the golden lane's
  description names `DENO_BIN` as the executable the harness spawns.
- 2026-10-14 - The aggregate gate's description covers the two-path test
  lanes: files that register with `node:test` run under `node --test` with a
  per-file handle check, the rest under `deno test`, and each lane prints a
  Node count line. It corrects the claim that the sanitizers catch every leaked
  resource: they do not see `node:` resources, and that the unit lane's grants
  bind only its `deno test` subset. The engineering-posture testing bullet
  describes the two test frameworks that coexist during the move to
  `node:test`, in place of `Deno.test` as the only one. Node 26 joins the
  integration lane's requirements.
- 2026-10-15 - The aggregate gate's two-path description adds the routing rule
  for conformance-kit callers: a file that imports a kit from
  `prototype/testing/conformance/` runs under `node --test`, because the kits
  now register with `node:test`.
- 2026-10-15 - The secrets resolver's "fail-closed on timeout" guarantee says
  that the runtime closes its ends of a timed-out resolver's output pipes,
  replacing the claim that the pipe is abandoned.
- 2026-10-15 - The aggregate gate's description of the per-file Node handle
  check says that it waits for the file's own stdout and stderr to flush
  before it compares, so the runner's in-flight output is not reported as a
  leak, and that a failing file exits after a bounded grace period, so the
  runner's report of its tests is not cut off.
- 2026-10-15 - The aggregate gate's description says that the golden suite
  and the schema unit tests run under `node --test`, and that a code guard
  (`prototype/testing/golden/snapshots.ts`, on by `DYFJ_GOLDEN_UPDATE=1`)
  replaces the write grant as what keeps a plain golden run from writing a
  snapshot.
- 2026-10-15 - The aggregate gate's description says that the local model
  catalog check and the contract package tests run under `node --test`
  through the shared Node runner, and that the closure-report comparison
  stays a `deno run` with write denied.
- 2026-10-15 - The list of modules not yet moved into `prototype/src/` unit
  directories adds `acp-fixture-command.ts`, the ACP runner module that
  builds the fixture agent's command for the runtime running the product.
- 2026-10-16 - A new "Egress, spawn and environment limits" section states
  that the runtime's network, process and environment limits are enforced by
  the product at its seams from one policy, documents the explicit runtime
  environment and the CLI's whole-environment read, records the accepted risks
  (a compromised dependency's own connections, the unguarded DNS preflight)
  with the OS-sandbox follow-up, and documents the new `[network] allow` key.
  The module list adds `acp-child-io.ts`.
- 2026-10-16 - The "Egress, spawn and environment limits" section says that
  the configured Dolt endpoint is a network policy entry, and that the
  launcher reads `prototype/.env` itself and starts the runtime without
  `--env-file`, so no `.env` name outside the policy reaches the runtime.
- 2026-10-16 - Section 4 and the gate section say that product tests run on
  `node:test` only, under `node --test` with the per-file handle check, and
  that the gate-tooling tests under `prototype/scripts/` still run on
  `deno test` until their port; a `Deno.test` or bdd registration in any other
  test file fails discovery. The golden lane runs no `deno test`.
- 2026-10-16 - The runtime and the `dyfj` CLI run on Node 26. The
  prerequisites put Node 26 first, with Deno kept for the gate and test
  tooling; "Run Workbench" starts the launcher script after `npm ci`, in place
  of the removed compiled CLI; the "Egress, spawn and environment limits"
  section records that the runtime runs as plain `node`, why Node's
  `--permission` is not used for it (it cannot express the seams' lists, and
  it propagates to every Node process the runtime starts), the client routes'
  `--permission` flags, and the OS-sandbox follow-up that would scope the
  runtime's own process; the golden harness description says it starts the
  engine and CLI on `node`.
- 2026-10-16 - Setup, "Run Workbench", the gate section and "Dependency
  updates" describe the one npm workspace at the repository root: `npm ci` at
  the root, the root `.npmrc`, `package-lock.json` and frozen `deno.lock`, the
  root `npm test` and `npm run test:fast` entries, and the npm install
  precondition's root check. The gate section documents the `typecheck.tsc`
  lane, its tsconfig coverage and exclusion list, and the TypeScript 7.0.2 pin,
  in place of the `erasable.syntax` lane, and says the source typecheck now
  covers `prototype/examples/`.
- 2026-10-16 - The product's Deno launch surface is removed. "Run Workbench"
  and the JSON-RPC seam section start the runtime with `dyfj start` in place
  of `deno task serve-unix`; the web tools paragraph no longer describes the
  `serve-unix` profile; the set-up section says the diagnostics and examples
  are npm scripts and the gate, test and schema entry points stay Deno tasks;
  the validation tasks list the diagnostics as `npm run <name>`, each with
  `--help`; and the Codex login and the eval-status note use
  `npm run codex-chatgpt-login` and `npm run model-response-modes`. The
  set-up section names `prototype/examples/uds-jsonrpc-spike.ts` as a
  standalone historical example with no npm script that does not run under
  Node.
- 2026-10-16 - The gate section says the policy checks, the retired-surface
  scan and the docs-only classification run on Node as
  `node scripts/<check>.ts`, and documents the `ratchet.base` lane: the
  `runtime.neutral` list and the size-exception list may grow only with a
  `growth_reason` added in the same change, the arch-imports baseline may not
  gain an entry, and each is checked against the merge base rather than only
  against the same checkout. The `arch.imports` paragraph and the testing
  doctrine are brought in line with that.
- 2026-10-17 - The gate section says the three test-lane runners and their
  supervision helpers run on Node, and describes the guarantee that lane
  helpers exit when their parent dies: a runner whose gate is gone, or a
  token carrier whose runner is gone, stops the lane's group within a bounded
  time instead of waiting for a later gate run. It names the expected-parent
  value the gate hands each runner, the fail-closed group stop, and the one
  case left uncovered, a carrier killed outright as well. The tsconfig exclusion list
  and the Node load probe paragraphs no longer name the golden lane's runner.
- 2026-10-17 - The gate runs on Node, and `npm test` is its entry. The gate
  section says how the gate starts its lanes with no per-lane permission
  sandbox, which Deno lanes remain and until when, and how it finds the
  selected Deno; "Run it", the repository layout, the engineering posture and
  the CI and fast-subset paragraphs name `npm test` and `npm run test:fast`,
  with `deno task test` a shim until close-out. The contract closure-report
  comparison is described as a `node` run that writes nothing.
- 2026-10-17 - The schema CLIs and the receipt-schema tests run on Node. The
  set-up section and "Run it" name the schema tooling as root npm scripts
  (`npm run validate-schema`, `schema:equivalence`, `schema:codegen` and
  `test:schema`), with a one-line `deno task schema:codegen` shim, and no
  longer name the historical UDS JSON-RPC spike, which is deleted. The gate
  section says the only Deno lanes left are the two `deno check` lanes; the
  testing doctrine counts the receipt-schema tests among the gate's own
  `node:test` tests; the Deno prerequisite drops the schema lanes; and the
  tsconfig exclusion paragraph names only the gate tooling.
- 2026-10-17 - Deno removed; the Node runtime track (decision D32) is complete.
  The prerequisites, set-up, "Run it", the repository layout and the
  engineering posture describe a repository that runs, tests and gates on
  Node alone, with `.node-version` as the single Node pin and the prototype's
  test entry points as npm scripts (`test:file`, `test:golden`). The gate
  section drops the typecheck lanes, the executable selector and the
  forwarded runtime variables, names `typecheck.tsc` as the only typecheck,
  and describes the dependency-policy tripwire; the CI, Dependabot and
  dependency-update paragraphs drop the retired runtime's archive and update
  lane. The MCP integration section launches the memory server on Node under
  its permission model.
- 2026-10-17 - "Build the core" says the Rust REPL survives a runtime restart
  (reconnect, session resume, interrupted turns, cancelled approvals) and that
  the launcher passes it the runtime log as `DYFJ_RUNTIME_LOG`.
- 2026-10-17 - The JSON-RPC seam section documents the runtime's lifetime (an
  autostarted runtime stops 10 s after its last client; `dyfj start` stays up),
  its recorded code fingerprint and the freshness warning and restart, and the
  added `runtime/status` fields and conditional `runtime/stop`.
- 2026-10-17 - The launcher's common commands add `dyfj dev`, the dev loop that
  reloads the runtime and the Rust REPL when their code changes. The seam
  section says how `dyfj start` holds the terminal and escalates a repeated
  Ctrl-C.
- 2026-10-17 - "Working on the harness from inside it" (after the `dyfj dev`
  paragraph): running `dyfj dev` from the checkout, the fallback to the last
  good code when an edit breaks the runtime, the boot-failure block native
  turns carry to the model, `/rollback`, the snapshot's limits, and when to
  rebuild the release REPL for plain `dyfj`.
- 2026-10-18 - Section 1, "Permissions reason about call shape", declares one
  exception: the read-only `bash` allowlist reads the command string to decide
  whether a call may skip the prompt, failing closed, under the `operator`
  posture on loopback only. The status paragraph says `bash`'s read-only
  commands and session-allowed commands run without a prompt.
- 2026-10-21 - Setup guidance runs the Workbench as its own Dolt user,
  `dyfj_runtime`, created as `schema/README.md` (Dolt users) describes; until
  then, and whenever `DOLT_USER` is unset, the runtime connects as `root`.
- 2026-10-22 - "Egress, spawn and environment limits" says the static net and
  run entries are tagged tables, and that an effective role policy with a
  digest, a session subset check and Kubernetes and Linux compilers is built
  from the same composition but not yet read or enforced.
- 2026-10-22 - "Egress, spawn and environment limits" describes the opt-in
  contained Linux target: an OrbStack isolated machine where the runtime,
  executor and agent CLIs run as separate uids under bubblewrap, Landlock and a
  per-uid firewall compiled from the effective policy, with its residuals.
- 2026-11-01 - `docs/agents/rooms.md` splits changes into a standard lane and
  a fast lane by blast radius. Changes that touch a protected surface keep
  every rule, including cross-family review. Fast-lane changes may be
  reviewed by any model family, may be verified by the implementer on a
  disposable runtime instance, and may be merged by the maintainer in
  batches. The coordinator may make a small fix itself when staging an
  implementer would cost more than the fix.
- 2026-11-01 - `prototype/README.md` documents the disposable runtime command,
  its scripted loopback model and recorded CLI evidence. Fast-lane runtime
  verification in `docs/agents/rooms.md` names the command and keeps maintainer
  verification for real-model behavior and paid routes.
- 2026-11-01 - "Build the core" lists the Rust REPL's status line, subject and
  `!` tool lines, evidence summary and `/evidence`; the JSON-RPC seam section
  describes the tool frames' `subject` and `resultStatus`.
- 2026-11-02 - "Build the core" says a command with no reported exit status
  is marked `?` and never counted as ok, and that ACP tool calls are in the
  evidence; the JSON-RPC seam section names the `did not run` status.
- 2026-11-02 - The JSON-RPC seam section says only a `bash` or `git` result's
  first line is read as an exit status.
- 2026-11-03 - "Set up the prototype" says how an unusable Dolt store is
  reported: the runtime boots, and status and turns name the refused user,
  the unanswering endpoint or the missing database, and the fix.
- 2026-11-03 - The JSON-RPC seam section states the socket-path limit, the
  runtime's one-line boot failure, and that the launcher relays it when an
  autostarted runtime exits; the Rust REPL note says which log line it shows.
- 2026-11-03 - The Codex route section says how an expired sign-in and other
  agent errors are reported; the JSON-RPC seam section names `models/list`'s
  `catalogUnavailable`.
- 2026-11-05 - The external-agent lifecycle says a one-shot `exec`, `ask`, or
  `-p` turn releases its idle external-agent session before the receipt
  returns, a returned receipt waits for that close, and a failed one-shot
  turn requests that same close before its error returns. Sequential reuse
  is only while the handle remains retained. The Codex route says the runner
  `PATH` includes private `npm` and `npx` shims when a sibling passes the
  effective-credential mode-bit and delimiter checks, and that the child
  `HOME` stays the dedicated runner home.
- 2026-11-05 - The JSON-RPC seam section describes the default output cap
  and reasoning-effort fields in `models/list` and `dyfj models`.
- 2026-11-06 - The JSON-RPC seam section documents `dyfj sessions show <session> --events [--json]`
  and its turn, tool-event, and preview bounds.
- 2026-11-07 - The external-agent lifecycle says a returned one-shot receipt
  has waited for the session's handle close, including a close the idle TTL
  already started, and that the slot is free once teardown removes the
  handle. A rejected close that leaves the handle alive keeps its slot.
- 2026-11-07 - The external-agent lifecycle says one-shot cleanup waits for
  every matching entry still retained — an idle handle, a close already in
  progress, or a retained entry whose close failed — and reports failures
  from those waits. A TTL close that failed but already removed its entry
  is not reported by the one-shot turn, and its slot is free. A close that
  leaves the handle alive keeps its slot, and that finished turn does not
  return its receipt.
- 2026-11-07 - The external-agent lifecycle narrows that account: one-shot
  cleanup waits for every matching entry still retained and reports failures
  from those waits. A TTL close that failed but already removed its entry is
  not reported by the one-shot turn, and its slot is free. The slot is free
  once teardown removes the handle; a rejected close that leaves the handle
  alive keeps its slot.
- 2026-11-10 - The JSON-RPC seam section documents `[dispatch]` and the four
  `dispatch/*` coordinator tools for natively routed depth-0 sessions, headless
  child turns under `ParkedApprovals`, `<coordinator-message>` and
  `<child-report>` envelopes, 30-minute idle slot release, and the prompt-free
  child-parked notice.
- 2026-11-11 - Document the external-agent footer shared by the TypeScript
  terminal client and Rust REPL, including the Rust receipt fields and their
  runtime-reported accounting basis, plus the Rust startup route label.
- 2026-11-11 - The JSON-RPC seam and Codex route sections document dispatch
  tools for loopback Codex coordinators at depth 0, the bridge's approval and
  child-report behavior, and the dispatch wait versus Codex tool timeout rule
  when the bridge is enabled.
- 2026-11-11 - The external-agent section describes the Rust REPL's permission
  display and clarifies that both clients allow three selection attempts.
- 2026-11-11 - The external-agent section documents per-session idle limits
  chosen by the most recent turn (`[codex] interactive_idle_seconds`, 60
  through 86400 seconds, default 14400, after interactive `codex-chatgpt`
  turns; 5 minutes after one-shot turns, dispatched child turns, and other
  runners) and earliest-idle-deadline reclamation at the 8-session capacity
  bound with fail-closed active/close-error refusal and `reconstructed`
  follow-up continuity.
- 2026-11-12 - The external-agent section documents shortened transcript
  reconstruction across the 10-turn conversation cap, 32-message bound,
  per-message/tool-field byte bounds, and final 60,000-byte ACP prompt limit,
  including whole-exchange selection, the shortened-transcript header lines,
  `priorMessagesLeftOut` and `leftOutCauses` receipt fields, the TypeScript and
  Rust REPL footer additions, the sent-pair count on reconstructed
  history-omission notices and receipts, and the check order across sent versus
  message-, byte-, and prompt-limited exchanges.
- 2026-11-13 - The external-agent section documents the bounded 256-session
  removal-cause record in `AcpSessionHandleMap`, the six
  `continuityReconstructing` reason codes and `agent_settings_changed`
  precedence, pre-prompt event ordering ahead of `agentProgress` and text
  deltas, and the pre-output `· agent session replaced: ...` notice line in the
  TypeScript terminal client and Rust REPL.

- 2026-11-12 - The external-agent and core-client sections describe merged
  tool progress, bounded input summaries, credential withholding, ID pairing,
  start/completion lines, and compatibility with frames without call IDs.
- 2026-11-13 - The tool-activity documentation describes input/title display
  comparison, workspace-relative paths, workspace directory omission, history
  credential checks with fixed metadata withholding, and summary-free progress
  for calls without usable IDs.
- 2026-11-13 - The external-agent section documents two-pass text-first
  transcript reconstruction (`reconstructAcpContinuityPrompt` in
  `src/runners/acp/continuity-reconstruction.ts`), the complete-transcript rule
  that omits the shortened label whenever the complete unlabelled history fits
  and passes every check, the `[Tool calls left out: <n>]` count line and
  `Tool calls left out in shown part: <n>. Tool calls shown: <m>.` header line,
  the optional `toolCallsLeftOut` receipt count and receipt text, and the rule
  that a session whose text fills the 32-message bound sends no tool calls.

- 2026-11-12 - The external-agent section documents terminal output and exit
  capture from the codex-acp 2.5.0 metadata keys, the stable `exitCode` and
  `output` result fields, and bounded accumulation. Fixture tests cover the
  protocol parser and stored events. The maintainer verified terminal command
  evidence in an acceptance test with real agent turns on the `codex-chatgpt`
  route with adapter 2.5.0.

- 2026-11-14 - Document bounded external-agent plans and edit contents,
  credential withholding, client rendering and compatibility. The maintainer verified the file-change display in an acceptance test
  with real agent turns on the `codex-chatgpt` route with adapter 2.5.0.
  Plan display is covered by fixture tests only; no plan update from a
  real agent has been observed.

- 2026-11-14 - Document the default Codex operator instruction and shared-skill
  projection, its opt-out, refresh timing and retained-session behavior.
  Clarify destination ownership, destination failures and the skills link's
  write permissions, and record maintainer acceptance-test verification.

- 2026-11-14 - Document the default operator PATH, optional extra directories
  and environment names, minimal mode, Rustup fallback, count evidence and
  unchanged sandbox approvals. Correct the Codex adapter pin to 2.5.0 and
  clarify instruction-source directory checks and empty projection cleanup.
  The maintainer verified in an acceptance test with a real agent session on
  the `codex-chatgpt` route with adapter 2.5.0 that the child's `PATH` holds the
  operator's directories behind the runner bin, that the operator's tools
  resolve and run without a `PATH` set by hand, and that `RUSTUP_HOME` is the
  operator's. `extra_path`, `env_allow`, minimal mode and the receipt lines are
  covered by tests with temporary directories only.

- 2026-11-15 - Clarify that the Codex operator PATH always ends with literal
  `/usr/bin` and `/bin`, including on systems where one resolves to the other;
  runtime and extra entries resolving to either are omitted without counts.

- 2026-11-15 - Document the primary-workspace git tool on the Codex bridge,
  its native approval rules and limits, and maintainer acceptance verification.

- 2026-11-15 - Document configured gate tools, mode policy, bounded waits, logs
  and the explicit operator opt-in for full-mode session grants.

- 2026-11-16 - Document the sandbox test policy check, gate-selected temporary
  directories, and loopback bind skips that retain coverage in CI.
- 2026-11-18 - Document the optional sandboxed fast gate command and mode.
- 2026-11-18 - Document verified durable ACP resume, its restart-stable digest,
  replay isolation and bounds, and the seventh reconstruction reason.
- 2026-11-22 - Document the optional `[openrouter]` table (ordered upstreams
  and endpoint slugs, fallback control, zero-data retention, per-model
  overrides; absent by default) and `[context] compression_trigger_tokens`,
  including that the ceiling compares against the transcript's `len / 4`
  estimate and that anchoring on provider-reported input tokens is deferred.
- 2026-11-22 - `docs/agents/rooms.md` requires every implementer to work in a
  fresh linked worktree outside the main checkout, launched with
  `--workspace <worktree>`, and to leave the main checkout on `main` for the
  maintainer: a session's tools are scoped to its workspace root, and a
  sandboxed main checkout denies git's own writes under `.git`. `[dispatch]
  roots` must include the operator's configured worktree directory for
  dispatched children. `.github/CODEOWNERS` and `AGENTS.md` now cover
  `docs/agents/` alongside the instruction files they already named.
- 2026-11-23 - Document `[context] operator_instructions`
  (`DYFJ_OPERATOR_INSTRUCTIONS`) for loading an operator-owned global
  instructions file into native loopback companion turns, including path
  validation, ownership/permission/TOCTOU/size bounds, absent-file degradation,
  prompt placement ahead of Dolt memories and `AGENTS.md`, and path-free receipt
  reporting.
- 2026-11-23 - Document the `srt` tool sandbox policy for main checkouts:
  on macOS (Seatbelt), sandboxed `git add` and `git commit` succeed while
  host-execution, pointer, and shared-integrity paths under `.git` stay
  write-denied (with stated residuals for `.git/refs/heads/*`, `HEAD`,
  `.git/refs/notes/*`, and `extensions.refStorage=reftable` repositories); on
  Linux (`bwrap`), main checkouts keep `.git` write-denied so read-only git
  continues to work and writes fail closed with a clear refusal. Document the
  automatic single-branch isolation of linked worktrees and the updated
  `publish` layout trust check, and keep `docs/agents/rooms.md` harness-neutral
  by carrying Workbench-specific `--workspace` and `[dispatch] roots` notes
  here instead.
- 2026-11-24 - Document the repository's `pre-commit` hook beside `commit-msg`
  and `pre-push`: with `core.hooksPath` set to `.githooks`, a commit made
  directly on `main` is refused unless `DYFJ_ALLOW_MAIN_COMMIT=1` is set for
  that commit, while feature, linked-worktree and detached-`HEAD` commits are
  unaffected. Also state that the companion grounding now describes `bash`'s
  containment and approval rule per route, and that repo context no longer
  assumes this repository's own files or a private corpus.
- 2026-11-24 - The reasoning-effort section covers native models: `--effort`,
  `/effort` and `dispatch/start`'s `effort` reach any model whose catalog row
  supports effort control, `models/list` and `dyfj models` report the accepted
  levels as `reasoningEfforts`, and a level a provider API does not accept is
  refused before the turn runs. OpenRouter's levels are per model, a Codex
  row's reported default is the runtime's configured effort, a bare `/effort`
  names the accepted levels, and the CLI posture line narrows instead of
  failing when the catalog RPC is unavailable.
- 2026-11-24 - Document operator-owned `[[workspaces]]` profiles: per-workspace
  instruction trust, gate and publish sections, additive sandbox
  `allow_domains`/`deny_read` with `require_worktree`, and dispatch roots, with
  the trust boundary kept in `~/.dyfj/config.toml`; document `[publish]
  base_ref` and the conditional `{implementer}` requirement, and describe gate
  and publish host execution in terms of the workspace rather than a worktree.
- 2026-11-25 - Correct the workspace-profile section against the implementation:
  an unmatched workspace keeps the global `[gate]` when one is configured
  rather than losing the gate tools, the gate-run, publish-ticket and dispatch
  registries are runtime-owned and exist whenever the global section or any
  profile declares one, and the trust boundary names `$DYFJ_ROOT/config.toml`
  alongside `~/.dyfj/config.toml`.
- 2026-11-25 - Record that both runtime routes honor workspace profiles: a
  Codex (ACP) turn resolves its workspace's profile before the route's
  instruction-trust check and takes its gate and dispatch tools from that
  section, and a profile whose `path` is the filesystem root covers the
  workspaces no deeper profile names.
- 2026-11-25 - Replace the fixed tool-step ceiling with a progress-aware step
  budget (`step-budget.ts`): the configured limit is now a soft limit a
  productive turn extends toward the ceiling, a stalled turn stops early, and
  spend outranks progress. Document `[agent] step_extension` /
  `DYFJ_STEP_EXTENSION`, the `step_budget` event, and the receipt and posture
  policy segments both clients print.
- 2026-11-26 - Raise the tool-step bound to 256 and the default ceiling to 128
  (`BIT-992`), keeping the soft default at 32, so a productive turn can run past
  the 64-step mark the dogfooding runs kept hitting. Document that a step
  without progress never extends, that an explicit `--tool-steps N` /
  `/steps N` is a hard cap, and that a turn the budget stopped is named for what
  stopped it rather than as a limit reached.
- 2026-11-26 - Document that at the current limit a single unproductive step
  ends the turn, not only two in a row, and that a stop names the step the turn
  stopped at rather than the limit it was running under.

- 2026-11-28 - Document nullable scalar normalization for discovered MCP tool
  schemas, standard JSON Schema publication, and the remaining union limits.
  Clarify preserved numeric bounds, rejected nullable constraint keywords,
  omitted annotations, and removal of the internal flag for either boolean.
  State the changed null-array/anyOf rejection and nullable anyOf publication.
  Clarify publication of empty anyOf on nullable command-authored properties.
  Distinguish cf-worker schema comparisons from MCP client output validation
  and document preservation of nullable anyOf property descriptions.
- 2026-11-29 - Section 1 "Authority and policy" gains the decision contract:
  declared identifier arguments scope an operator's session grant and rules over
  arguments may only tighten (except the declared read-only `bash` allowlist),
  and every permission decision is written as one
  `policy_decision` event. `docs/adr/0002-one-decision-contract-for-workbench-permissions.md`
  records the contract and its consequences.
- 2026-11-29 - Document the decision-gate seam: the provider-neutral
  `DecisionGate` contract, the `[decisions]` configuration section with its
  defaults and bounds and its null-when-absent behavior, the
  `TYPESAFE_API_KEY` secret pointer, and `api.typesafe.ai:443` as an additive
  entry in the shared runtime network policy. State that this surface is
  configuration and types only: no adapter, endpoint pinning, state
  transmission, event or engine hook exists yet.
- 2026-12-04 - Document the TypeSafe Jev `DecisionGate` adapter: the pinned
  `POST https://api.typesafe.ai/v1/systemone` endpoint (no caller-supplied base
  URL), the `TYPESAFE_API_KEY` lookups through the `Env` port, `redirect:
  "error"`, the single whole-call deadline, the 256 KiB response cap, the
  request and strict response mapping for the `noul` / `choice` / `score`
  question types including fractional rubric scores, the input-only $0.042 per
  million cost with reported output tokens preserved, and the failure classes
  it shares with the model adapters. State that no gate is constructed, no hook
  calls one and no event is written yet. Record that the adapter's response
  fixtures now carry one observed response, from a live call with synthetic
  text, and name the field shapes it confirmed.
- 2026-12-01 - Update the pinned `@agentclientprotocol/codex-acp` adapter
  version in the `codex-chatgpt` route documentation from `2.5.0` to `2.12.1`
  (lockfile resolving `@openai/codex` to `0.172.0`), while preserving the
  historical `2.5.0` maintainer acceptance records.
- 2026-12-02 - Document the Rust REPL's TTY input/output styling (`NO_COLOR`
  gating, `rustyline` prompt/input highlighting, dimmed footers) and
  block-buffered `pulldown-cmark` Markdown, word-wrap, and GFM table rendering
  in "Build the core" and `core/README.md`.
- 2026-12-02 - Document the CodeQL workflow triggers and language coverage.
- 2026-12-03 - Link the optional Rex connector and its Workbench configuration.
- 2026-12-04 - Document `workers/list` (a read-only runtime-socket method, not
  an agent tool) and the Rust REPL `/workers [<label>]` view for inspecting
  dispatched child workers and resolving their parked approvals inline via
  `approvals/pending` and `approvals/answer`.
- 2026-12-05 - Correct the decision-gate section: a caller abort settles as the
  shared `ProviderRequestAbortedError` on every path and a fired deadline as
  `ProviderUnreachableError`, so the "all failures are `DomainError`s" claim is
  narrowed to what it holds for; the non-2xx body read is bounded by the same
  deadline; and the state packet's bound is the caller's, not the adapter's.
  Document the response-identifier shape and length bound, the reported
  token-count range, the trimmed credential, and the request conditions the
  adapter refuses before a body exists.
- 2026-12-05 - Document unsolicited `childSettled` notifications from
  `DispatchService` and the Rust REPL `/workers collect [<label>]` and
  `/workers watch` reactive handoff commands.
- 2026-12-06 - Document the `policy_decision` event type: the schema gains the
  enum value (`031_events_policy_decision.sql`, folded into the current
  baseline, with the generated row types regenerated) and
  `tools/policy-decision.ts` gains `policyDecisionEventFields`, which projects a
  finished decision record onto that event's columns. State the limit precisely:
  the helper returns the whole canonical JSON up to 16 KiB, retries past it with
  `request.scope` empty and every other field including a grant copy kept, and
  throws on a fitted copy still over the limit or a record the serializer
  refuses. That limit is the projection's, not the column's. Section 1's
  decision-record runtime status now says the type, its builder and that
  projection exist, and that nothing builds a record or writes one yet.
- 2026-12-07 - Switch the Tier 0 local default from llama.cpp
  (`llama-cpp/qwen3.6-35b-a3b` on port 8080) to oMLX
  (`mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit` on port 8000, migration
  `032_models_omlx_local_default.sql`), adding `omlx` to the OpenAI-compatible
  local provider list and `127.0.0.1:8000` / `localhost:8000` to the static
  `local-model` egress grants while keeping `llama-cpp` (8080), `ollama`
  (11434), and `mlx-lm` (18080) supported.
- 2026-12-08 - Split Section 5 operational reference and Section 12 revision history out of `README.md` into focused guides under `docs/` (`docs/setup-and-runtime.md`, `docs/configuration-and-security.md`, `docs/codex-tool-bridge.md`, `docs/testing-and-gate.md`, `docs/revision-history.md`) and added an Architecture at a glance section to the root README; Section 1 (Decisions) and Section 6 closure-claim markers remain intact in `README.md` (BIT-1049).
- 2026-12-09 - Clarify post-merge cleanup in `docs/agents/rooms.md`: once the
  maintainer confirms a pull request has merged to `main` and no session or
  process is using its linked worktree, an agent may fast-forward the local
  `main` checkout (`git pull --ff-only`), remove that inactive merged linked
  worktree, and delete its local branch; deleting unmerged branches, unmerged
  or active worktrees, data, daemons, and out-of-scope files remains
  maintainer-only (BIT-1052).
- 2026-12-10 - Updated Section 1 to identify ACP permission requests as the
  first runtime producer of `policy_decision` events (BIT-1007).
- 2026-12-10 - The configuration guide and schema README document migration
  033, the `decisionEvaluatedEvent` builder, and the producer conventions for
  completed and failed evaluations. The schema requires a non-NULL `resource`
  and permits NULL `content`. (The engine hooks that record evaluations
  landed later; see the 2026-12-14 entry.)
- 2026-12-10 - Section 1's decision-record runtime status now describes the
  tool-call path's planner as it stands: one planner
  (`tools/decide-tool-call.ts`) reads the session's grant registry once, builds
  the key an approval would store, and reports the pre-approval outcome with the
  contract form of the grant on offer, while `invoke.ts` acts on that plan and
  still resolves an `ask` through the approver, so the answer is what records a
  grant and chooses the final basis. The planner is what a later change records;
  nothing builds a record or writes one yet (BIT-1005).
- 2026-12-12 - Update the pinned `@agentclientprotocol/codex-acp` adapter
  version in the `codex-chatgpt` route documentation from `2.12.1` to `2.14.1`
  (lockfile resolving `@openai/codex` to `0.177.3`), while preserving the
  historical `2.5.0` maintainer acceptance records (BIT-1060).
- 2026-12-14 - The configuration guide now describes the shadow decision-gate
  engine hooks: what `[decisions] mode = "shadow"` evaluates and records, the
  packet's size and content limits, fail-open recording, and the prompt and
  conversation excerpts sent to TypeSafe
  (`docs/configuration-and-security.md`, BIT-1013).
- 2026-12-21 - Section 1 distinguishes the milestone from the optional
  operator-approved SSH push through `remote_git` (BIT-1091).
- 2026-12-22 - `AGENTS.md` points to `prototype/mcp/README.md`, where the MCP
  README lives, and names the README's goal done-line as the README does. Two
  lines left from when `AGENTS.md` was only a pointer to the README are gone:
  one offered Section 1 as enough for a reader with 60 seconds, the other
  closed the file with "That's it. Read the README." (BIT-1099).
