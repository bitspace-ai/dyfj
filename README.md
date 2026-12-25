# DYFJ

An operator-owned AI workbench and automation framework built for optionality —
you choose your intelligence, local or hosted, with cost visible while work
runs. Modular, vendor-loose, and explicit about model cost.

## Human-written preface

This is my free-form workspace for learning about this new world we work in. I
love the possibilities, and I've done and experienced a lot of "WOW" magical
moments starting with Claude Code over a year ago, then Gemini CLI, and Codex
CLI, and then the GUI oriented versions of these.

I've always pushed against proprietary lock-in, and always tried to optimize for
optionality; Claude, Codex/ChatGPT are effectively hard proprietary lock-in on
the largest technological advance since something like the wheel or fire.

Before I started this project I experimented with some open source harnesses.
That's when I accidentally blew through $600 in an afternoon of API tokens using
pi (operator error, _not_ anything wrong with pi; I was holding it wrong) and
became super gun-shy and started building with extreme cost awareness
front-and-center.

**Virtually none of this project** has been coded by hand. This is all coming
out of my interactions with the various harnesses, to a point of dogfooding. I
am doing this in my personal time - evenings, weekends, vacations.

It's not vibe-coded; I'm applying over 30 years of field experience to the same
field at a higher level of abstraction.

The other half of this project is a private corpus of data, scripts, utilities,
and media; the context in which this system operates.

## Almost Everything Else is AI Generated

This README is the _operating context_ for the project. Decisions up front.
How-to-run-it in the middle. Rationale below. If you're acting on this work - as
me, or as an agent - read Section 1 in 60 seconds and you'll know the rules. If
you want the why, keep reading past Section 4. If you want to run it, jump to
Section 5.


## Architecture at a glance

```mermaid
flowchart LR
    subgraph Clients["Clients (thin, no DB or provider SDKs)"]
        REPL["core/dyfj-repl (Rust)<br/>Default interactive TTY REPL"]
        CLI["prototype/src/cli/main.ts (Node 26)<br/>exec, sessions, models, status, start/stop"]
    end

    Launcher["dyfj-launcher.sh<br/>Autostart + freshness check"] --> REPL
    Launcher --> CLI

    REPL -- "JSON-RPC 2.0 over UDS" --> Server
    CLI -- "JSON-RPC 2.0 over UDS" --> Server

    subgraph Server["prototype/src/server/main.ts (Node 26 Runtime)"]
        Owners["SessionOwner<br/>1 lock per session"]
        Native["Native Turn Loop (engine/)<br/>transcript -> compress -> fit -> tools"]
        ACP["External-Agent Lane (ACP)<br/>codex-acp + MCP tool bridge"]
        Budget["Budget & Approval Gates"]
        Owners --> Native
        Owners --> ACP
        Native --> Budget
    end

    Native --> Providers["Providers (local, OpenAI-compat, Anthropic, Gemini, Jev)"]
    Native --> Tools["Tools (files, bash, git, memory, gate, publish, dispatch, MCP)"]
    ACP --> Codex["Codex ACP child (opaque inner context)"]
    Server --> Store["store/ -> Dolt SQL (canonical schema/ DDL)"]
```

Runtime modules under `prototype/src/` follow a 6-layer DAG enforced by `scripts/arch-imports.ts`:
**L0** `kernel/` -> **L1** `contract/`, `config/` -> **L2** `store/`, `providers/`, `tools/`, `budget/`, `context/`, `transport/` -> **L3** `engine/`, `runners/acp/` -> **L4** `extensions/` -> **L5** `server/`, `cli/`, `mcp/`.

## Repo layout

- `core/` - Rust substrate, a Cargo workspace. Contains the first schema tracer
  bullet: a small event read/write library plus a demo binary that round-trips
  an event through Dolt. Also holds `dyfj-repl`, an interactive REPL front-end
  that owns the terminal and is a second client of the prototype's UDS protocol;
  the agent loop stays in `prototype/`. Where stabilized components live.
- `prototype/` - TypeScript; the runtime, the `dyfj` CLI, the tests and the
  gate run on Node 26. Real working code and the active prototyping surface. Components either move down into `core/` as they
  stabilize or stay here as fast-moving prototype code. `prototype/src/` is
  organized by layer (`specs/01-architecture.md` §3); a module imports only
  from lower layers or listed same-layer edges, which the `arch.imports` gate
  lane enforces:
  - L0 `kernel/`: pure shared helpers, one implementation each.
  - L1 `contract/`: the runtime contract (turn, frame, receipt and error
    types). L1 `config/`: the declared configuration surface and the `Env`
    port, the only runtime reader of the environment.
  - L2 `store/`: the store port, the only code that issues SQL, with one
    mutation path (`journal.commit`). L2 `providers/`: model adapters behind
    one `ProviderAdapter` interface. L2 `tools/`: the one tool shape and
    catalog. L2 `budget/`: spend tracking and gates. L2 `context/`: what the
    model sees on a turn. L2 `transport/`: the JSON-RPC/UDS seam.
  - L3 `engine/`: the turn pipeline.
  - L4 `extensions/`: ideas, packets, friction and Linear behind the Extension
    interface.
  - L5 `server/`: the engine's composition root and one RPC module per
    namespace. L5 `cli/`: the `dyfj` client.

  Modules not yet moved sit at the top of `prototype/src/`, each mapped to
  its target layer by name in `scripts/arch-layers.json` (`files`), which is
  the authoritative list. They are:
  - the ACP runner (16 modules mapped to `runners/acp` in
    `scripts/arch-layers.json`), whose move is deferred;
  - the interactive REPL (`cli.ts`), which the Rust client in
    `core/dyfj-repl` replaces.

  `prototype/diagnostics/` holds the manual diagnostic helpers, outside the
  runtime graph.

  `prototype/mcp/` is the stdio memory MCP server over the same store.
  `prototype/testing/` holds the shared fakes, builders, conformance kits
  and the golden characterization suite.
  `prototype/README.md` describes each directory in full.
- `specs/` - the phase-1 restructuring specifications: architecture, data
  layer, testing, PRDs, work orders, extension recipes, and the bug log.
- `scripts/` - the repository-owned aggregate gate (`npm test`) and its
  policy checks.
- `schema/` - Dolt DDL. Canonical data model. Language-agnostic source of truth.
- `contracts/` - versioned semantic contract packages: JSON Schema plus
  repository-owned validators and synthetic fixtures that state domain,
  lifecycle, label, and authority semantics. A validation boundary, not a
  runtime, and not a replacement for the canonical `schema/` DDL. See
  [`contracts/workbench/first-product/v1/README.md`](contracts/workbench/first-product/v1/README.md).
- `docs/` - detailed operational guides split out from this README ([setup and runtime](docs/setup-and-runtime.md), [configuration and security](docs/configuration-and-security.md), [Codex tool bridge](docs/codex-tool-bridge.md), [testing and gate](docs/testing-and-gate.md), [revision history](docs/revision-history.md)), ADRs under `docs/adr/`, and agent workflow docs under `docs/agents/`.
- `CHANGELOG.md` - dated change tracking in
  [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) style.
- `LICENSE` - MIT.

The split between `core/` and `prototype/` is a permanent two-tier structure
where the Rust line advances downward as components stabilize. See Layer 0
stance #3 below.

## Status

Early and active. The prototype is functional - the `dyfj` CLI (REPL and
one-shot; the earlier standalone in-process workbench CLI and its launch
tasks are removed) over a duplex
JSON-RPC 2.0 Unix-socket seam (the canonical loopback
transport), shared single-turn runtime boundary, a multi-step agent loop
(iterating model↔tools with workspace file tools, an approval-gated `bash`
escape hatch whose read-only commands run without a prompt under the
`operator` posture and which the operator can allow per exact command for the
rest of a session, and a bounded `git` tool; a call that is not approved reaches the model as an `approval_denied` refusal and ends tool use for that turn), an operator-routed
provider path with local models plus hosted providers (Anthropic, OpenAI,
OpenRouter, Google Gemini, and xAI) behind paid-approval and budget controls, and a
local ACP-client foundation verified against a deterministic fixture agent. The
ACP runner is distinct from the native model/provider loop and records outer
protocol evidence while treating agent-internal state as opaque. The prototype
also includes a Dolt-backed model registry, Dolt-backed memory with
privacy-class scoping, system prompts persisted in a Dolt prompts table, MCP
server, budget tracking, paid-escalation preflight, session receipts with
prompt-cache telemetry, event-sequence verification, and identity/authn metadata
recorded on every runtime event. The Rust core has its first schema tracer
bullet: write one event, read it back, and prove the DDL-backed contract from
Rust. Schema is canonical and stable.

Dated change tracking lives in [CHANGELOG.md](CHANGELOG.md).

## How to use this document

Two audiences, one source of truth.

- **An agent picking up work on DYFJ** should be able to read Section 1–Section
  4 in about 60 seconds and know the operating rules: what's decided, what
  "done" looks like, which constraints are settled, and how the work itself
  happens. Stop reading there unless you need the why.
- **A human reader (including future maintainers)** should read the whole
  document. Section 6 onward carries the rationale and goal-traceability notes -
  the _why_ behind Section 1–Section 4.

If something in Section 1–Section 4 contradicts prose later in the doc, Section
1–Section 4 wins. The front matter is authoritative; the rationale exists to
explain it, not amend it.

---

## 1. Decisions

### Boundaries

DYFJ starts as:

- An operator-owned, cost-aware workbench and automation substrate.
- A single-operator system with a clear path to stronger multi-principal
  boundaries as real use demands them.
- A provider-loose framework for the models and runtimes actually in use, with
  strong defaults instead of universal abstraction.
- An OSS substrate first; hosted/self-serve generalization is a later product
  question.

### Layer 0 stances (operative everywhere)

All five apply from Day-1.

1. **Swappable with strong defaults.** Components are modular and replaceable
   behind stable interop contracts. The system ships with strong defaults; model
   routing and spend posture are configurable per principal - no provider holds
   a privileged position in the architecture. Optionality, not performative
   vendor-neutrality.
2. **Operator-routed inference inside cost envelopes.** The operator sets the
   default model; hosted frontier models are a normal choice, and local models
   are a first-class option (evals, privacy-scoped work, offline) rather than a
   privileged default. Paid spend runs inside operator-configured spend limits
   (per call, per turn, per session and per day, plus a runaway limit on spend
   with no tool progress): within them, calls run without ceremony and every
   call is receipted; crossing one requires one explicit confirmation, which
   raises that limit to a level the prompt states. Non-loopback transports
   never inherit the standing paid posture and fail closed, and a model is not
   routable without a catalog pricing row. _Runtime status: one spend check
   (BIT-785) runs before every paid call. It measures each limit against actual
   recorded spend plus the call's estimate; when one check crosses several
   limits, they share one prompt. An approval raises the per-call limit to
   twice the estimate for the session, the turn and runaway limits to twice
   the projection (spend plus the call's estimate) for the turn, and the
   session and daily limits to the projection plus one more session or daily
   limit. A limit changed after an approval is checked afresh. Non-interactive callers fail closed. Statistical runaway
   detection is future work._
3. **Rust for the autonomous core; TypeScript for prototyping.** The Rust line
   is a moving boundary that advances downward as components stabilize - Rust
   where its compile/build cycle does not interfere with active prototyping.
4. **Data-layer schema is canonical.** Event and memory contracts live in Dolt
   DDL. TypeScript and Rust types are consumers of that schema, not sources of
   truth.
5. **Cost visibility as a default, not an add-on.** Token spend, model
   selection, and budget posture are surfaced before the work runs and tracked
   while it runs. Cost is a _design_ concern, not a billing concern.

### Goal done-line

> _I am doing most of my daily work from the tool, with cost visibility up front
> from the beginning, with confidence I'm not ripping through obscene amounts of
> token burn._

Working-system criterion. Cost visibility is part of the done-line itself, not a
deferrable enhancement.

**Current milestone (through 2026-12-31): close the loop.**

> _I make a real Workbench change from inside Workbench - friction captured,
> files edited, gate run, change committed on a branch - on the configured model
> with cost visible per turn, and each change makes the next one easier._

The done-line above is the destination; this milestone is how it is reached.
Workbench is a hobby project built from inside itself, scoped to one person's
evenings and weekends, and the milestone is judged by whether that loop closes
on real changes, not by feature count.

What "inside Workbench" covers for this milestone: friction and idea capture,
file edits, running the aggregate gate, and `git add` / `git commit` on a
branch. Branch creation, push, PR, review and merge remain outside the
milestone. The operator can approve a [single-branch SSH push](docs/codex-tool-bridge.md#push-approval)
through `remote_git` on a native or bridged loopback turn.
Workbench-on-Workbench code changes are the first kind of
real work the loop must carry; writing is the second. The interactive surface
is the Rust REPL (`core/dyfj-repl`).

Deferred past this milestone, by decision rather than neglect: a desktop GUI
surface, coordinator/worker operation (one session dispatching others), a
second subscription-backed external-agent route, and any platform or hosted
product scope.

Daily use is measured on the operator-configured default route: the native
model loop over whichever provider the operator has configured, hosted or
local. A hosted frontier model is a normal choice for the loop; local inference
remains first-class but does not gate the milestone. An unconfigured bare turn
still uses the local default model, so the operator selects a hosted model with
`DYFJ_WORKBENCH_MODEL` (or the configured companion default) or `--model`.
External-agent (ACP) routes stay in the tree but are deferred from the route
plan (`specs/README.md`, decision D29).

### Inter-agent contracts - Day-1 posture

- **Event schema is the inter-agent contract.** Runtime events carry the audit,
  trace, identity, and cost fields that agents and tools share.
  Discovery-specific schema should be shaped by real producers and consumers.
- **Runtime registry is interface-only Day-1.** `register()` and `lookup()`
  exist as a stubbed interface backed by static config. The first real
  registration/leasing behavior should be driven by an observed consumer.

### Authority and policy

- **Permissions reason about call shape, not the model's justification.**
  Model-supplied arguments are ignored during permission checks. One declared
  exception: the read-only `bash` allowlist reads the `command` string (and
  its `cwd`), only to decide whether that call may run without a prompt, and
  fails closed, so anything it cannot classify asks. It applies only under the
  `operator` posture on a loopback turn, and it is interim: a sandbox boundary
  replaces it.
- **Immutable message log is ground truth.** Memory is a derived view; the log
  is the audit trail.
  _Runtime status: not yet true in full. Events are append-only, but session
  rows are updated in place, memories are written directly by the MCP server
  without an event, and ideas/packets live only in process memory. Closing this
  gap is roadmap durable-state work; the design direction is in
  `specs/02-data-layer.md` §7._
- **Scoping arguments.** A command may declare up to four identifier-shaped
  arguments that scope an operator's session grant, such as the issue an MCP
  write tool acts on. A grant made with them covers later calls in the same
  session whose declared values match exactly. A scoping argument never makes a
  call allowed by itself, and a rule that reads an argument may only tighten a
  decision, never loosen it, except for the read-only `bash` allowlist declared
  above. `dispatch/send`'s `child` argument is the first such declaration;
  configured MCP write tools may declare their own. On the macOS `srt`
  sandboxed route, `bash`'s `sandbox: "loopback-pty"` argument likewise only
  tightens an ordinary sandboxed allow into an `ask` or `deny` (refused off
  loopback, on unsupported platforms/backends, when unattested, or with
  `unsandboxed: true`); under the `operator` posture with session grants
  active, answering `s` scopes the session grant to `["sandbox"]` across
  commands, working directories, and timeouts within that session and sandbox
  backend only when the client acknowledges displaying `grantDescription`
  (`grantDescriptionDisplayed: true`), while `strict` keeps exact-command
  matching.
- **Decision records.** Every permission decision, whichever path makes it, is
  written as one `policy_decision` event: what was asked, what decided it,
  whether the operator was asked and what they answered. A model's judgment may
  add a prompt; it never removes one.
  _Runtime status: the decision contract is adopted but not implemented in
  full. `dispatch/send` already scopes grants by `child`. The schema has the
  `policy_decision` event type. The ACP runner writes one after each
  `agent_permission` verdict. It records the initial ask or denial, who
  answered or whether the request was cancelled, and the final basis.
  Every native and bridged tool call writes one too: `invoke.ts` builds the
  record from the invocation's own finished evidence (`tools/tool-call-decision-record.ts`)
  and writes it beside the `tool_call` event, the record first, hanging under
  the tool call's span. Raw arguments never enter the record: it carries the
  arguments' digest and only declared scoping values, and a call whose
  arguments are not plain data (an accessor, a value the serializer refuses)
  records the contract's no-digest and empty-scope forms rather than reading
  them. The tool-call path's decision comes from one planner
  (`tools/decide-tool-call.ts`): it reads the session's grant registry once,
  builds the key an approval would store, and reports the pre-approval outcome
  with the contract form of the grant on offer. `invoke.ts` acts on that plan
  and still resolves an `ask` through the approver, so the answer is what
  records a grant and chooses the final basis. For ACP records,
  `tools/policy-decision.ts` projects the decision onto the event columns.
  The helper sets a 16 KiB limit on `content`. It
  returns the whole canonical JSON, retries past 16 KiB with `request.scope`
  empty and every other field kept, and throws rather than truncating when the
  fitted copy is still over or the serializer refuses the record. The
  four-argument limit, identifier validation and configured MCP scoping
  declarations are also not implemented._

---

## 2. Goal

A first-class AI workbench and automation substrate with vendor coupling
loosened at the core - any single harness, runtime, or model is one option among
several rather than the foundation.

## 3. Audience and operating cadence

- **Primary canonical reader** of this document and most artifacts is the
  project maintainer.
- This document is written as repo-local operating context, with no
  internal-only language or private references that would not belong in the
  repository.
- **Working agents** (current and future, including any model in any harness)
  read Section 1 to operate; they do not need the rationale unless asked to
  revisit a decision.

---

## 4. Engineering posture

How the work actually happens, separate from what gets built.

- **Tests land with the code, not after it.** Any commit that adds a function
  adds a test for it. PRs without tests are not "ready except for tests" -
  they're not yet ready.
- **Fakes live at declared ports only, and are proven against the real
  thing.** A unit or component test replaces a declared port with its in-repo
  fake; module mocking is banned. Each fake that stands in for a real adapter
  passes the same conformance suite as that adapter. Real dependencies (a real
  Dolt instance, real processes, real sockets) belong to the integration tier;
  third-party network services are faked at the network boundary with loopback
  servers. The full doctrine is [`specs/03-testing.md`](specs/03-testing.md) §1.
  Shared fakes live in `prototype/testing/fakes/`. Product tests run on
  `node:test` only (decision D32), under `node --test` with the per-file handle
  check, with assertions and mocks from `node:assert/strict` and `node:test`.
  The gate's own tests, under `scripts/` and `prototype/scripts/`, register
  with `node:test` too, and a test file that registers with any other runner
  fails discovery.
- **Behavior is pinned by golden tests.** Throughout the phase-1 restructuring,
  a black-box golden suite (`prototype/testing/golden/`, gate lane
  `test.golden`) snapshots the engine server and CLI at process level. A
  snapshot changes only with a stated reason, as `specs/03-testing.md` §4 sets
  out.
- **Model integration tests validate generation, not just service health.**
  Ollama `/api/version`, `/api/tags`, and `/api/ps` only prove the server
  process is answering. Workbench integration checks that depend on local
  inference must exercise a real `/api/generate` or OpenAI-compatible chat
  completion with a small `num_predict`/token cap so missing runner binaries,
  broken model loading, and backend packaging failures are caught before the
  Workbench path is blamed.
- **Evals for model-touching code, from when it's introduced.** Anything that
  calls a model carries eval coverage from the first commit it lives in:
  comparing across models, catching regressions when prompts change, making
  model selection a measured decision rather than a gut call. Eval results are
  part of the work product, not a side artifact.
- **The bar for "done" includes tests passing.** Not as a CI rubber-stamp, but
  as a statement of what "I shipped a thing" means. If the test suite does not
  cover what changed, extend it in the same commit.

---

## 5. Run it

### Quick start

Requires [Node.js](https://nodejs.org) 26 (`.node-version` pins `26.11.1`), [Dolt](https://docs.dolthub.com/introduction/installation), a local model server such as [oMLX](https://github.com/jundot/omlx) (or a configured hosted provider), and optionally [`rustup`](https://rustup.rs/) for `core/`.

```sh
git clone https://github.com/bitspace-ai/dyfj
cd dyfj
npm ci
cp prototype/.env.example prototype/.env
git config core.hooksPath .githooks

# Initialize Dolt and apply canonical schema + catalog
mkdir -p data/dolt && (
  cd data/dolt && dolt init
  for dir in ../../schema/current ../../schema/catalog; do
    find "$dir" -maxdepth 1 -name '*.sql' | sort | while read -r f; do dolt sql < "$f"; done
  done
  dolt sql-server --host 127.0.0.1 --port 3306 &
)

# Optional: build the Rust REPL (used automatically on interactive TTYs)
(cd core && cargo build --release -p dyfj-repl)

# Start the interactive REPL (autostarts the local UDS runtime)
./prototype/scripts/dyfj-launcher.sh

# Run the repository aggregate gate
npm test
```

### Detailed operational reference

| Guide | Covers |
| --- | --- |
| [docs/setup-and-runtime.md](docs/setup-and-runtime.md) | Prerequisites, npm workspace & hooks setup, Dolt schema apply rules, running Workbench (CLI/REPL, sessions, `dyfj dev`, continuity), building `core/`, and MCP server integration |
| [docs/configuration-and-security.md](docs/configuration-and-security.md) | Hosted inference & paid approval, Decision gate (`[decisions]`), egress/spawn/environment limits, configured external MCP tools, workspace profiles (`[[workspaces]]`), and gate tools |
| [docs/codex-tool-bridge.md](docs/codex-tool-bridge.md) | Codex ACP tool bridge, workspace roots, approvals, authentication, and process-group supervision |
| [docs/testing-and-gate.md](docs/testing-and-gate.md) | Validation tasks, diagnostics/examples, aggregate gate lanes, architecture & runtime-neutrality ratchets, sandbox test policy, CodeQL, and Dependabot |

---

## 6. Architecture - tiered primitives

The architectural surface, sorted by altitude. Section 1 already states the
_decisions_; this section carries the _boxes on the diagram_ and their
rationale.

### 6.1 Layer 0 - stances

The five Layer 0 stances are stated in Section 1. They are repeated here only
when expansion is useful; the canonical statement is in Section 1.

### 6.2 Layer 1 - core subsystems

Things that exist as boxes on a diagram.

- **Immutable message log.** Append-only record of every turn, tool call, and
  result. Ground truth from which other views derive. The log is the audit
  trail; memory is the working set.
- **Conversation/Agent Loop.** The orchestrator that drives turn → tool call →
  result → next turn.
  - Tool call mechanism (typed, validated, observable)
  - Context engineering pipeline: token counting / auto-compaction, incremental
    diffs (only changes since last turn), layered prompt composition (system +
    skills/tools + workspace anchors + retrieved context), retrieval tools
    (grep, LSP, AST, glob)
- **Memory abstraction.** First-class subsystem, not a bolt-on. Distinct from
  the immutable log. Queryable, evictable, scoped, explicitly reasoned about.
- **Workbench runtime boundary.** One engine process runs every turn through
  one pipeline. Clients reach it only over the JSON-RPC/UDS seam
  (`prototype/src/transport/`): the `dyfj` CLI (`prototype/src/cli/`) and the
  Rust REPL in `core/dyfj-repl`. Every transport runs the identical turn
  through the engine's turn entry (`prototype/src/engine/turn.ts`), not a
  per-transport copy. `prototype/src/server/main.ts` is the single
  composition root. It builds the store, the external MCP commands, the
  session owners, the workspace-root anchors, the turn runtime (binding the
  ACP runner) and the extensions, and wires one RPC module per namespace
  (`server/rpc/`); each turn assembles its tool catalog from these. A native
  turn runs as staged steps over an
  engine-owned turn state: `openSession`, `buildContext`, `budgetGate`,
  `loadTranscript`, `agentLoop`, `finalize`. Each session's turn lock, budget
  scope and cancel signal have one writer (`SessionOwners`). A turn calls
  back to its caller only through declared ports: the approver, the frame
  sink and its cancellation window. Durable writes go through the store's
  one mutation path, `journal.commit`. Optional features (ideas, packets,
  friction, Linear) sit behind the Extension interface, and nothing below
  `server/` and `cli/` imports them. Presentation layers pass inputs and
  render results; the runtime owns model routing, command/tool execution,
  session/event writes, budget tracking, and receipt facts. The layers, from
  L0 `kernel/` up to L5 `server/` and `cli/`, and their allowed edges are in
  `specs/01-architecture.md` §3; the `arch.imports` gate lane enforces them.
  `specs/runtime-consumer-contract.md` records the existing in-process native
  turn ports and the additional decisions a separate headless host needs.
- **Tool Registry & Dynamic Dispatch.** MCP-native. Tools are discoverable,
  versioned, addressable.
- **Session/State Persistence & Lifecycle.** Full thread storage (messages, tool
  results, artifacts) with resume, rewind, fork. Sessions outlive harnesses.
  _Runtime status: partly implemented. Sessions and their events persist in
  Dolt, and `--session` resumes a session on the model it last ran on; rewind
  and fork are not
  implemented, and artifacts are not stored._
- **Inter-Agent Contracts & Capability Discovery.** Bilateral registration:
  agents advertise capabilities, agents declare needs, the substrate matches
  them. Per Section 1: the shared runtime event schema carries the audit and
  trace substrate; concrete discovery schema follows real producers and
  consumers.
- <!-- closure-claim: semantic-contract-behavior --> **Semantic contract
  packages.** Versioned, machine-readable statements of domain semantics under
  `contracts/`, validated by repository-owned code against synthetic fixtures.
  The first package (`contracts/workbench/first-product/v1/`) freezes
  first-product room, participant, agent, task, run, route, context, grant,
  lease, event, projection, receipt, label, claim-source, and authority
  semantics, and records what is explicitly deferred. Authorization is checked
  as effective rather than
  <!-- closure-claim: effective-event-authority --> declared — a named grant
  must resolve to its own author, a denied policy basis carries no authority, a
  conditional approval must be recorded no later than its first reliance, and a
  machine-authored `operator-direct` event resolves to a preceding human
  authorizing event for the same Task or Room. The validator rejects a false
  Task-envelope approval flag but does not yet attribute that flag to an
  approval event. <!-- closure-claim: receipt-reconciliation --> receipt fields
  are reconciled against the entities and transition history they describe,
  including that no receipt evidence may postdate the receipt's own commit
  sequence. A deterministic policy rejects an egress-capable grant acting
  through a Run on private, untrusted ContextPacket content without specific
  authorization. Within a declared event family, the first inline writer a
  corpus names establishes the package's cutover convention; later omitted or
  competing writers are rejected, but no separate writer-authority record is
  modeled. Run grants explicitly scope Task, Room, route, and any named
  provider; omitted grant scopes and RouteSpec components carry an explicit
  `not-applicable` or `opaque` disposition.
  <!-- closure-claim: closure-report-evidence --> Its generated closure report
  computes the 24-target, 61-invariant, and 31-probe evidence denominator from
  validator observations inside the aggregate gate.
  <!-- closure-claim: semantic-package-boundary --> These packages are a
  validation boundary: they define the contract later data-layer work consumes,
  they do not displace the canonical Dolt DDL (Layer 0 stance #4), and
  validating a document proves the document only. It grants no runtime authority
  and says nothing about how an implemented Workbench behaves.

### 6.3 Layer 2 - cross-cutting concerns

Touch every subsystem.

- **Observability.** OpenTelemetry metadata is mandatory on the event/message
  schema. Every step (context build → LLM call → tool exec → result injection)
  gets automatic spans plus full transcript. Sampling controls volume.
  _Runtime status: partly implemented. Every event row carries trace and span
  IDs, and MCP calls propagate W3C trace context; there is no OpenTelemetry
  SDK, span export, or sampling control._
- **Permissions / Policy Engine.** Identity and authz metadata mandatory on the
  core event schema. Dedicated policy engine intercepts every tool call before
  execution. Tiered rules (allow / ask / deny) keyed on tool, pattern, or risk.
  Sandboxing plus explicit human friction for high-risk actions. Per Section 1:
  model-supplied arguments are ignored during permission checks.
- **Cost & Budget Awareness.** First-class. Budgets per session, per day, per
  task, per user. Cost-aware model routing (operator-set default,
  envelope-governed spend). Hard stops for anomalies, soft confirmations at
  envelope boundaries. Already promoted to a Layer 0 stance (Section 1); the
  cross-cutting machinery here is what makes the stance real at runtime.
- **Eval & Regression.** Built-in benchmark harness. Capability tests,
  regression catches, model-comparison and prompt-comparison runs. Measurement
  is part of the work product, not a side artifact.
  _Runtime status: not implemented. The prototype has manual local-provider
  diagnostics (`npm run model-response-modes` and similar), not an eval
  harness._
- **Self-reflection / planning / review loops.** Built-in mechanisms for the
  agent to critique its own output, decompose subtasks, verify results, and
  recover from errors. _Runtime status: not implemented._

### 6.4 Layer 3 - runtime mechanisms

How things actually execute.

- **Streaming + interruptability + partial result handling.** Output streams.
  Users (and other agents) can interrupt mid-stream. Partial results are
  represented explicitly and can be resumed, inspected, or discarded.
  _Runtime status: partly implemented. Turns stream over the UDS seam and
  `turn/cancel` interrupts one; resuming a partial result is not implemented._
- **Checkpointing + transactional state.** Every meaningful state transition is
  checkpointed. Rollback is real, not aspirational. _Runtime status: not
  implemented; there is no checkpoint or rollback mechanism._
- **Time / async / scheduled action.** Cron-ness as a primitive: agents can take
  action on a schedule, watch for change, return async results, and reason about
  asymmetric time between themselves and the world. _Runtime status: not
  implemented; there is no scheduler or cron primitive._

---

## 7. How the primitives serve the goal

Every Layer 0 stance, every Layer 1 subsystem, and every Layer 2 cross-cutting
concern named above exists to make the automation substrate vendor-loose,
locally-capable, and cost-aware. The five Layer 0 stances carry the most
concentrated weight because they have the highest leverage on whether the
substrate works.

---

## 8. Topics worth longer treatment

Topics worth separate notes: Rust boundary, local inference and routing
defaults, cost visibility, immutable log vs. memory, and schema/data-layer
ownership.

---

## 9. Influences

Two systems shaped the _thinking_ behind this stack:

- A pre-existing end-user-owned AI stack first showed what a locally-owned AI
  stack could feel like in daily use.
- Sun's Jini introduced the concept of bilateral lookup, leasing, and
  capability/need matching as a substrate primitive. DYFJ borrows the _shape of
  the question_, not the protocol.

Called out as conceptual influences rather than implementation dependencies.

---

## 10. Near-term commitments

Things agreed to and evolving as work progresses.

- Extend the current static command registry toward the `register()` /
  `lookup()` runtime shape when real consumers need it.
- Extend Workbench veneer validation beyond the current CLI/UDS smoke paths as
  the surface grows.
- Continue the cost-visibility surface beyond the shipped preflight/receipt
  path: soft/hard budget UX and later daily-scope budget projection.
- Grow the Rust core only where components have stabilized enough to earn the
  boundary; the first schema tracer bullet is shipped.

---

## 11. Open items

Reserved space for new questions as they accumulate.

- Whether implementation-specific schema (e.g.
  tasks-synced-from-an-issue-tracker) should ever live in this canonical schema
  directory, or always stay in implementation overlays only.

---

## 12. Revision history

Document revisions only (code and behavior changes live in [CHANGELOG.md](CHANGELOG.md)). The complete history from 2026-04-26 onward is in [docs/revision-history.md](docs/revision-history.md).

- 2026-12-25 - Section 1 documents macOS `srt` `bash` `sandbox: "loopback-pty"`
  tightening and its `operator`-posture capability-scoped session grant
  (requiring client `grantDescriptionDisplayed: true` acknowledgment) vs
  `strict` exact-command scoping (BIT-1112).
- 2026-12-21 - Section 1 distinguishes the milestone from the optional
  operator-approved SSH push through `remote_git` (BIT-1091).
- 2026-12-14 - Section 1's decision-record runtime status now records every
  native and bridged tool call as a `policy_decision` producer: `invoke.ts`
  writes the record before its `tool_call` event, built from the invocation's
  finished evidence, carrying the arguments' digest and declared scoping
  values only and falling back to the contract's no-digest and empty-scope
  forms when an argument is not plain data (BIT-1006).
- 2026-12-14 - The operational reference now covers the shadow decision-gate
  engine hooks (`[decisions] mode = "shadow"`): size-bounded state
  packets, `pre_turn`/`post_tool` evaluation, fail-open recording, and the
  TypeSafe egress and `TYPESAFE_API_KEY` credential
  (`docs/configuration-and-security.md`, BIT-1013).
- 2026-12-10 - Updated Section 1 to identify ACP permission requests as the
  first runtime producer of `policy_decision` events (BIT-1007).
- 2026-12-10 - Section 1's decision-record runtime status now describes the
  tool-call path's planner as it stands: one planner
  (`tools/decide-tool-call.ts`) reads the session's grant registry once, builds
  the key an approval would store, and reports the pre-approval outcome with the
  contract form of the grant on offer, while `invoke.ts` acts on that plan and
  still resolves an `ask` through the approver, so the answer is what records a
  grant and chooses the final basis. The planner is what a later change records;
  nothing builds a record or writes one yet (BIT-1005).
- 2026-12-08 - Split Section 5 operational reference and Section 12 revision history out of `README.md` into focused guides under `docs/` (`docs/setup-and-runtime.md`, `docs/configuration-and-security.md`, `docs/codex-tool-bridge.md`, `docs/testing-and-gate.md`, `docs/revision-history.md`) and added an Architecture at a glance section to the root README; Section 1 (Decisions) and Section 6 closure-claim markers remain intact in `README.md` (BIT-1049).
