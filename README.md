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
  - the ACP runner (`acp-client.ts`, `acp-session-map.ts`,
    `external-agent-runtime.ts`, `codex-runner-bin.ts`, which writes the
    Codex runner's private `node`, `npm` and `npx` shims,
    `acp-fixture-command.ts`, which builds
    the fixture agent's command, `acp-child-io.ts`, its bounded child
    stderr capture and settle wait, `acp-adapter-package.ts`, which
    finds the pinned Codex adapter in the npm workspace install,
    `acp-tool-evidence.ts`, which captures each ACP tool call from the
    update stream, `acp-tool-evidence-record.ts`, which judges each
    captured call recorded, partial or rejected, and
    `acp-history-bounds.ts`, the bounds and credential-shape checks that
    tool evidence and transcript reconstruction share), whose move is
    deferred;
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
branch. Branch creation, push, PR, review and merge stay operator ceremony
outside the tool. Workbench-on-Workbench code changes are the first kind of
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
  configured MCP write tools may declare their own.
- **Decision records.** Every permission decision, whichever path makes it, is
  written as one `policy_decision` event: what was asked, what decided it,
  whether the operator was asked and what they answered. A model's judgment may
  add a prompt; it never removes one.
  _Runtime status: the decision contract is adopted but not implemented in
  full. `dispatch/send` already scopes grants by `child`. The schema has the
  `policy_decision` event type, the store has its builder, and
  `tools/policy-decision.ts` projects a finished record onto its columns,
  `content` included; no path builds a record or writes one yet. The 16 KiB
  limit on that `content` is the projection's, not the column's: the helper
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

### Prerequisites

- [Node.js](https://nodejs.org) 26 with its bundled npm. The runtime, the
  `dyfj` CLI, the tests and the gate run on it, `npm ci` at the repository
  root installs the dependencies, and the launcher refuses any other major
  version. `.node-version` holds the exact release CI installs (26.11.1)
- [Dolt](https://docs.dolthub.com/introduction/installation)
- [oMLX](https://github.com/jundot/omlx) for the local default model on Apple
  Silicon; [llama.cpp](https://github.com/ggml-org/llama.cpp)'s `llama-server`,
  [Ollama](https://ollama.com), and
  [MLX-LM](https://github.com/ml-explore/mlx-lm) remain supported local
  providers (insert an explicit row into `models` to select one with
  `--model` or `[companion] default_model`)
- _(Optional, for `core/`)_ [`rustup`](https://rustup.rs/) - the toolchain pin
  in `core/rust-toolchain.toml` will install the right Rust automatically when
  you `cargo build` there.

### Set up the prototype

```sh
git clone https://github.com/bitspace-ai/dyfj
cd dyfj
npm ci
cd prototype
cp .env.example .env
git config core.hooksPath .githooks
```

The repository root is one npm workspace: the root `package.json` holds the
tooling devDependencies (`typescript`, `@types/node` and `acorn`) and names `prototype`
as its member, whose `package.json` holds the runtime dependencies. `npm ci`
at the repository root installs both into the root `node_modules`, exactly as
the committed root `package-lock.json` records it. npm is the only resolver of
npm packages. The root
`.npmrc` keeps installs to exact versions, turns install scripts off and holds
back any release younger than three days; npm reads it for the whole
workspace and ignores an `.npmrc` inside a member. After any pull or merge
that changes `package-lock.json`, run `npm ci` at the repository root again,
in every checkout. That includes the checkout a `dyfj` on your `PATH` runs
from. The gate fails until you do (see the npm install precondition below).
Before it starts the client or the runtime, the `dyfj` launcher checks that
each package under `dependencies` in `prototype/package.json` has a readable
installed manifest, at the pinned version when the pin is an exact `x.y.z`.
Otherwise it names the first missing or mismatched package and says to run
`npm ci` there, instead of letting Node fail with `ERR_MODULE_NOT_FOUND`. It
checks those direct dependencies only, not that `node_modules` matches
`package-lock.json`.

The last line enables the repository's git hooks. `commit-msg` and `pre-push`
keep AI-tool attribution out of history (see `AGENTS.md`, Documentation
Discipline): `commit-msg` refuses a commit authored or committed under an AI
tool's identity and strips tool-attribution trailers from its message, and
`pre-push` refuses to publish commits that still carry either. `pre-commit`
keeps work off `main`: a commit made directly on `main` is refused, because
work lands on a branch and reaches `main` by merge
([`docs/agents/rooms.md`](docs/agents/rooms.md)). Feature branches, a linked
worktree's session branch and a detached `HEAD` are unaffected, since only the
branch name `main` matches. For a deliberate commit on `main`, set
`DYFJ_ALLOW_MAIN_COMMIT=1` in the environment of that commit.

`dyfj` (the launcher, below) runs the Workbench. The diagnostics, the event
check, the smoke example, the Codex login and the memory-recall fixture are npm
scripts in `prototype/package.json` (`npm run` lists them). The gate is the
root `npm test` and `npm run test:fast`. The schema tooling is root npm
scripts: `npm run validate-schema`, `npm run schema:equivalence`,
`npm run schema:codegen` and `npm run test:schema`. The prototype's test
entry points are npm scripts too: `npm run test:file -- <path>...` runs named
unit test files, and `npm run test:golden` runs the golden suite.

Edit `.env` for your local config. The prototype reads Dolt connection settings
from environment variables; for the default local SQL server, export:

```sh
export DOLT_HOST=127.0.0.1
export DOLT_PORT=3306
export DOLT_USER=dyfj_runtime
export DOLT_PASSWORD=<your-local-dolt-password>
export DOLT_DATABASE=dolt
```

Run the Workbench as its own Dolt user, not `root`. A fresh checkout's
`prototype/.env.example` still sets `DOLT_USER=root`, and `dyfj_runtime` does
not exist until you create it. Create the users and their grants first, as
[Dolt users](schema/README.md#dolt-users) describes, then set
`DOLT_USER=dyfj_runtime` in `.env`. Until then, and whenever `DOLT_USER` is
unset, the runtime connects as `root`.

When the store cannot be reached, refuses the login or has no database by the
configured name, the runtime still boots, and a failed turn says why and what
to change: a refused login names the user (and says when `DOLT_USER` was
unset and the runtime fell back to `root`), a server that does not answer
names its `host:port` and says to check `DOLT_HOST` and `DOLT_PORT`, and a
server without the configured database names it and `DOLT_DATABASE`. `dyfj
status` reports the same three cases from one `SELECT 1`; it does not check
table grants. A statement refused for want of a grant fails its turn with a
message that names the user and the Dolt users section of
`schema/README.md`; a boot whose user cannot see a canonical table still
fails, and names the tables. A turn whose model is missing
only because the catalog could not be loaded reports the store's failure, not
a missing model.

The local default is Qwen3 Coder 30B-A3B 8-bit served by
[oMLX](https://github.com/jundot/omlx), catalog slug
`mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit`, the first active Tier 0 row
in the registry's local preference order. The catalog row targets oMLX's
default loopback endpoint (`http://localhost:8000/v1`) and the `--`-separated
model ID and 262,144-token context window observed from oMLX's `/v1/models`
endpoint when `mlx-community/Qwen3-Coder-30B-A3B-Instruct-8bit` is downloaded
(exact endpoint and model ID depend on your oMLX server configuration and
installed model), with an 8,192-token max output budget.

The previous llama.cpp default (`llama-cpp/qwen3.6-35b-a3b`), DeepSeek
llama.cpp row, Ollama rows, and MLX-LM Server rows are not shipped in the
default catalog, so this is the only local default. `llama-cpp`
(`http://localhost:8080/v1`), `ollama` (`http://localhost:11434/v1`), and
`mlx-lm` (`http://127.0.0.1:18080/v1`) remain supported local providers in the
OpenAI-compatible adapter and static loopback egress allowlist (including for
Linux and non-Apple-Silicon hosts): insert a row into `models` and select it
with `--model`, set `[companion] default_model` in `~/.dyfj/config.toml`, or
mark the oMLX row `active = FALSE` in `models` so your Tier 0 row becomes the
bare-turn fallback.

Workbench also carries a built-in row for the local default above and adds it
when the catalog has no row for it. A catalog row set inactive stays out of
routing and the model picker; the built-in row does not replace it. Existing
databases should apply `schema/migrations/032_models_omlx_local_default.sql`
when upgrading so any prior `active = FALSE` on `llama-cpp/qwen3.6-35b-a3b`
transfers to the oMLX row.

Agent-tool turns default to a soft limit of 32 steps. Every entrypoint accepts
`DYFJ_MAX_TOOL_STEPS`; the UDS engine also loads
`[agent].max_tool_steps` from `~/.dyfj/config.toml`. Values are integers from 1
through 256, and the environment value takes precedence for the engine.

That number is a soft limit, not a hard ceiling. After each tool step the turn
weighs the step against its progress and its spend (`step-budget.ts`). A step
that made forward progress — a call it had not already made this turn that did
not fail, or a successful write or edit — lets the turn extend its limit by half
the soft limit, once it has reached that limit, never past the ceiling in
`[agent].max_tool_steps_ceiling` (`DYFJ_MAX_TOOL_STEPS_CEILING`, default 128). A
step that made no progress extends nothing: it counts toward a stall streak, and
two in a row stop the turn there instead of burning the rest of its budget. At
the current limit a single unproductive step ends the turn too, because there is
no chunk left to spend on the next one. A turn whose turn or runaway spend is
already used stops before extending, because the next call would be refused
anyway. Extension is on by default;
`[agent] step_extension = false` (`DYFJ_STEP_EXTENSION`) restores the fixed
limit exactly: no extension, no `step_budget` event, and the receipt and posture
line it always printed.

The final receipt reports `Tool steps: used/limit` and marks when tool use ended.
Past the soft limit it also names the policy — `(soft N, stopped: stall)` — so a
turn that stopped early is distinguishable from one the model ended itself. The
REPL posture line reads `32 tool steps (ceiling 128, extends on progress)`, and
each decision is a durable `step_budget` event (soft limit, ceiling, effective
limit, step, whether that step was productive, and the decision) so thresholds
can be tuned from real turn telemetry later.

At the limit, the runtime makes a call that offers no tools and asks the model
for a handoff: what is done, what is next, and any uncommitted state. If that call
fails or a budget gate stops it, the turn ends on a runtime notice of its last
tool calls instead. A session sets its own limit with `--tool-steps N` or
`/steps N`, up to the ceiling in `[agent].max_tool_steps_ceiling`
(`DYFJ_MAX_TOOL_STEPS_CEILING`, default 128); the runtime refuses a value above
it. An explicit `--tool-steps N` or `/steps N` is a hard cap: the operator named
that number, so the turn stops there whatever its progress, and the posture line
reads `N tool steps (ceiling M, hard cap)`. Progress-based extension applies to
the configured default only.

The receipt line adds `cached N%` when a provider reports cache traffic: the
share of the turn's input read from the prompt cache. The turn result's
optional `tokens.steps` lists each agent-loop provider call whose usage was
recorded (purpose, fresh input, cache read, cache write, output and cost), and
`/receipt steps` prints one line per listed call of the last turn in both
REPLs. A call that failed before returning usage is not listed.

The REPL's `/friction <sev> [--escaped] <text...>` command posts one numbered
entry to the daily-driver checkpoint through the configured Linear MCP read and
write tools. The narrow UDS `friction/post` method retains their existing
authorization: the read follows configured-external read policy and the comment
write still asks for operator approval. Each posted `Context:` line contains
exactly the model slug, workspace basename, and previous slash command when one
exists; the slash command is capped at 120 characters with a visible `…` marker,
and free-text prompts and absolute workspace paths are never posted. Set
`DYFJ_FRICTION_ISSUE_ID` on the runtime to identify the operator's
friction-checkpoint issue; `/friction` fails at the `configuration` stage when
the variable is unset or blank.

### Hosted inference (paid approval)

With no configured companion default, a bare turn uses the registry's local
default. The operator can instead configure a hosted companion default or select
a hosted model from `dyfj models`. Paid inference requires approval on a
loopback session: use `--approve-paid`, `/model <slug> --approve-paid`, or the
standing `[paid].approve_paid_default` posture. Once approved, ordinary calls
inside the configured spend limits run without another budget prompt and are
receipted with cost and prompt-cache telemetry; crossing a limit requires one
explicit confirmation that names every limit the call crosses.
Non-loopback callers cannot inherit or assert paid approval and fail closed.

A recorded cost is either what the provider billed or a catalog estimate (the
model row's rates times the metered tokens), and the `events.cost_basis` column
says which. OpenRouter is the one provider that reports its charge per call
(`usage.cost`), so an OpenRouter call records the billed amount whenever the
usage that carried it covers everything received. Every other cost, and an
OpenRouter call that was aborted or whose usage does not cover its output, is a
catalog estimate. The budget envelopes count whichever was recorded. The
terminal receipt line marks an estimate with `~` (`~$0.0123`) and leaves a
billed or zero cost plain. The stored receipt labels both bases explicitly:
`Actual cost: ~$0.012346 (catalog estimate)` or `Actual cost: $0.012346
(billed)`; a zero cost carries no label.

OpenRouter serves a model from several upstreams at different prices, so each
OpenRouter request carries the row's input and output prices as
`provider.max_price`. A request runs on an upstream at or below the catalog
price, or not at all: when no upstream qualifies, the turn fails with
`openrouter: no upstream at or below $<in> / $<out> per M for <model>`. A model
that only one upstream serves at its row's price fails while that upstream is
unavailable. `max_price` has no cache-read field, so cache reads are not capped.

An optional `[openrouter]` table pins the upstream and asks for zero-data
retention. Without it, OpenRouter may route successive turns of one conversation
to different upstreams, which destroys prompt-cache locality:

```toml
[openrouter]
# Upstreams to try, in order: a provider name ("Fireworks") or a full
# OpenRouter endpoint slug ("fireworks/fp8") to pin one endpoint.
upstream_order = ["fireworks/fp8"]
# Whether OpenRouter may fall back to an upstream outside upstream_order.
allow_fallbacks = false
# Ask for a zero-data-retention upstream.
zdr = true

# Per-model overrides, keyed by catalog slug. Each field merges over the
# defaults above, field by field.
[openrouter.models."deepseek/deepseek-v4.1-flash-1017"]
upstream_order = ["fireworks/fp8"]
```

Each key is optional, and nothing changes when the table is absent (a request
carries only `max_price`). `upstream_order` holds 1 to 16 entries of at most 64
characters each, from `[A-Za-z0-9 ._/-]`, with no leading or trailing
whitespace, no leading or trailing `/`, no `//`, and no slash-separated segment
that is empty or whitespace alone; an explicitly empty list fails the load.
Setting `allow_fallbacks = false` with no effective `upstream_order` fails the
load, because it would forbid every upstream. Malformed keys fail boot.

A pinned endpoint is the reliable way to keep a cache warm: the provider name
alone still lets OpenRouter choose among that provider's variants.

`[context] compression_trigger_tokens` caps when proactive transcript
compression fires:

```toml
[context]
compression_trigger_tokens = 200000
```

The proactive trigger is half the active model's context window; the ceiling
lowers it (the effective trigger is the smaller of the two), so a 1,048,576-token
model can compress at 200K instead of 524K. Unset leaves the half-window trigger
alone. Accepted values are integers from 4096 through 2,000,000
(`DYFJ_CONTEXT_COMPRESSION_TRIGGER_TOKENS`, which wins over the file). The
comparison is against the transcript's `len / 4` token estimate, whose drift
depends on what the transcript holds: dense code or JSON and omitted tool
schemas push real tokens above the estimate, while replay blocks push the
estimate above the real count. Anchoring the trigger on provider-reported
`tokens_input` is deferred. Compression itself is unchanged: it runs on an
on-machine tier-0 model only, persists `context_compressed` before adopting the
summary, and declines when no local model is routable.

`[context] operator_instructions` points native loopback companion turns at one
operator-owned global instructions markdown file:

```toml
[context]
operator_instructions = "~/path/to/operator-instructions.md"
```

When unset, native companion turns behave unchanged. `DYFJ_OPERATOR_INSTRUCTIONS`
overrides the file layer. Values must be an absolute path or start with `~/`
(expanded against `HOME`), at most 4,096 UTF-8 bytes, naming a file (no trailing
slash), with no control characters and no `.` or `..` segments; malformed values
(including empty strings) fail boot loudly with path-free diagnostics.

On each native loopback companion turn (never on non-loopback turns, and not on
`ask` or `next-work` turns), the loader resolves ancestor symlinks via
`realpath` on the parent directory, verifies the canonical parent is an
account-owned directory without group or other write permissions (`mode & 0o022
=== 0`), checks the target leaf with `lstat` (refusing symlinks and non-regular
files) and opens it with `O_NOFOLLOW` where supported, verifies the opened
handle's `(dev, ino)`, regular-file type, ownership and permissions, and
re-verifies the canonical parent after the read. Files are bounded at 65,536
bytes and 16,000 estimated tokens (`len / 4`) and must be non-empty valid UTF-8;
oversized, shared-writable, non-regular, unreadable, or missing files are
refused fail-closed and degrade safely without failing the turn, logging a
path-free warning. Loaded instructions are injected into the trusted system
prompt under `## Operator Instructions` ahead of untrusted Dolt memories and
workspace `AGENTS.md`, and recorded in receipts and context sources as
`operator instructions <config:context.operator_instructions>` without exposing
the host path. Native shared-skills loading is separate and not part of this
setting.

Each hosted provider reads its key from the process environment and fails closed
when absent — Anthropic (`ANTHROPIC_API_KEY`), OpenAI (`OPENAI_API_KEY`),
OpenRouter (`OPENROUTER_API_KEY`), Google Gemini (`GEMINI_API_KEY`), and xAI
(`XAI_API_KEY`). Each key is sent only to its provider's own https host, with
redirects refused; a catalog row that pairs one of these providers with any
other base URL fails closed before a request is made. The **pointer** mechanism
keeps secret values off the config file: for a declared secret env var you write
a `[secrets.pointers]` _pointer_ (an `op://` ref, etc.), never the value, and it
is resolved at process start.
(The separate `[secrets.env]` map, below, is a plaintext surface for
_non-secret_ resolver env — do not put a credential there.)

**Recommended: declare secret pointers in `~/.dyfj/config.toml`.** With a
`[secrets]` section, `dyfj start` alone yields a fully capable runtime — the
engine resolves each declared pointer at boot by invoking a vendor-neutral
resolver command, so hosted turns work without a separate wrapper:

```toml
[secrets]
# The resolver command is vendor-neutral: `op read` is one choice; any command
# that prints the secret to stdout works. The pointer is passed as the final arg.
# NOTE: this is a trusted executable, not inert data — the engine grants it
# --allow-run and executes it at boot. See the trust-boundary note below.
command = ["op", "read"]
# The command runs with stdin closed (no terminal prompt) and a timeout that
# SIGKILLs the immediate resolver process, so a stalled/locked resolver degrades
# fail-closed rather than hanging (a descendant it spawned may outlive the kill).
# NOTE: closing stdin does not stop a GUI-integrated manager (e.g. the 1Password
# app) from raising a biometric prompt out-of-band — see session-first below.
# Milliseconds; default 10000.
timeout_ms = 10000

# Pointers keyed by the declared secret env var (only secret-pointer keys are accepted).
[secrets.pointers]
ANTHROPIC_API_KEY  = "op://<vault>/<item>/credential"
OPENAI_API_KEY     = "op://<vault>/<item>/credential"
OPENROUTER_API_KEY = "op://<vault>/<item>/credential"
GEMINI_API_KEY     = "op://<vault>/<item>/credential"
XAI_API_KEY        = "op://<vault>/<item>/credential"
# Also resolvable this way: TYPESAFE_API_KEY, DYFJ_MEMORY_MCP_TOKEN, DOLT_PASSWORD.
```

**`config.toml` is a trust boundary.** `[secrets].command` is trusted executable
configuration, not inert data: the launcher grants that binary `--allow-run`,
the runtime's run policy admits it, and the engine runs it automatically at
boot. A shell or interpreter there
(`["bash", "-c", …]`) runs arbitrary code. So protect `~/.dyfj/config.toml` with
the same care as executable policy — restrictive file permissions, no untrusted
writers. Pointer strings are passed to the command as process arguments, so
vault/item identifiers may be visible to local process inspection (`ps`); that's
metadata, not the secret value — prefer opaque vault/item names if that matters
to you.

**The resolver runs in an isolated environment.** It is spawned with a cleared
environment, receiving only a minimal non-secret base (`PATH`, `HOME`, `USER`,
`XDG_RUNTIME_DIR`), plus `[secrets.env]`, plus whatever you name in
`[secrets].inherit_env`. It does **not** inherit the runtime's other secrets —
provider keys, `DOLT_PASSWORD`, the memory token — so trusting a command to
resolve one pointer does not hand it every credential the runtime holds; a
compromised or misconfigured resolver's blast radius is bounded to what you
forward. If your resolver needs a launch-scope secret to authenticate (e.g. a
service-account token exported into the runtime's environment), forward it by
name: `inherit_env = ["OP_SERVICE_ACCOUNT_TOKEN"]` (declared secret env vars and
`PATH`/`HOME`/linker names are rejected there).

Resolution is presence-only: the boot log reports
`secret <NAME>: resolved | already-set | unavailable (<reason>)` and never
echoes a value, a captured output, or the resolver's path. An already-set env
var wins and its pointer is not consulted, so projecting a key ambiently still
works and overrides the pointer. Blast radius follows the session-first order: a
_non-probe_ pointer's failure leaves only its own provider unavailable, whereas
failure of the _session probe_ (the first pending pointer) also skips every
remaining unresolved pointer for that boot (see below). Either way it fails
closed with a clear message at point of use; local-first inference is
unaffected. Pointers resolve only at boot, so fixing the cause afterwards
(unlocking the vault, or correcting the resolver command or pointer) does not
repair a runtime that started degraded: restart it (`dyfj stop`, then start it
again). Until then `runtime/status` lists each failed pointer as
`unavailableSecrets` (the env var, or the `[secrets.named]` name, and the
reason, never a value), and
`dyfj status` and the Rust REPL's startup lines print them with that advice.

The resolver is **session-first**: the first declared pointer is resolved alone
to warm the resolver command's auth session, then — _only if that probe
succeeds_ — the rest resolve concurrently. If the probe fails (timeout, a
declined unlock, or a bad first pointer), the remaining pointers are skipped
fail-closed, bounded by a single timeout. This is a **best-effort** measure, not
a guarantee the generic command protocol can enforce: for a resolver whose auth
caches after the first unlock, it reduces the interactive unlocks toward one
rather than one per pointer; a resolver that re-authenticates per invocation
could still prompt more than once. The hard guarantees are the ones the engine
controls: no unbounded hang, and per-provider fail-closed degradation.

**What "fail-closed on timeout" guarantees — precisely.** It is _result-level_:
on a timeout the engine guarantees the env var is **never set**, so the provider
gets no key and fails closed, and it sends `SIGKILL` to the _immediate_ resolver
process. It does **not** reap the resolver's process _tree_ — the resolver is
not started in a process group of its own — so a resolver configured as a **shell wrapper** can
leave a descendant running past the timeout. That descendant **cannot inject
into the runtime**: the env var is never set, and at the timeout the runtime
closes its own ends of the resolver's stdout and stderr pipes, so it holds no
pipe for the descendant and keeps nothing the descendant writes afterwards. It
could still keep a vault session unlocked. **Prefer a direct-binary resolver** — `op read` is a single process with
no descendant tree; a shell-wrapper resolver is responsible for cleaning up its
own children.

**Unattended deployments.** App-biometric unlock is fine for interactive daily
driving, but a headless surface (a launchd agent, a scheduled runner) must never
block on a GUI unlock. For those, use a non-interactive resolver auth — e.g. a
**1Password service account**. Its _token_ is a secret and must not go in the
config file: export it into the runtime's launch environment (prefer a
**keychain-backed** source; a launchd plist's `EnvironmentVariables` stores it
as **plaintext** in that file, weaker and a deliberate last resort; a
shell-profile export is weaker still) and forward it to the resolver by name
with **`inherit_env = ["OP_SERVICE_ACCOUNT_TOKEN"]`** — the resolver runs with a
cleared environment, so it only receives what you forward. Any _non-secret_
resolver knobs (an account name, a `--flag`, a non-interactive toggle) go in
`[secrets.env]`, a **plaintext** surface (declared secret env vars are rejected
there; keep other credentials out of it too — the engine can't know an arbitrary
name is secret). With a service-account token the resolver authenticates
non-interactively — it never touches the desktop app, so there is no biometric
prompt to raise — and a missing or revoked token fails fast → fail-closed. (The
engine itself only closes stdin and bounds the wait with a timeout; whether an
out-of-band GUI prompt appears, and whether a spawned descendant survives the
kill, depend on the resolver you configure — a non-interactive auth like a
service account is what actually avoids the prompt.)

**Alternative: project the key ambiently at process start**, without a
`[secrets]` section:

```sh
ANTHROPIC_API_KEY="op://<vault>/<item>/credential" \
  op run -- dyfj start
```

### Decision gate (`[decisions]`)

Workbench has a provider-neutral seam for a **decision gate**: a
non-generative decision model that answers typed questions about a bounded state
packet with calibrated numbers, rather than generating text
(`prototype/src/contract/decision.ts`). A question is a `predicate` (a
probability that a statement holds), a `choice` (one of named alternatives with
per-choice probabilities) or a `score` (a position on a rubric, fractional
positions allowed). Answer payloads are intended to contain criteria keys and
numbers; the types do not enforce those value constraints. Provider-reported
`confidence` is for observability only; callers must not use it to gate a
decision. Nothing evaluates a question today.

`prototype/src/config/decisions-config.ts` parses the section:

```toml
[decisions]
# "off" (default) | "shadow". Neither mode changes what the runtime does yet.
mode = "shadow"
# The only backend the table accepts today.
provider = "typesafe-jev"
# Model identifier passed to the backend. Default "jev-latest".
model = "jev-latest"
# Per-call timeout in milliseconds, an integer from 250 through 10000.
timeout_ms = 3000
# UTF-8 byte ceiling for the state packet, an integer from 1024 through 32768.
max_state_bytes = 16384
# Hook points the gate is asked at, from "pre_turn" and "post_tool". At most
# two entries, counted before duplicates collapse.
hooks = ["pre_turn", "post_tool"]
```

An absent `[decisions]` table leaves the setting null. This surface initiates
no decision evaluations or agent-routing changes. The new static provider host
and environment grants apply regardless of table presence or mode. Every key
is optional within a present table. An unknown key, a mode
outside `off` and `shadow`, an unsupported provider, an empty or over-long
model, a `timeout_ms` or `max_state_bytes` outside its range, or a hook name
that is not `pre_turn` or `post_tool` fails the config load loudly. A non-table
value, including a TOML date/time scalar, also fails the load. `hooks`
accepts at most two input entries, and that bound is applied before duplicates
collapse: `["post_tool", "post_tool"]` loads and collapses to one hook, while a
list of three entries fails the load even if two of them repeat. A hook repeated
within the bound collapses to one, and the returned hooks use the contract's
fixed order (`pre_turn`, then `post_tool`) whatever order the file lists.

The section is still configuration only: parsing it builds no gate, makes no
call and records no event. The adapter below exists and is tested against
scripted transport; the `decision_evaluated` event and the engine hooks land in
later changes.

The backend's credential is a declared secret pointer, `TYPESAFE_API_KEY`
(`CONFIG_SCHEMA` in `prototype/src/config/schema.ts`). A `[secrets.pointers]`
entry stores a pointer resolved at boot; startup environment values can also
supply plaintext. The `[decisions]` table has no credential-value field. `api.typesafe.ai:443` is a static `provider`
entry in the runtime's shared network policy (`prototype/src/config/runtime-policy.ts`,
`RUNTIME_NET_GRANT_TABLE`) - the same allowlist that already carries the other
provider hosts. The grant is additive and policy-wide: it adds one host to the
set the runtime may reach, and it creates no per-provider or per-feature
endpoint boundary. The adapter below is what sends to that host, and to no
other.

Whether the backend retains what it receives is a matter of that service's own
data-retention terms, which are not configured here either.

#### TypeSafe Jev adapter

`prototype/src/providers/decisions/` holds the one backend behind that contract.
`createTypeSafeJevGate(config, io)` returns a `DecisionGate` that sends the
state packet and the typed questions to TypeSafe's System One endpoint and maps
the answers back. It sits under L2 `providers/` because it is a provider
adapter, not a new layer.

Egress is pinned in code, not configuration. The endpoint is a constant,
`POST https://api.typesafe.ai/v1/systemone`, and the factory takes no base URL,
so no table, catalog row or operator key can send a credential or a state packet
anywhere else. The key is read from `TYPESAFE_API_KEY` through the `Env` port
and trimmed - leading and trailing whitespace removed - before use, so a stray
newline or indent from a resolver or `.env` file cannot turn the header into an
invalid value the platform rejects opaquely; when what remains is empty the gate
fails with a typed error naming the variable and sends nothing. Each request
carries `redirect: "error"`, so a redirect is refused rather than followed.

One deadline, `timeout_ms`, bounds the whole call, not just the wait for
response headers: this is a shadow call on a small budget, and a backend that
sends headers and then stalls its body would otherwise park the caller. That
holds for a non-2xx body too: the error body is read first and the deadline and
the caller's signal are checked after it, because the shared error-body reader
reports a cut read as truncation rather than rethrowing the abort. The deadline
is joined to the caller's signal, and the join is undone when the call settles:
a caller signal is one object for a whole turn or session, so a listener left
behind would accumulate on it once per evaluation and hold each settled call's
controller alive.

A caller abort settles as the shared `ProviderRequestAbortedError` wherever it
lands - before the call, while the headers are pending, after them, or during
the body read - and a deadline that fires settles as the shared
`ProviderUnreachableError` with reason `timeout`. One cause, one class:
`ProviderRequestAbortedError` is an `Error` carrying the caller's own reason as
its cause, not a `DomainError`, and every other failure below is a
`DomainError`.

The two response paths read their bodies differently, and the difference is the
point. A 2xx body is a JSON document that has to parse, so it is read to a
256 KiB cap and refused one byte past it rather than truncated: a cut document
cannot be parsed, and a truncated one read as a short one would be worse. A
non-2xx body is diagnostic text the shared classifier matches and never relays,
so it goes through the shared truncating reader, which keeps its own bound and
reports a cut read as truncation. A body read that fails on the way - a reset
mid-stream, a broken stream - is classified by the same shared helper the model
adapters use, not as this backend's shape failure.

Request mapping is direct: a `predicate` question becomes a wire `noul`
question, a `choice` a wire `choice`, a `score` a wire `score`, and the `state`
packet goes as the wire `state`. A predicate's `criteria` stays optional.

A question the wire cannot carry is refused before the request body exists, as
the typed request error rather than the response one, because the fault is the
caller's input and not the backend's answer: a `choice` whose `criteria` names
no alternative (the answer names one of those keys and reports a probability
for each, so an empty map leaves nothing to answer), a `score` whose rubric
names no level (a score is a position through `criteria.length - 1`, so an
empty rubric leaves no position to report), and a `score` rubric that repeats a
level. A request that asks no question at all is refused the same way: the
questions map is the whole content of a paid call. One bad question refuses the
whole request, so nothing is paid for it. Each message names the condition and
quotes no caller-supplied text, and a one-alternative `choice` or a one-level
rubric is valid input that is sent.

The questions and answers maps are built from own keys, so a question keyed
`"__proto__"` - an own property of a `JSON.parse` result - travels as an entry
rather than replacing the map's prototype and disappearing from the wire body.

Response validation is strict, and every failure is a typed error whose message
names the condition and carries no part of the body:

- every requested key must be answered, with the wire type its question asked
  for;
- a `noul` answer's `noul` must be a finite number in `[0, 1]`, and maps to a
  contract `predicate` answer's `probability`;
- a `choice` answer's `choice` must be one of the requested criteria keys, and
  its `probabilities` must cover exactly those keys, each in `[0, 1]`;
- a `score` must be a finite number from `0` through `criteria.length - 1`,
  0-indexed over the rubric, fractional values included: a five-level rubric
  accepts `1.43` and `2.67` and refuses `-0.1` and `4.1`;
- a `score` answer's optional `probabilities` map, when present, must be keyed
  by the rubric level's decimal 0-based index (`"0"` through
  `String(criteria.length - 1)`) and must report every level, zero-probability
  ones included; a missing level, a non-index key or a value outside `[0, 1]`
  is refused. An absent map stays absent, which is not the same answer as a map
  of zeros.

A refusal names the offending value by position, never by a caller-supplied
criteria key: `a choice probability at position 0`, not
`probabilities.<the caller's key>`. A key is arbitrary caller text, and this
adapter's messages are treated as safe by construction wherever they cross the
wire.

The wire keys a score answer's per-level `probabilities` by rubric index and
echoes the same index-to-label mapping in `legend`, and the contract keys
`score.probabilities` the same way, so that map carries through unchanged
without a name mapping. An answer that carries none leaves the field absent.
The score and the reported `confidence` are carried, and `confidence` stays
observability only, as the contract requires. A score question's rubric levels
must be distinct: two indices naming the same level would leave a caller that
maps indices back to labels with a collision, and the adapter does not spend a
call to find that out.

The response's `model` identifier is carried only when it is at most 256
characters and shaped like a model name: a letter or digit first, then letters,
digits and `-`, `_`, `.`, `:`, `/`, `+`. The 256 characters are the bound the
configuration already places on a configured identifier. Anything else,
including whitespace, a control character or markup, leaves the configured
identifier in place; the identifier is not matched against the request or the
catalog, only checked for shape and length. It reaches an evaluation and, once
one is recorded, an event row, so a hostile response must not be able to put its
own text there.

Usage preserves the backend's reported output tokens even though output is
billed at $0.00, and computes `costUsd` from input tokens at $0.042 per
million. A reported count must be a non-negative safe integer within
`JEV_MAX_REPORTED_TOKENS`, which is `2^32 - 1`: the ceiling the canonical
schema's `INT UNSIGNED` token columns carry, so a count accepted here fits the
column a recorded evaluation would write it to. An absent, fractional,
negative, unrepresentable or over-ceiling count reads as zero rather than
failing the evaluation or reaching `costUsd` as a figure no arithmetic on it can
be trusted for. A response that names no usable model leaves the configured
identifier in place.

Failures are classified as the model adapters classify them: authentication,
rate limited, redirected, unreachable (this call's deadline included), and an
unclassified non-2xx reported by its status code and the size of the body it
read. Alongside those are the shape failure only this backend produces and the
request the adapter refuses to send. All of these are `DomainError`s, so a
shadow caller can record a class and continue instead of relaying a foreign
message; a caller's own cancellation is the exception above.

Nothing constructs a gate yet. The `[decisions]` table stays configuration
only, no engine hook calls a gate, and no `decision_evaluated` event is written;
that wiring and its shadow-mode recording are later changes.

The adapter's tests run against the scripted `HttpTransport` fake, `MapEnv` and
`ManualClock`, and never reach the network. The response fixtures carry one
observed response - a live call with synthetic text made by the maintainer,
against the same synthetic state and questions the test sends - and every field
name in them is one that response carried: a per-key `answers` map typed
`noul` / `choice` / `score`, `confidence` on the choice and score answers, by
level index a `legend` and per-level `probabilities` on the score answer, and
`usage.input_tokens` / `usage.output_tokens`. The backend reported itself as
`jev-1.14.0`; the configured identifier stays `jev-latest`, which is what a
response naming no model leaves in place.

### Egress, spawn and environment limits

The runtime's network, process and environment limits are enforced by the
product at its own seams. One
policy (`prototype/src/config/runtime-policy.ts`) holds the static lists and
composes the operator's entries from `config.toml` and the environment: the
`[[mcp.servers]]` hosts, `DYFJ_MEMORY_MCP_URL`, `[network] allow`, the system
nameservers, the Dolt endpoint, `DYFJ_NODE_PATH` and `[secrets].command`.
Its static net and run entries are tagged tables, each entry with the role it
is granted for. The same composition also builds an effective role policy
(`prototype/src/config/effective-policy*.ts`): a versioned, frozen description
with a digest, a check that a session stays inside its run envelope, and pure
Kubernetes and Linux compilers for its filesystem, network and process groups
that refuse, listing every offender, the unsupported conditions they check.
Natively, nothing reads or enforces the effective policy yet. The one place it
is enforced is the opt-in contained Linux target described below.
`dyfj start` builds the runtime's environment from that policy, and the engine
composes the same policy at boot and checks it in code:

- **HTTP.** Every request goes through one guarded fetch: provider calls,
  external MCP discovery and calls (through the MCP SDK's `fetch` option),
  memory recall and the web tools' direct document fetch. A request whose
  `host:port` is not in the policy is refused before it is sent, and each
  redirect hop is checked again. The refusal names only the `host:port`:
  `network egress to "127.0.0.1:1234" refused: the host is not in the
  runtime's network policy. To allow it, add it to [network] allow in
  ~/.dyfj/config.toml …`.
- **Dolt.** The database pool refuses any host or port other than the
  configured `DOLT_HOST` and `DOLT_PORT`, and that endpoint is also a network
  policy entry, so a non-default endpoint is granted to the runtime as well.
  The control socket is the configured path.
- **Processes.** Every child process goes through one guarded spawn: the
  `bash` and `git` tools and their `/bin/kill` stopper, the secrets resolver,
  the ACP agent with its signaler and process-group probe, and the CLI's start
  of the runtime. A binary outside the run list is refused before anything
  starts. A command matches an entry exactly, or is the same file once both
  are resolved (an absolute path through `realpath`, a bare name through PATH);
  a relative path such as `./tool` is always refused.
- **Environment.** `dyfj start` starts the runtime with an explicit
  environment: exactly the policy's names (the profile's list plus
  `[secrets].inherit_env`), the runtime-platform variables `TMPDIR`, `TMP`
  and `TEMP`, and `DYFJ_SOCKET` set to the socket the client resolved.
  Nothing else is inherited. The launcher reads
  `prototype/.env` itself, filling only names the ambient environment leaves
  unset, and starts the runtime without `--env-file`, so a `.env` name outside
  the policy never reaches it. To build that environment, the CLI may read
  every variable in its own environment.

**The runtime runs as plain `node`, without Node's permission model.** These
seams are the limits that matter, and Node's `--permission` cannot take their
place: it grants network, child-process and worker access only whole, with no
host, binary or variable list, and the runtime needs all three. And Node
writes a process's permission flags into the `NODE_OPTIONS` of every process
it starts, through `bash` too, with no way for the caller to opt out, so a
sandboxed runtime would sandbox every Node descendant: the ACP fixture and
Codex agents, and any `node` or `npm` a tool runs in the operator's workspace,
which could then load no native addon. For the same reason `dyfj start` and
autostart's background start run the client as plain `node`. The client's
other routes (the REPL, `exec`, `status`, the launcher's parse check and
probe) start no process and run under
`node --permission --allow-fs-read=* --allow-net`: they read their sources,
`.env` and config.toml, connect to the control socket, and write nothing.

**Accepted risks.** The seams govern the product's own calls. A compromised
dependency could open its own connection, start its own process, or read and
write files, and the web tools' DNS preflight queries the nameservers in
`/etc/resolv.conf` directly, without a guard (those nameservers are policy
entries). The planned follow-up for all of these is an OS-level sandbox that
scopes the runtime's own process (its network, processes and files) without
reaching into the Node processes it starts.

**Tool sandbox (`srt`).** On macOS (Seatbelt) and Linux (`bubblewrap` with
seccomp), Workbench wraps `bash`, `git`, and file-write calls through
Anthropic's `@anthropic-ai/sandbox-runtime` (`srt`), scoped to the session's
launch workspace root (`--workspace <path>`). Dispatched child sessions can
target a linked worktree only when `[dispatch] roots` in `~/.dyfj/config.toml`
includes the directory containing those worktrees. Writes stay inside the
workspace, `srt`'s scratch directory, and `~/.npm/_logs`, with credential paths
and `~/.dyfj` read-denied and GitHub domains always network-denied:

- **Main checkout (`gitDir === commonDir`):**
  - On **macOS (Seatbelt)**, sandboxed `git add` and `git commit` work out of
    the box (through native `git`, the Codex-bridged `git` tool, and sandboxed
    `bash`) while keeping host-execution, pointer, and shared-integrity paths
    under `.git` write-denied (with Seatbelt move-blocking): `.git/config`,
    `.git/config.worktree`, `.git/commondir`, `.git/gitdir`, `.git/hooks`,
    `.git/info`, `.git/objects/pack`, `.git/objects/info`, `.git/packed-refs`,
    `.git/shallow`, `.git/worktrees`, `.git/refs/remotes`, `.git/refs/tags`,
    and `.git/refs/replace`. _Stated residuals:_ because `srt`'s `denyWrite`
    overrides `allowWrite`, a main checkout cannot deny `.git/refs/heads` while
    allowing only the checked-out branch, so a sandboxed command in a macOS
    main checkout can modify other local branch refs under `.git/refs/heads/*`
    and `HEAD`; it can also write `.git/refs/notes/*`, and in repositories
    using `extensions.refStorage=reftable` (where refs live under
    `.git/reftable/`), the `refs/remotes`, `refs/tags`, and `refs/replace` path
    denies do not apply.
  - On **Linux (`bubblewrap`)**, the entire `.git` directory stays write-denied
    in a main checkout (read-only `git status`, `diff`, and `log` work, while
    sandboxed `git add` and `git commit` fail closed with a clear message):
    `bwrap` blocks absent `denyWrite` targets via placeholder bind mounts that
    break `git`'s own reads of `.git/commondir` and absent `.git/packed-refs`.
- **Linked worktree (`gitDir !== commonDir`):** automatically receives tighter
  isolation - writes are granted only to the worktree's own metadata, loose
  objects in the shared object store, and the single checked-out branch's ref,
  lock file, and reflog, while other branches, other worktrees, and the shared
  config/hooks/info and pointer files stay write-denied.
- **Publish layout check:** `publish` verifies that the layout is a trusted
  linked worktree or main checkout whose shared `config`, `config.worktree`,
  `hooks`, and `info`, as well as `commondir` and `gitdir` under the
  checkout's git directory, are write-denied (satisfied by both the macOS
  targeted deny list and Linux whole-`.git` denial) and whose shared config
  carries no `include` or `includeIf`.

**The contained Linux target (opt-in, attended).** An OrbStack isolated
machine (`prototype/sandbox/linux/`) enforces the effective policy below the
seams. There is no Mac file sharing, SSH agent forwarding or Mac-command
integration. The runtime, the executor and the agent CLIs each run as their own
uid in a bubblewrap sandbox, with a Landlock floor and a per-uid firewall
compiled from the policy. The policy's filesystem, network and process
groups are enforced, with two exceptions:
- **Git metadata:** the plan refuses git-metadata protection rather than drop
  it, and the target's envelopes do not ask for it.
- **The executable list:** only the runtime's list is enforced, and only for
  direct `execve`. The executor and the CLIs execute from their roots by
  design, recorded as execute scope `roots`. The
`dyfj-sandbox` launcher (`core/dyfj-sandbox`) starts the runtime and sets
`DYFJ_EXECUTOR_SOCKET`. With that set, the `bash` and `git` tools hand each
command to a fresh executor sandbox: no network, no secrets,
and writes that persist only in the workspace (besides private scratch). A transport failure is reported, never answered
with a local spawn. Killing the runtime kills its executors. Approval is
unchanged. The residuals are stated in that directory's README:
- every machine shares one VM kernel;
- the Landlock execute floor covers direct `execve` only, so a readable binary
  still runs through the dynamic loader;
- provider egress is filtered by resolved address set rather than hostname, so
  a CDN's neighbours are reachable;
- the CLIs' own shells and model logins stay in the CLI role.

Native runs on the Mac are not contained by it.

**Working in the contained target.** The operator's `dyfj-l8 work <repo>
<branch>` seeds a fresh run from a Mac branch, streamed in as a git bundle
(`sandbox/linux/l8-seed.sh`). It asks whether to grant that run's envelope,
and attaches the Workbench REPL to the run's runtime in the operator's
terminal (`sandbox/linux/l8-work.sh`). `dyfj-l8 export` reads the run's new
commits and applies them to a new local branch on the Mac, with hooks off.
It never pushes. The Mac side of export is `prototype/scripts/sandbox-export.ts`:

```sh
node prototype/scripts/sandbox-export.ts --base <seed commit> --plans /etc/dyfj/l8/runs/<run> --out <file.mbox>
node prototype/scripts/sandbox-export.ts status --plans /etc/dyfj/l8/runs/<run>
```

`--plans` names a work run's plan directory; without it, export reads the
machine's provisioned run. `status` prints the number of uncommitted paths an
export would leave behind. Each run has its own plans and needs its own grant.
The REPL is not sandboxed: it runs as the runtime's uid, outside bubblewrap.
`prototype/sandbox/linux/README.md` has the details and the residuals. The
operator commands themselves live with the operator's private tooling.

**Adding a host: `[network] allow`.** A local model server on a port the
static list does not name (the list covers oMLX on 8000, llama.cpp on 8080,
Ollama on 11434 and MLX-LM on 18080) needs an entry:

```toml
[network]
allow = ["127.0.0.1:1234"]
```

Each entry is exactly `host:port`: the port is required, an IPv6 literal is
bracketed (`[::1]:8080`), and a scheme, path, credentials, wildcard, comma or
whitespace is rejected. Hosts are lowercased and lose a trailing dot. An
invalid entry fails the config load rather than being dropped. Restart the
runtime (`dyfj stop`, then start it again) after changing the list. Only
`config.toml` adds hosts: runtime data such as a model catalog row's
`base_url` never does.

### Configured external MCP tools

The optional [Rex MCP connector](prototype/mcp/rex/README.md) uses this
interface for scoped session inspection and terminal capture.

The daily-driver runtime can expose an exact allowlist of tools from configured
MCP Streamable HTTP servers. This first client surface pins MCP revision
`2026-07-28`; it does not add stdio servers, OAuth, resources, or prompts. Use
HTTPS endpoints. Cleartext HTTP is accepted only for loopback IP literals, and
URL-embedded credentials are refused; `localhost` is not address-pinned and
therefore still requires HTTPS.

Declare a dedicated bearer credential by logical name under `[secrets.named]`.
The resolver returns that credential to an in-memory map; Workbench does not add
it to the runtime environment. The table accepts at most 64 entries; after one
successful session probe, at most eight follower resolver subprocesses run at
once. Then declare the server and each tool by its exact server-reported name:

```toml
[secrets]
command = ["op", "read"]

[secrets.named]
records_mcp = "op://<vault>/<item>/credential"

[[mcp.servers]]
id = "records"
transport = "streamable_http"
url = "https://mcp.example.com/mcp"
minimum_clearance = "loopback"
auth = { type = "bearer", secret = "records_mcp" }
tools = [
  { name = "read_record", effect = "read", approval = "allow" },
  { name = "create_record_comment", effect = "write_external", approval = "ask" },
]
```

The native runner exposes a configured `save_issue` (or legacy `create_issue`)
as the local, create-only `mcp.<server>.create_issue` tool. The binding fixes one team ID and maps exact
model-visible project names to stable project IDs; neither ID is model input:

```toml
[[mcp.servers]]
id = "linear"
transport = "streamable_http"
url = "https://mcp.example.com/mcp"
minimum_clearance = "loopback"
auth = { type = "bearer", secret = "linear_mcp" }
tools = [
  { name = "get_issue", effect = "read", approval = "allow" },
  { name = "save_issue", effect = "write_external", approval = "ask" },
]

[mcp.servers.linear_issue_creation]
team_id = "team_stable_id"
projects = { "Synthetic Project" = "project_stable_id" }
```

Both `save_issue` and `create_issue` are reserved across configured MCP servers:
without `linear_issue_creation`, neither is exposed as a generic tool. Configure
exactly one with the binding; neither may be a search/fetch capability. For
`save_issue`, Workbench omits `id` and all update/template fields, selecting the
connector's creation operation. The model cannot supply those fields. A malformed
binding fails configuration, and an upstream
schema that cannot accept `title`, `description`, `team`, `project`, `priority`,
and `relatedTo` with the required types withholds the bounded tool. The creation
projection permits nullable upstream strings by sending only strings, ignores
unselected optional fields, and rejects unsupported constraints on the root or
selected fields. Generic MCP schema handling is unchanged. Boot diagnostics
identify a missing binding, missing discovered tool, or unsupported schema using
fixed reasons without echoing upstream schema content. The local model input
requires `title`, `description`, `project`, and `priority`, with optional
`relatedTo`: titles are 1–200 UTF-16 code units and not whitespace-only,
descriptions are at most 16,000 UTF-16 code units, projects are exact configured
names of 1–200,
priorities are integers 0–4, and `relatedTo` contains at most 10 distinct
uppercase issue identifiers of at most 64 code units. These are Workbench
limits, not claims about Linear's service limits.

Each connector write requires operator approval, including under the operator
permission profile, and the tool is registered only for loopback native-runner
turns. Schema validation runs before approval, with relation count checked before
individual items. Relation distinctness is checked after approval and before any
connector call. Duplicate relations produce a local error without creating an
issue. Workbench injects the configured team and project IDs before the one create
attempt. It does not automatically retry a transport failure. Success requires a
syntactically valid issue identifier plus matching team/project ID evidence in the
connector response. Missing required ID evidence or an invalid issue identifier
makes the outcome indeterminate and requires reconciliation in Linear before
retrying. Malformed or conflicting values in explicit `teamId`, `team_id`,
`projectId`, `project_id`, `team.id`, or `project.id` fields also make the outcome
indeterminate, even when another ID matches. The model receives only the
validated identifier. Durable events keep generic MCP arguments/results redacted
and add only that identifier to the bounded success metadata. This does not add
the tool to bare ACP-backed sessions or add a REPL command or `/idea` workflow.

Start this surface through `dyfj start`; the runtime's network policy admits
the configured hosts. At boot, Workbench discovers the
server tools once and registers only the intersection with the configured
allowlist. A missing credential or failed discovery disables every server that
depends on it without disabling unrelated runtime capabilities. The shared
resolver uses its first pending credential as a session probe; if that probe
fails, later credentials are marked unavailable without spawning, so multiple
configured servers may be withheld. Invalid configuration fails boot.

Boot prints one line per server. For a server it reached, it also prints one
warning per configured tool that will not reach the model, naming the tool and
the reason; an unavailable server's line covers all of its tools. `dyfj status` shows the
same lines (`runtime/status` reports them as `externalMcp`):

```text
external MCP linear: configured tool "create_comment" not offered by the server
external MCP linear: configured tool "get_issue" schema rejected: enum of 65 values exceeds 64
external MCP linear: ready (2 tools, 2026-07-28)
external MCP tavily: ready (0 tools + web_search + web_fetch, 2025-11-25)
```

The tool count covers pass-through `mcp.<server>.<tool>` commands; a server
that backs `web_search` or `web_fetch` lists those after it. Each web command
comes from the first server that offers its mapped tool, so a later server's
mapped tool is named as `not used: web_search comes from <server>`. A schema
rejection names the limit or rule it broke, with counts and JSON Schema type
names only, never other upstream schema content. The sanitizer's limits are
64,000 bytes for the whole schema, 12 levels of nesting, 64 properties per
object and 64 values per enum. There is no separate per-string length limit;
the byte limit bounds every string in the schema.

A nullable scalar property is admitted when its schema uses a `type` array
naming one scalar type and `"null"` (`{"type": ["string","null"]}`) and only
supported sibling keywords. It becomes that scalar type plus a `nullable`
flag in the runtime's schema shape. The provider tool projection, the MCP
call's `toolDefinition` and the Workbench bridge's `tools/list` convert the
flag to a standard `type` union. The SDK's cf-worker validator used in schema
comparison tests ignores the internal flag and treats a string property as
string-only. The installed Node MCP client uses input schemas for header
declarations and validates output schemas; it does not validate call arguments
against `toolDefinition.inputSchema`.

Null type arrays over structured types (`object`, `array`) or multiple
non-null types are rejected. A null type array with a sibling `anyOf` is
also rejected, including schemas the previous sanitizer collapsed to string.
Without a null type array, the legacy `anyOf` handling remains: a node with
no supported `type` of its own collapses to `type: "string"`, regardless of
its branches. For example, an `anyOf` of integer and null becomes a string
property. A multi-type array without null also follows that collapse when
it has a sibling `anyOf`; without that sibling, it is rejected.
Inside the runtime, a call may send `null` for a nullable property, and that
null reaches the server as the null the model sent, while every non-null value
is validated against the property's own constraints. A declared `enum` is
exact: an enum that omits null still refuses null even when the property is
nullable.

For this nullable scalar form, discovery preserves `enum` and finite numeric
`minimum` and `maximum` bounds. Other keywords, except the annotations `title`,
`description`, `default`, `examples`, `deprecated`, `readOnly`, `writeOnly` and
`$comment`, cause rejection instead of being dropped. This includes `pattern`
and composition constraints. Annotations are omitted from the runtime shape;
this does not change the existing handling of non-nullable schemas. Output
conversion removes the internal `nullable` keyword for either boolean value.
For command-authored nullable properties with a non-empty `anyOf`, publication
wraps the non-null constraints with a null alternative and keeps any sibling
enum applicable to both alternatives. The property description is retained on
the wrapper.
On nullable properties, conversion omits an empty `anyOf`, which the runtime
ignores, and retains any declared type and enum constraints.

`minimum_clearance = "loopback"` withholds the tools from remote-clearance
turns. `minimum_clearance = "remote"` declares eligibility for both remote and
loopback turns. The current boot integration is the UDS daily-driver runtime. A
read tool can run without a per-call prompt only when its configured approval is
`allow`. Every `write_external` tool must use `ask`, and Workbench still
requires approval when the operator permission profile is active.

Server descriptions and result text are untrusted data. Workbench supplies the
model-facing tool description, caps cumulatively consumed response bodies on a
discovery connection at 4 MiB total and on a tool-call connection at 256 KiB
total before MCP body parsing, retains at most 64 KiB of sanitized discovered
input schema, refuses redirects, and frames returned content as untrusted.
Durable events redact all argument values and the result while retaining bounded
server, tool, revision, and outcome metadata. Use a dedicated, minimally scoped
server credential; the bearer token grants whatever authority the MCP server
assigns to it.

A failed call says why. When the server reports the call failed, the model
gets the server's error text, single-lined, capped at 300 bytes and framed as
untrusted data (for example Linear's `Could not find issue "BIT-99999"`). A
call that throws gets a class line instead of its message: `timed out after
30 s waiting for the server`, `transport error (ECONNRESET)`, `MCP client error
(<SDK code>)`, `MCP protocol error (<code>)`, `network egress refused`, or
`response exceeded the 256 KiB limit`. The operator sees a shorter line, live,
on the REPL's `✗` line. A server's error text is shown there and never
recorded: the runtime log (`[tool-failed] <tool> (<ms> ms): <reason>`), the
failed call's durable event and the stored receipt record `upstream error
(server text not recorded)` instead, because a server can quote an excerpt of
an argument that no check would recognise. A class line for a call that threw
quotes nothing, and is shown and recorded alike. On the live line, when the
server's text echoes any argument value it is withheld too, naming only the
top-level arguments the tool's schema declares (`an argument` otherwise):
`upstream error (text withheld: it echoes argument issueId)`. Otherwise the
line is the text with credential-shaped text scrubbed, single-lined and capped
at 160 bytes. The check reads the first 640 characters, more than the line can
show. It counts a string of eight or more characters anywhere, a shorter
string or a number where it stands as a whole token (bounded by characters
that are not letters or digits), and a cut-off start of a value, three or more
characters long, at the end of those 640 characters; booleans and null never
count. An excerpt or a reformatted argument is not detected, which is why the
live line is all that shows the text. The walk over the arguments is bounded (8
levels, 256 string or number values, and one 1,024-step budget for nodes
visited and keys taken from `for…in`; per-key work in our code stops at the
budget, the engine's own key enumeration for `for…in` is not bounded by it);
past those limits the live line is withheld (`upstream error (text withheld:
arguments too large to check)`). No argument or result payload is logged.

A configured server can also back the native runner's `web_search` and
`web_fetch` tools. Name the upstream tools under `capabilities`; each named tool
must also appear in the server's `tools` allowlist, and at least one of the two
keys is required:

```toml
[[mcp.servers]]
id = "web"
transport = "streamable_http"
url = "https://mcp.example.com/mcp"
auth = { type = "bearer", secret = "web_mcp" }
tools = [
  { name = "search", effect = "read", approval = "allow" },
  { name = "fetch", effect = "read", approval = "allow" },
]
capabilities = { search_tool = "search", fetch_tool = "fetch" }
```

The first ready server that declares a discovered search tool supplies
`web_search`, and likewise for `web_fetch`. `web_search` takes a query and an
optional limit (1–10, default 5) and returns bounded snippets, each with a
source ID (`s1`, `s2`, …) when it carries a URL. `web_fetch` takes either an
HTTPS URL or a source ID from the current turn's latest search, refuses any
target it cannot verify as public, and passes the canonical URL to the upstream
fetch tool. A hostname passes only when its A and AAAA lookups both answer
(either may have no records), together they return at least one address, and
none of those is private, loopback or internal; a public IP literal needs no
lookup. The runtime's network policy holds the nameservers in
`/etc/resolv.conf` for these lookups. Per turn, at most 3 searches and 5 fetches run, returned text is capped at 40,000 characters
per fetch and 100,000 per turn, and results are framed as untrusted external
data.

Which models exist, what they cost, and which tier they sit in is registry data,
not code - see the current catalog in `schema/catalog/001_models.sql`. Catalog
pricing and availability rows are operator-curated seed values, not
authoritative provider price sheets. Historical catalog changes are preserved
under `schema/history/`. Repricing or adding a model is a Dolt commit.

### Initialize Dolt and apply the schema

From the repo root:

```sh
mkdir -p data/dolt
cd data/dolt
dolt init
for dir in ../../schema/current ../../schema/catalog; do
    find "$dir" -maxdepth 1 -name '*.sql' | sort | while read -r f; do
        dolt sql < "$f"
    done
done
dolt sql-server --host 127.0.0.1 --port 3306 &
cd ../..
```

The `data/` directory is gitignored. One rule decides what to apply (see
[`schema/README.md`](schema/README.md)):

- **Fresh install:** `schema/current/` then `schema/catalog/`, as above. The
  forward migrations are already folded into that baseline and are never
  applied on top of it.
- **Existing database:** replay forward. A database created before the baseline
  cut has the structure `schema/history/` ends with; apply the files in
  `schema/migrations/` it has not yet applied, in order.

The gate's `schema.equivalence` lane proves both paths end at the same
structure. The engine checks its database at boot: when Dolt is reachable and a
canonical table lacks a column, the runtime refuses to start, names the missing
columns and points at `schema/migrations/`. It has no fallback for an
un-migrated database, including for `events/query` reads `AS OF` a snapshot that
predates a migration.

### Run Workbench

```sh
npm ci
./prototype/scripts/dyfj-launcher.sh
```

The launcher is the daily-driver path: it connects to the local UDS runtime
and opens the streaming REPL, starting a background runtime first when none
answers. It runs the client (`prototype/src/cli/main.ts`) and the runtime
(`prototype/src/server/main.ts`) on the `node` on your `PATH`, which must be
Node 26; with no `node`, or another major version, it stops with a message
saying so. Link it onto your `PATH` as `dyfj` (for example
`ln -s "$PWD/prototype/scripts/dyfj-launcher.sh" ~/.local/bin/dyfj`; the
launcher resolves its own symlink) to use `dyfj` without the path prefix.
Common commands are:

```sh
dyfj exec "Summarize this repository"
dyfj --runner fixture exec "Exercise the local ACP fixture"
dyfj --runner codex-chatgpt exec "Inspect this repository"
dyfj status
dyfj models
dyfj sessions
dyfj sessions show <session> --events
dyfj start   # foreground the runtime; Ctrl-C stops it (a third exits at once)
dyfj stop    # stop the running runtime at the socket
dyfj dev     # work on the harness: reload the runtime and REPL on save
```

`dyfj dev` is `dyfj` for working on DYFJ itself, in one terminal. It builds
the Rust REPL (`cargo build -p dyfj-repl`, a debug build), starts its own
runtime on a dev socket (`--socket`, else `dev.sock` beside the default daily
socket; `DYFJ_SOCKET` is not read) with the real config and the real Dolt, and
runs the REPL in the foreground. It watches `prototype/src` and `core/` and,
300 ms after the last save, restarts the runtime when the server's import
graph reaches a saved module, rebuilds and restarts the REPL in the same
session when a saved file belongs to the REPL's crate, and restarts both
(runtime first) for `contract/` or `transport/`. A reload waits until no turn
is in flight; `/reload` in the REPL forces one. Quitting the REPL stops the
runtime and ends `dyfj dev`. `prototype/README.md` has the details.

#### Working on the harness from inside it

To change DYFJ with DYFJ, run `dyfj dev` from the checkout (`dyfj dev` from
anywhere runs the checkout the launcher lives in). It is a real session: the
real config, Dolt, sessions, memory and tools. Edits the model makes with its
tools are saves like any other, so the runtime or the REPL reloads once the
turn that made them ends, and the REPL resumes the same session.

- **When an edit breaks the runtime.** A runtime that boots on the working
  tree becomes the *last good code*: a copy of `prototype/src` at
  `prototype/.dyfj-dev-last-good/` (gitignored, and outside every gate lane).
  If a later reload's runtime fails to start, `dyfj dev` runs the last good
  code instead, on the same socket, and the REPL resumes on it with
  `dyfj dev: the working tree's runtime failed to start; running the last good
  code (<time>). Fix and save to retry.` Its posture line says the runtime is
  behind the working tree. Each native loopback turn the fallback runs carries the
  failed start's error output from the runtime log as one labelled block of
  local diagnostic output (sanitized, capped at 2 KB, listed under the
  receipt's `Context sources:`), so the model can repair the breakage with its
  own tools. The next save tries the working tree again, and a working tree
  that boots replaces the last good code. External-agent turns (Codex ACP and
  the fixture) do not carry the block, and neither does a turn from any
  transport other than loopback; only native loopback turns do.
- **When it starts but every turn fails.** `/rollback` switches to the last
  good code by hand; `/reload`, or a save, returns to the working tree.
- **Limits.** Only `prototype/src` is copied. A last good copy recorded with
  a different `package-lock.json` hash is not run, and neither is one whose
  files no longer match its record. Installed packages that change without
  the lock file changing are not detected.
  With no usable last good code, a failed reload leaves the REPL waiting for a
  save, and a failed first start ends `dyfj dev`. A last good copy from an
  earlier `dyfj dev` run is used for a failed first start, and the notice says
  it is from an earlier run, with its time.
- **Plain `dyfj` afterwards.** `dyfj dev` builds a debug REPL and runs the
  runtime from source, so plain `dyfj` picks up runtime changes on its next
  start. It runs the release REPL, though: after changing `core/`, rebuild it
  with `cargo build --release -p dyfj-repl` (the launcher prints that command
  when the release binary is older than its sources).

The HTTP peer server is retired. UDS JSON-RPC is the only seam (`dyfj`); a
remote or browser surface returns later as a thin gateway client of that seam.

#### JSON-RPC seam over a Unix domain socket

The workbench speaks a duplex JSON-RPC 2.0 protocol over a Unix domain socket —
the canonical `loopback` transport (no TCP port; gated by filesystem
permissions; full local clearance). It is the seam the terminal clients use. The
bare `dyfj` launcher starts this runtime automatically when needed, and
`dyfj start` runs it in the foreground, on Node. An autostarted runtime stops on
its own 10 s after its last client disconnects, and a client connecting inside
that grace keeps it; a runtime started with `dyfj start` stays up until
`dyfj stop` or Ctrl-C. `dyfj start` holds the terminal until its runtime has
exited and leaves the terminal's modes alone, so Ctrl-C reaches the runtime as
a signal. A second Ctrl-C while the shutdown is pending prints what it is
waiting on; a third exits at once with status 130, without finishing the
cleanup. Each runtime records the code it loaded (git HEAD and a
content hash of `prototype/src`); `dyfj status` and the REPL's posture line say
when it is behind the working tree, and the launcher restarts a stale runtime it
autostarted when nothing else is using it (see `prototype/README.md`):

```sh
dyfj start
```

The socket path resolves from `DYFJ_SOCKET`, else
`$XDG_RUNTIME_DIR/dyfj/workbench.sock`, else `~/.dyfj/run/workbench.sock` (the
parent directory is created mode 0700). A Unix socket path is limited to 103
bytes on macOS and 107 on Linux; the launcher, the runtime and the client each
refuse a longer one with a message that gives its length, the limit and how to
choose another, instead of a bind failure. A runtime that cannot boot (a socket
it cannot bind, an invalid config, or any other `DomainError`) prints one
`dyfj runtime: failed to start: <reason>` line, or `dyfj runtime: config:
<reason>`, and sets a non-zero exit status; an unrecognized failure prints the same line
with only the error's class and size, then its stack trace. When an
autostarted runtime exits before it answers, the launcher stops waiting and
prints that reason (`dyfj: the runtime exited before it answered: ...`) with
the log path. `dyfj start` reports a config file it cannot read the same way
(`config: cannot read config.toml (EISDIR); ...`), and a file it cannot
parse by line and column only (`config: failed to parse config.toml at line
3, column 10; fix the TOML syntax there ...`), without quoting the file.
When the log states no reason, only an error's class and size, the launcher
prints the log's last 20 lines since the autostart instead, with ASCII
control characters other than tab and newline removed. It notices the exit
only for a runtime it spawned itself; otherwise, including while it waits on another invocation's start, it
says `runtime is not answering` once its probes run out, and prints the same
lines. The launcher passes the log's path to both
clients as `DYFJ_RUNTIME_LOG`. When a runtime closes the connection while the
TypeScript client waits on it, the client reports `the runtime at <socket>
closed the connection before it answered: it may have stopped or crashed`,
with what to check; the Rust REPL reports `turn interrupted: the runtime
disconnected before it finished`. The engine-free `dyfj` CLI reaches the
read methods over the socket:

```sh
dyfj models
dyfj sessions
dyfj sessions show <session> --events [--json]
```

`dyfj models` includes the native request's default `output-cap` and
`reasoning` effort when set. Hosted reasoning-capable rows default to 32,768
total output tokens, bounded by the catalog limit, with low effort where
supported. OpenAI's `(tools=none)` annotation shows its tool-call exception.
Effort does not guarantee answer tokens. See the prototype's
[reasoning and output caps](prototype/README.md#reasoning-and-output-caps)
for provider parameters and the catalog migration. `models/list` exposes
these as `defaultOutputTokens`, `reasoningEffort`, `toolReasoningEffort`, and
`reasoningEfforts` (the levels the row accepts; absent when it takes none).

`dyfj sessions show <session> --events` (accepting either the bare 26-character
session id or the `workbench-<id>` slug from `dyfj sessions`) reads the
session's persisted events through `events/query` over the Unix socket (up to
1,000 events, flagging `truncated` when that limit is reached) and projects the
returned events into ordered turns and tool events, for both external-agent and
native turns. For each turn it prints first-line previews of the turn's first
recorded `session_start` content and last recorded `agent_response` or
`model_response` content as persisted (sliced to 1,024 characters before
cutting at the first CR or LF, turning tabs into spaces, stripping other
C0/DEL/C1 control characters, scrubbing credential-shaped text, and clipping to
200 UTF-8 bytes including any trailing ellipsis) and a reconstructed
tool-evidence summary line (sharing the receipt formatter for non-unavailable
ACP turns); for each tool event it checks that `toolHistoryValid` is not
`false` and that non-empty string `toolName` and `toolCallId`, plain-object
`toolArguments`, string `toolResult`, and boolean `toolIsError` are present
(including on `acp.history_unavailable` gap rows, rejecting rows that fail that
check as `malformed`) and prints the outcome (`recorded`, `partial`,
`rejected`, or `unavailable`), tool name, and, when supplied by the projection,
kind, title, status, gap reason code, and the checked input preview bounded to
240 UTF-8 bytes (including any trailing ellipsis; 272 characters and 64 steps
are traversal thresholds after which the walk stops reading further array
elements, object property values, or child objects, while JSON string escaping
on a kept slice can briefly exceed 272 characters before control-character
stripping and 240-byte clipping, and V8's `for...in` still lists a visited
object's own keys up front, bounded on the wire by the UDS transport's 16 MiB
frame limit and for ACP records by the 4 KiB / 64-node history argument bound).
Values rejected by the credential-shape or size checks at capture/record time
are not
persisted and stay absent on readback, where the gap's reason code is shown
instead. `--json` prints the same readback structure as JSON (or `{"error": ...}`
with exit status 1 when the session has no recorded events or the runtime is
unreachable).

The seam exposes read methods for `runtime/liveness`, `runtime/status`,
`surface/snapshot`, `models/list`, `sessions/list`, `sessions/inspect`,
`events/query`, `ideas/list`, `ideas/get`, `packets/list`, `packets/get`,
`tools/list`, `tools/inspect`, and `workers/list` (`models/list` adds `catalogUnavailable`, the
catalog loader's summarized failure, when it can list only the built-in local
models; `dyfj models` and the Rust REPL print it); `runtime/stop`, which shuts the runtime down
for `dyfj stop`; the narrow operator-approved `friction/post` method;
`ideas/mark` and `packets/draft`; `approvals/pending` and `approvals/answer`,
which list and answer the approval requests a runtime-started (headless) turn
has parked for its session (a `turn` naming a session with one waiting, or
with a headless turn running, is refused, so text cannot answer it; the Rust REPL asks them on `--session`
attach and before each message on that session). When `[dispatch]`
(`max_children`, `max_wait_seconds`, `roots`) is configured in
`~/.dyfj/config.toml`, a loopback session at dispatch depth `0` on the native
or Codex route also gets
four coordinator tools - `dispatch/start`, `dispatch/wait`, `dispatch/read`, and
`dispatch/send` - that start and follow up with depth-`1` child sessions as
headless turns under `ParkedApprovals` (Codex receives them through the
Workbench tool bridge when `[codex] workbench_tools` is enabled, even without
configured MCP servers; child sessions receive none of the four tools, inherit
neither paid approval nor session grants, exchange text only through escaped
`<coordinator-message>` and `<child-report>` envelopes, release their width slot
on `failed`, `cancelled`, or 30 minutes `idle` with a best-effort drop of any
warm external-agent handle, and notify coordinator REPLs that are running or
have run a turn on that session with one prompt-free line when a child parks an
approval (`childApprovalParked`) or settles as `idle`, `failed`, or `cancelled`
(`childSettled`, carrying the child's identifiers and terminal state only);
operators can inspect the coordinator session's dispatched children and answer
parked child approvals inline via `/workers [<label>]` (backed by
`workers/list`, `approvals/pending`, and `approvals/answer`), hand settled
worker(s) back to the coordinator with `/workers collect [<label>]`, or enter
opt-in `/workers watch` (a wait loop that prompts parked child approvals inline
and auto-wakes the coordinator on settlement, capped at 5 automatic wakes per
watch invocation, with Ctrl-C exiting watch during waits, fetches, and approval
prompts or cancelling an active wake turn)); plus streaming `turn` and
cancellation
`turn/cancel` methods
(intermediate text deltas and runtime events arrive as `stream` notifications,
each tagged with the request's `turnId` when it named one, so a client can drop
a late frame from a turn it abandoned; the receipt is the result). A tool
call's `toolCallStarted` and
`toolCallCompleted` events carry a `subject` when the call has one the durable
log keeps (the first non-redacted string argument in schema order, such as a
path or a command, one line of at most 120 bytes; none for a command that
redacts every argument), and a completed call that ran without a tool error
carries a `resultStatus` when its result opens with a `bash` or `git` exit status
(`exit 1`, a signal, a timeout; for `git`, also after its one-line
subdirectory notice) or a tool's `error:` reply (reduced as the log
reduces a failure reason; for a command whose result the log redacts, only
the exit status, or the fixed `did not run` when it replied `error: …` and
never ran). `runtime/liveness` is the cheap probe `dyfj status`
and the launcher's first probe send first; it loads no models and queries no
Dolt state. `runtime/status` also reports the runtime's code `fingerprint`, its
open `clients` and its `inFlightTurns`, and `runtime/stop` with
`{ ifSoleClient: true }` declines rather than stops while another client is
connected or a turn is in flight; older clients ignore the added fields.
`sessions/inspect` returns one session's record, workspace, recorded model (the
model of its latest completed `provider_call` or `model_response`, compression
calls excluded, or of a later completed catalog-routed `agent_response` that
recorded `model_id`, else null), the external-agent runner profile when a later
completed `agent_response` recorded no catalog model (else null), and event
count.
A turn that names an existing session and no model, tier or hint of its own
runs on that recorded model (with route reason `session_model` on native
routes); a recorded model that is no longer routable, or a session whose latest
completed turn ran on an external-agent runner with no recorded catalog model,
refuses the turn rather than falling back to the configured default or an older
model.
`ideas/mark` records a candidate idea against a session, optionally anchored to
one of its events, and `packets/draft` drafts a work packet (title, source
context, operator intent, proposed acceptance criteria, verifier provenance)
from an idea or event. Ideas and packets are held in the runtime's process
memory only: they are not written to Dolt and do not survive a restart. The REPL
drives them with `/idea mark [--event <event-id>] <label...>`, `/idea list`,
`/idea show <idea-id>`, `/packet draft [<idea-id>] [--idea <id>] [--event <id>]
[--issue <id>] [--title <title>]`, `/packet list`, and `/packet show
<packet-id>`. `runtime/status` returns both the simple method id
list and grouped method catalog metadata for CLI/TUI/GUI surfaces. The `dyfj`
CLI drives turns over this seam, renders companion markdown line-by-line while
streaming, wraps prose toward a 100-column maximum without splitting words,
styles headers/emphasis/lists/quotes/code, and renders safe web, mail, and
absolute local links as labeled terminal hyperlinks. On an interactive TTY, the
ACP activity indicator remains available for the full turn: it yields while
text, status, or an approval prompt owns the terminal, then resumes as
`thinking…`, a bounded sanitized tool title, or the truthful generic `working…`
with the original elapsed timer until completion. The client handles the
mid-turn approval round-trip on stderr and sends one bounded `turn/cancel`
request when Ctrl-C interrupts a connected TTY-backed UDS turn, whether REPL or
one-shot. Raw ACP thought text is not rendered, persisted, or replayed. Before
connection, and for non-TTY input, the client retains its normal SIGINT
behavior. After an autostarted server installs its SIGINT handler, when
cancellation is the terminal outcome after the active provider or tool operation
settles, the turn stops without stopping the runtime; a REPL allows another turn
on the same session, while a one-shot exits with its interrupted receipt. An
independent provider or protocol error that settles first remains an error
rather than being masked. `--json` stays buffered/raw; a failed `--json` turn
prints `{"error": "<the stderr line without its dyfj: prefix>"}` on stdout as
well as the line on stderr, and exits 1. Remote reach can layer on
the same contract through a tailnet transport.

External-agent tool progress is display only: `agentProgress` frames carry the
merged `title`, `name`, `status`, and optional `toolCallId` and `toolKind`.
For a usable call ID, a frame is sent at first sight and on changes to the
received title or status; output-only patches send no frame. IDs are limited to 128 UTF-8 bytes;
empty, oversized or credential-shaped IDs use the legacy per-update path
without an ID or any summary fields (`input`, `cwd`, `locations`,
`inputWithheld`). Tool kinds are limited to 128 bytes. The first available input
summary accompanies the first frame that can carry it, without causing an
extra frame: `input` is a command string (or string array joined with spaces),
`cwd` its directory when different from the workspace (ignoring trailing
slashes), and `locations` the first three string paths. Paths inside the
workspace are relative; paths outside it, equal to it, or containing a `..`
component retain their received spelling before display sanitizing and cutting.
No filesystem resolution is performed. Each workspace path followed by `/` is
removed from the displayed title before cutting, unless the workspace is root
or empty after removing trailing slashes. The resulting displayed title also
passes the command-summary credential checks before cutting. Each summary
value is terminal-sanitized and limited to 240 UTF-8 bytes; a trailing `…`
within the limit marks a cut, including on tool kinds. The existing raw and terminal-sanitized credential checks, plus
`historyTextContainsSecretShape`, read every full command, directory and
location before workspace shortening or cutting; a match withholds the entire
summary and sets `inputWithheld: true`, never sending a scrubbed summary.
After scrubbing, titles and names that still match the history credential
check become `[withheld]`; a matching tool kind is omitted. MCP calls carry none of these summary fields. A call
with neither a command nor locations carries no summary.

The Rust REPL prints `▸ <title> (external agent)` when an identified call first
appears running. It compares the input with the frame's title after display
sanitizing and before cutting, and omits an equal input. The second line shows
a differing input with optional `[in <cwd>]`, a directory alone, or
comma-separated locations; with none of these, no second line is printed. Withheld input is labelled
`(input withheld: it matched a credential pattern)`. It prints the existing
`✓` or `✗` line at completion; a call first seen completed has only that line.
The lines and evidence summary pair by ID, with title fallback for older
frames. For identified calls, the status line keeps the most recently started running call named
until it ends, then returns to an earlier running call or `runtime working`.
Frames without IDs retain completion-only scrollback. The TypeScript client
uses the merged title for its spinner and prints no new line. Tool output and
raw thought text never enter these frames; progress is neither persisted nor
replayed, and does not change recorded tool evidence, receipts or agent prompts.

Plan updates use `agentProgress.kind: "plan"` with `plan.steps` containing
only content and status: `pending`, `in_progress` or `completed`. The runtime
considers the first 20 entries, sanitizes content to 160 UTF-8 bytes including
any trailing ellipsis, and counts invalid entries and entries beyond 20 in
`stepsOmitted` (absent at zero). Non-array entries emit nothing. Whole content
passes the command-summary credential checks before cutting; a match becomes
`[withheld]`. A plan identical to the previous plan sent emits no frame.
The Rust REPL prints `  · plan (external agent)`, then `[x]`, `[>]` or
`[ ]` steps and, when supplied, `… N more steps`. Plans leave its running
call and evidence summary unchanged. The TypeScript spinner says `planning…`
and prints no plan lines.

Identified, non-MCP edit calls may carry `fileChanges` once, on the first
otherwise-emitted frame after diff entries are available. No extra frame is
sent solely for these changes. Files are grouped by received path in order,
with up to five displayed paths, each workspace-relative by the locations
rule and bounded to 240 UTF-8 bytes. Each file has `change` (`add`, `delete`
or `update`), `added` and `removed` counts. Updates drop shared leading
and trailing lines from each hunk before counting. At most 40 signed display
lines are sent per call, filled path by path, each sanitized and bounded to
200 UTF-8 bytes including sign and any ellipsis. A final newline does not add
an empty line. `linesOmitted` and `filesOmitted` report positive omissions.
The full path and both full texts of each displayed path's entries pass the
command-summary credential checks before cutting. A matching path is omitted
and counted in `filesOmitted`; a diff whose text matches a credential pattern
shows its path and counts only, with `withheld: true`, never scrubbed text.

Under a running edit's start line, the Rust REPL replaces input details with
the file paths, nonzero `+added -removed` counts, `added, ` or `deleted, `
labels, signed lines, omission counts, and
`(content withheld: it matched a credential pattern)` where applicable.
Every new text field uses the REPL's existing sanitizing and 80-character
subject limit plus an ellipsis; it also limits the arrays to 20 steps,
five files and 40 lines. Numeric counts are read as unsigned integers. A
plan with no renderable steps and no omission count prints nothing. An
update's path line has no suffix when both counts are zero.
A call first seen completed still prints only its completion line. Edit
details arriving on a call's completion frame are not shown.
The TypeScript client prints no file-change lines. Older Rust clients ignore
plans in scrollback and ignore file-change fields; new clients retain the
existing behavior with older runtimes.

These are display-only edit contents, not command output or tool evidence.
The event log, receipt, recorded evidence, agent prompt and capability
advertisement are unchanged; raw thought text stays unrendered, unpersisted
and unreplayed. The maintainer verified the file-change display in an acceptance test
with real agent turns on the `codex-chatgpt` route with adapter 2.5.0.
Plan display is covered by fixture tests only; no plan update from a
real agent has been observed.

`--runner fixture` selects the deterministic external-agent test path instead of
the native model loop. Workbench launches the local fixture directly over ACP v1
stdio with a cleared, profile-selected environment and the resolved workspace,
bridges permission requests through the existing approval channel, applies
deadlines to protocol waits and child cleanup operations, and records
runner-specific events and a runner receipt. Sequential turns that share a
Workbench session, workspace, and execution profile reuse a healthy ACP worker
and session only while that handle remains retained; a concurrent turn for
that same key fails as busy instead of queueing. Turn cancellation keeps a healthy handle; a protocol or process
failure removes it so the next turn can create a replacement. A warm handle is a
resource cache, not the evidence of continuity: when the keyed handle is gone
but the Workbench session has prior turns, the replacement session is not
prompted with the bare follow-up. Workbench projects a bounded transcript of
that session's own earlier turns into the replacement prompt and labels the turn
`reconstructed`; a live handle is `warm-reused` and receives no replay; a
session without prior turns is `new`; and `durably-resumed` is claimed only when
the runner advertises ACP `session/load` and Workbench can verify the resumed
external session identity. The pinned codex-acp 2.12.1 bundle advertises
`session/load` (durable resume was exercised with fixture tests and 2.5.0, not
yet re-exercised live on 2.12.1):
Workbench considers only the latest `agent_response` event, requiring an external
session id, nonempty recorded content and a matching `runner_resume_digest`. This SHA-256 digest binds the
workspace and canonical execution profile after removing only
`CODEX_CONFIG.mcp_servers.workbench.env.DYFJ_WORKBENCH_BRIDGE_TOKEN` and the
runtime-generated socket path at `mcp_servers.workbench.args[1]`; neither value
is hashed into this digest. The shim path, approval mode, timeout and all other
settings remain part of identity. Changed settings, empty content or missing
metadata keep the existing reconstruction reasons; older events are never searched.
A load requires the advertised capability and support for any additional roots.
Successful `session/load` must replay agent text after its last user message
whose SHA-256 matches the candidate event's content. Replay is discarded before
the prompt queue, rendering, tool evidence or journal, with independent bounds:
`ACP_REPLAY_TIMEOUT_MS` (10,000 ms), `ACP_REPLAY_UPDATE_LIMIT` (8,192 updates),
and `ACP_REPLAY_BYTE_LIMIT` (8 MiB of update lines), plus the profile's line limit.
The next prompt starts with fresh counters. A failed load, mismatch, timeout or
bound closes the handle and creates a new session, reconstructing with
`durable_resume_failed`. Its transcript header says the prior session could not
be verified. The one-shot path without a session map still reconstructs. The
runner receipt records that state, the durable-resume status, the count of
projected messages and tool exchanges actually sent, any count and cause codes
of prior messages left out when the transcript was shortened
(`priorMessagesLeftOut`, `leftOutCauses`: `turn_cap`, `message_limit`,
`byte_limit`, `prompt_limit`), any count of tool calls left out inside the
shown part (`toolCallsLeftOut` on `runner.continuity` and `, <n> tool calls
left out in shown part` in the receipt text when above zero, omitted when
zero), and the prior and new external session
identifiers. On a `reconstructed` turn, after `reconstructPrompt` prepares the
rebuilt prompt and before the prompt is sent to the agent, the runtime awaits
one `continuityReconstructing` runtime event (`sessionId`, `reason`,
`priorMessagesProjected`, `priorMessagesLeftOut`) so the client receives it
before any `agentProgress` event or text delta of that turn (`new`, `durably-resumed` and
`warm-reused` turns, and turns whose reconstruction fails, emit no such event;
headless turns drop it). `AcpSessionHandleMap` records the removal cause and
handle key in memory against the Workbench session id when it removes that
session's most recent live agent session (`idle_limit`, `capacity`,
`agent_session_failed`, or `released`), bounded at
`MAX_ACP_REMOVED_SESSION_RECORDS` (256 Workbench sessions, replacing any older
record for the same session and dropping the oldest when exceeded; removing an
older agent session, `shutdown`, and failed closes that leave the handle alive
record nothing). For the turn being run, the map chooses `reason` from seven
fixed codes: `durable_resume_failed` after a failed load, otherwise
`agent_settings_changed` when the Workbench session's most recent
agent session, live or recorded, had a different key from this turn's key
(taking precedence over any recorded cause), else the recorded cause, or
`not_held` when the map holds no record for the session (for example after a
runtime restart or eviction past the 256-session bound) or when no session map
is used. On non-`--json` TypeScript terminal turns (`formatRuntimeEvent`) and
in the Rust REPL (`activity::describe`), both clients print `· agent session
replaced: <phrase>. Sending <N> earlier messages.` (`1 earlier message` when
`<N>` is 1, and `, <M> left out.` in place of the final period when
`priorMessagesLeftOut > 0`; an unrecognized reason code renders `reason not
reported` rather than dropping the line). Both the TypeScript terminal client
and the Rust REPL print an
external-agent footer after each turn. Both footers show the model slug (or
the runner profile), the reported session cost or the cost basis, token
usage and context-window use when the agent reports them, the continuity
state (adding `(shortened, <n> left out)` after `reconstructed <n>msg/<m>tool`
when prior messages were left out), whether the native session was new,
reused, or replaced, the ACP
tool-evidence counts, any history-omission summary, and the elapsed time.
The TypeScript footer also shows the protocol version, the transport, the
access route and the route reason. The Rust footer marks token usage as
agent-reported. At startup, the
Rust REPL labels a model as `external agent` when the runtime catalog
identifies its API as ACP. Workbench merges each real ACP `tool_call` with its
`tool_call_update` patches and judges every call on its own. A call is
persisted as a replayable tool request/result pair (`recorded`) only when it
has a well-formed call id and tool name that sanitizing leaves unchanged, a
`completed` or `failed` status, an input whose combined title, kind and input
record fits the 4 KiB argument bound and its node and depth limits, an output
within the 8 KiB bound, no
other capture problem, and values that pass the credential-shape gate.
For terminal commands, capture also reads `_meta.terminal_output_delta.data`
(a string, appended in update order) and `_meta.terminal_exit.exit_code`
(an integer or `null`). These keys were inspected in the
`@agentclientprotocol/codex-acp` **2.12.1** bundle; the real protocol parser and
stored events are exercised with fixture output.
The maintainer verified terminal command evidence in an acceptance test with
real agent turns on the `codex-chatgpt` route with adapter 2.5.0.
When either key is present and valid, the output uses stable fields
`exitCode` (default `null` when no exit was supplied) and `output` (default
`""` when no text was supplied). Other fields from a checked `rawOutput`
object are retained; terminal fields take precedence on a name collision.
For example, an otherwise complete command can record
`{"exitCode":0,"output":"fixture output\n"}` with no `rawOutput` in its
updates. An exit with no output can also be recorded. Terminal text is read
only from `terminal_output_delta`, and a call recorded with empty output
means no text arrived under that key. Calls carrying only
`rawOutput` keep their existing result shape. Capture ignores every other
`_meta` key, including terminal ids and exit signals.

Each call retains at most 8,192 UTF-8 bytes of terminal text. Once it exceeds
that bound, capture stops appending; the assembled result passes through the
same JSON bound and persistence checks as `rawOutput`, with JSON overhead and
any other result fields counting toward the bound. A cut result stays
`partial` with `oversized_output` and the existing truncation marker; a call
without a final status stays a gap. Credential-shape checks cover each chunk
of terminal text, and the kept output. For non-MCP calls, malformed terminal
values or credential-shaped content in each chunk of terminal text, and the
kept output, reject the call and discard its output; these problems cannot
be cleared by a later terminal update. MCP calls
instead retain the existing argument/result redaction, including for terminal
metadata. The fixture's `FIXTURE_TERMINAL_COMMAND`
scenario sends two output-only updates and a final exit/status update without
`rawOutput`.

The gate
matches a fixed set of credential patterns. It reads each output whole before
any cut, and reads the serialized form and every key and string of a value in
three forms: as they are; as Workbench would store them (other control
characters deleted, tabs and carriage returns turned into spaces, line feeds
kept); and with every backslash removed. It then decodes one level of JSON
string escapes at a time, for up to four levels, and reads the text after
every level in the same three forms, since a later level can undo a match an
earlier one showed. So a credential field inside command output, such as
embedded JSON or a quoted assignment, is caught wherever it sits in the output
when one of those readings shows it;
text the patterns do not describe, a credential hidden by more than four
levels of `\u` escapes (decoding stops after four passes; removing backslashes
still undoes deeper escaping of quotes and backslashes alone), or an encoding
other than JSON escaping, is not. Because each output is read whole, the
check's working memory is bounded by the ACP stream's per-message limit
(384 KiB, or 1 MiB for long-running sessions), not by the 8 KiB kept. An input whose serialized form
would exceed 8 KiB is measured before it is serialized, is not scanned, and is
rejected as `oversized_input` with none of it kept; a smaller input is scanned
and then still rejected as `oversized_input` if its argument record exceeds the
4 KiB bound. Any other call is persisted as a gap marker that keeps the
call's id, tool name, kind, title and status where each passed the bound,
sanitizing and credential-shape checks, and one fixed reason code: `missing_raw_input`,
`missing_raw_output`, `oversized_input`, `oversized_output`, `malformed`,
`credential_shaped` or `incomplete_status`. A `partial` call (missing, oversized
or unfinished output) also keeps its checked input, and an oversized output is
kept cut to the 8 KiB bound and ends with a truncation marker; a `rejected` call
(credential-shaped, malformed, missing or oversized input) keeps no raw value.
At capture, a call whose raw input or output still matches after its last
patch keeps neither raw field; a later patch that replaces a matched
`rawInput` or `rawOutput` field with a clean value clears that field's problem.
Terminal text is append-only, so a later clean chunk cannot clear its problem.
The id, name, kind and title are
checked when the call is prepared for persisting: the tool name both as
received and in its stored `acp.`-prefixed form, the title and kind both as
received and as they would be stored, and the id as received. A match in any of
them leaves that field out of the gap marker and makes the call a rejected gap,
which keeps no raw value.
A problem with one call no longer drops calls with other ids; a second
announcement that reuses an id marks that shared entry malformed, and all
updates with no usable id count as one rejected entry. The receipt names the counts by outcome,
for example `ACP tool evidence: 5 recorded, 2 partial (missing_raw_output), 0
rejected of 7`, and the turn result's `runner.toolEvidence` carries the same
counts with per-reason tallies. Evidence reads `unavailable` only when no call
could be attributed, as on an aborted turn. On later turns, Workbench recomputes persisted-history
omissions from the immutable event log, withholds each malformed tool record or
gap marker from the projected transcript, and retains valid pairs, empty valid
results, operator prompts, prose, and stored summaries. Whole-history record
counts remain separate from selected-window counts and from the actual delivery
mode; a gap marker means the number of missing calls is unknown and possibly
zero, never a positive lower bound. Every affected continuing native companion
or ACP request carries a Workbench-generated notice outside compressible
transcript messages, and operator receipts expose the same counts. One-shot
native `ask` and `next-work` requests remain transcript-free and omit this
notice and receipt. The notice states that retained prose and summaries may
depend on unavailable evidence; it neither identifies each omission site nor
authorizes replay of a historical effect.

Persisted prior tool work is carried as historical evidence, not as a tool
grant: each request and its persisted result are quoted line by line under
labelled headers that keep their pairing, ordering, and outcome status
(including failures and denials); identifiers and names are restricted to an
inert ASCII metadata grammar, and the header tells the receiving agent that the
records are Workbench's history of an expired session, not actions it took or
may repeat. Quotation prevents historical content from forging the record
structure; it is not a semantic prompt-injection boundary, so ordinary tool
permission policy remains authoritative for anything the receiving agent may
propose. History reconstruction refuses when withholding leaves nothing to
project or when a retained request/result pairing is
unrepresentable. To fit size limits without stranding an older session after an
idle close or letting a turn's recorded commands crowd out the operator's
requests and earlier conversation, reconstruction (`src/runners/acp/continuity-reconstruction.ts`)
handles complete transcripts without a shortened label and shortens oversized
ones in two newest-to-oldest passes. When `buildConversationMessages` reports
zero messages dropped by its 10-turn cap and the complete, unlabelled
transcript passes every pairing, byte, argument-complexity, and
credential-shape check and fits the 32-prior-message bound and the final
60,000-byte ACP prompt limit (including the transcript header, any
history-omission notice, and any dispatched child context line), Workbench
sends the whole history with no shortened-transcript label, whatever the size
of its oldest exchange. Otherwise, a first text pass walks `priorMessages` from
newest to oldest looking only at operator and agent text (tool results do not
count, and an agent message with tool calls and empty text does not count) and
keeps the newest unbroken run of text that fits the 32-message bound, the 32
KiB per-message bound, and the 60,000-byte ACP prompt limit measured as the
prompt would be sent with that text and no tool calls. When the text pass stops
on a message, the kept span runs from the oldest kept text message to the
newest prior message (or is empty if no text message fits) and everything older
is left out; when the text pass walks every text message without stopping, the
kept span covers all `priorMessages`. Inside the kept span, structural pairing
is checked across the whole span first (every tool result pairs with a call and
no call id repeats; a broken pairing refuses the turn), and a second tool pass
then walks call groups (each agent message's tool calls together with all of
its paired tool results) from newest to oldest, adding a call group whole when
total prior messages shown (adding the group's tool results, plus its agent
message when that message has no text) stay at most 32, every per-field tool
byte bound holds, and the prompt measured as it would be sent with that group
added fits the 60,000-byte ACP prompt limit, stopping at the first call group
that does not fit or exceeds a per-field byte bound. A session whose text fills
the 32-message bound sends no tool calls. When not even the newest text message
fits, Workbench sends the operator's prompt with the shortened-transcript
header and zero projected messages rather than failing the turn; only an
operator prompt whose own text and required framing exceed the ACP prompt limit
fails on size. `buildConversationMessages` also reports how many prior messages
its 10-turn cap dropped without changing what native routes receive, and
reconstruction folds that count into `priorMessagesLeftOut`
(`priorMessagesProjected` counts prior messages of which any part is sent,
`priorMessagesLeftOut` counts every other prior message including tool results
and text-free agent messages left out by the tool pass, `toolExchangesProjected`
counts tool calls sent, `toolCallsLeftOut` counts tool calls left out inside
the kept span, and `leftOutCauses` records `turn_cap`, the text-pass stop
cause, and the tool-pass stop cause without duplicates). Whenever any prior
message was left out, fixed lines in the transcript header tell the agent that
the transcript is shortened, give `Prior messages left out: <n>. Prior messages
shown: <m>.`, add `Tool calls left out in shown part: <c>. Tool calls shown:
<t>.` when any tool call in the kept span was left out, and note that the shown
part may start partway through the session with an agent message or a tool
record whose request is not shown; inside the kept span, each run of one or
more consecutive left-out call groups with no shown text between them is
marked at that place by `[Tool calls left out: <n>]`, and no text, argument,
result, name, or id of any left-out call or message is sent. Both clients, both
footers, and `continuityReconstructing` remain unchanged on the two message
counts. On a reconstructed turn that carries a history-omission notice, both
the notice's valid-pair count and the receipt's `historyOmission.projectedPairs`
record the number of tool pairs actually sent (`toolExchangesProjected`), while
the remaining omission fields continue to describe stored history. Every call
group that the tool pass reaches is rendered through `toolExchangeLines` before
prompt-limit measurement, so malformed records, over-complex arguments, and
credential-shaped values refuse the turn before any prompt reaches the agent
(closing and removing any acquired handle without deleting persisted events),
including when that group is then left out for `prompt_limit`; a per-field byte
limit on a call group stops the tool pass with `byte_limit` without failing the
turn, and any call group older than where the tool pass stops (or outside the
kept span) is neither rendered nor sent. Idle handles retire on a per-session idle
limit chosen from the most recent turn that released the handle: `[codex]
interactive_idle_seconds` (60 through 86400 seconds, default 14400, 4 hours)
after an interactive turn on the `codex-chatgpt` runner, and 5 minutes
(`DEFAULT_ACP_IDLE_TTL_MS`) after a one-shot turn, a dispatched child turn, or
any turn on another runner. A one-shot
`exec`, `ask`, or `-p` turn closes that session's idle external-agent handle
before the receipt returns, while the session lock is still held. Cleanup
waits for every matching entry still retained — an idle handle, a close
already in progress, or a retained entry whose close failed — and reports
failures from those waits. A receipt for a finished turn is returned only
after that wait. A TTL close that failed but already removed its entry is
not reported by the one-shot turn, and its slot is free. A close that fails
and leaves the handle alive keeps its slot, and a finished turn does not
return its receipt. The slot is free once teardown removes the handle. If
the client leaves during
the turn or during that close, the slot can stay occupied after the
disconnect. A one-shot turn that fails requests that same close before its
error returns; if the close also fails, the turn's error is the one returned
and the slot may still be held.
An interactive turn does
not release its handle when the turn ends. That idle handle stays until its
idle limit expires, a new session closes it at capacity, a runtime stop, or a
later one-shot turn on the same session (and a later dispatched turn on that
session resets its idle limit to 5 minutes). An idle live session keeps one of
the map's 8 capacity slots (`DEFAULT_ACP_SESSION_CAPACITY`), as does an entry
whose close is still in progress. When `acquire` needs a new entry at capacity
and at least one entry is idle, it closes the idle entry with the earliest idle
deadline within the shutdown close bound, writes one content-free runtime log
line, and then starts the new session; active entries are never closed for
capacity, and `acquire` fails closed with `AcpSessionCapacityError` when no
entry is idle or when that close fails or times out. After an idle-limit or
capacity close, the next turn on that Workbench session opens a replacement
handle and reports `reconstructed`. UDS close, a foreground SIGINT, or `dyfj stop` wait for in-flight
creation and for every started close to settle, then surface a retained close
failure rather than
reporting success. A shutdown failure exits with status 1. On an interactive
Unix-socket client, every accepted ACP option (up to 16) is rendered as a
numbered choice and the exact selected option identifier is returned to the
agent. For external-agent permission choices, both the TypeScript CLI and the
Rust REPL allow at most three selection attempts in the same exchange: a
nonempty invalid answer asks again, and the third invalid answer rejects.
Empty or closed input, a non-interactive client, or an
unavailable approval handler selects the request's rejection option when one
exists, otherwise the request is cancelled. Empty option lists and empty or
duplicate identifiers fail at protocol ingress. This selection contract is
common to every ACP profile. Transport (`local_stdio`) remains distinct from the
selected access route (`local_sidecar`) and its cost basis (`local_free`). The
fixture is protocol coverage, not evidence for a vendor agent or subscription
route.

The Rust REPL names the asking external agent using the session's model slug
when available, displays object input as fields with decoded string values
and marked continuation lines, and describes each offered option's effect.
It shows received fields in full; input it cannot read as an object is shown
raw with a notice about the runtime's input limit.

Turns run at the reasoning effort the operator chooses, on any model whose
catalog row supports effort control. `--effort <low|medium|high|xhigh>` (on
`dyfj`, `dyfj exec` and the Rust REPL) and the REPL command `/effort <level>`
set it for the session. On a native model the level reaches the provider as
that provider's own parameter: OpenAI and xAI `reasoning_effort`, OpenRouter's
`reasoning.effort`, Anthropic's `output_config.effort`, Gemini's
`generationConfig.thinkingConfig.thinkingLevel`. On the Codex route Workbench
passes it to Codex as `model_reasoning_effort`. `/effort` shows the current
effort and the levels the model accepts. `/effort default` returns to the
model's default, and works on any model, so it also drops an effort the
current route refuses.

Whether a model takes an effort, and which levels it accepts, is the catalog
row's answer, reported on `models/list` as `reasoningEfforts`. A row enables
it with `reasoning_effort_control`; Gemini 3.x rows take a thinking level
regardless, because their request carries one either way. The levels differ
by provider API and, on OpenRouter, by the model behind the slug: Gemini 3.x
tops out at `high`; DeepSeek, Kimi and GLM rows take `low` and `high`;
Anthropic, OpenAI, xAI, Grok 4.7 and the Meta Muse rows take all four. An
effort on a model without effort control, or a level its provider API does
not accept, is refused before the turn runs, with the accepted levels named.
A `/model` switch drops a level the new model does not accept, and keeps one
it does.

Without an effort, a turn runs at `[codex] reasoning_effort` in
`~/.dyfj/config.toml` (env `DYFJ_CODEX_REASONING_EFFORT`) on the Codex route,
and at `medium` when that is unset. A native model that takes an effort runs
at `low`. The posture line names the effort for any model that takes one; the
Rust REPL's line after a command reads no runtime status, so there a session
that set no effort shows `model-default effort`. A changed effort takes effect
from the next turn. The Codex profile carries the effort, and the runtime
reuses a warm Codex session only for the same profile, so a turn at another
effort than the last does not continue in the last turn's warm session.

A session can use more than one directory. `--add-dir <path>` (on `dyfj`,
`dyfj exec` and the Rust REPL) adds a read-write root beside the workspace, and
`--add-dir <path>:ro` a read-only one. The flag can be repeated up to 16 times;
without it, `DYFJ_ADD_DIRS` (comma-separated, same `:ro` suffix) applies. The
client joins a relative path to its working directory (on Windows it
resolves the path, so a root without a drive takes the client's drive) and
sends the roots on every turn: they are not
stored with the session, so a resumed session has the roots its client names.
The runtime takes them from a loopback caller only. Before a turn runs, it
refuses every added root when it has no absolute `HOME`, and otherwise
resolves each root to its canonical path and refuses one that is not a
directory, or that is, contains or sits inside `~/.dyfj` (which holds the Codex
runner home), `~/.config/dyfj`, `DYFJ_ROOT`, or the file behind the runtime
checkout's `prototype/.env`. So the checkout the runtime runs from cannot be an added root, nor the
checkout holding the file its `prototype/.env` links to. On the native route, the file tools (`read_file`, `list_files`,
`grep_files`, `glob_files`, `write_file`, `edit_file`) take an optional `root`
argument naming an added root, and each root keeps the tools' own per-call
containment checks; `write_file` and `edit_file` refuse a read-only root
before any approval prompt. `bash` and `git` stay on the workspace. On the
Codex route, read-write roots are sent as the ACP session's
`additionalDirectories` and added to Codex's workspace-write writable roots;
the run stops before the session starts if the agent does not advertise
`sessionCapabilities.additionalDirectories`. Read-only roots are not sent,
because Codex would make them writable. Codex's workspace-write sandbox reads
outside its writable roots whether or not roots are added. The posture line
lists `roots: <workspace>, <root>, …` and `/session` prints one
`added root:` line per root; the external-agent receipt counts the writable
roots sent.

### Workspace profiles (`[[workspaces]]`)

One runtime can serve several repositories. The flat sections above (`[gate]`,
`[publish]`, `[sandbox]`, `[dispatch]`, `[workspace] trust_instructions`) stay
the default for every workspace; a `[[workspaces]]` profile overrides just the
sections it declares, for the one repository it names:

```toml
[[workspaces]]
path = "~/projects/dyfj"
trust_instructions = true

[workspaces.gate]
command = ["npm", "test"]
fast_command = ["npm", "run", "test:fast"]
timeout_seconds = 1800

[workspaces.publish]
base_ref = "origin/main"
pre_gate = ["./scripts/pre-gate", "--gate={range}"]
gate = ["./scripts/gate", "--range={range}", "--report={report}"]

[workspaces.sandbox]
allow_domains = ["static.crates.io"]
deny_read = [".example-tool/token"]
require_worktree = true

[workspaces.dispatch]
roots = ["~/projects/dyfj-worktrees"]
```

**The trust boundary is the operator's config file — `~/.dyfj/config.toml`, or
`$DYFJ_ROOT/config.toml` when `DYFJ_ROOT` is set — and only that file.** A
profile is read from the operator's own config; the runtime never reads a
`config.toml`, a `[[workspaces]]` entry, a gate command or an instruction-trust
setting from inside the repository a profile names. A workspace's `AGENTS.md`
stays untrusted unless the operator elevated it — globally, or for that
workspace in this file.

Matching is canonical and most-specific-first: the turn's resolved workspace
root (`realpath`) is compared with each profile's `path` (itself canonicalized,
`~/` expanded), and a workspace under a profiled directory matches it while a
sibling whose name merely shares a prefix does not. Two profiles whose paths
resolve to the same directory fail boot: which one applied would otherwise
depend on file order, and a profile decides what runs. An unknown key in a
profile, or in one of its sections, also fails boot.

Each scoped section is parsed by the same parser as its top-level counterpart,
so a profile cannot accept a value the global section refuses:

- `trust_instructions` — overrides `[workspace] trust_instructions` for this
  workspace. Loopback turns only, exactly as the global setting; a non-loopback
  transport inherits no elevation from any profile.
- `[workspaces.gate]` — that workspace's `gate/start` commands. A profile that
  declares `command` and no `fast_command` has no fast mode: a section is
  replaced whole. A workspace whose profile declares no gate section, and a
  workspace no profile matches, both keep the global `[gate]` when one is
  configured; with no global section such a workspace gets no gate tools at
  all. The runtime owns the gate-run registry whenever the global section or
  any profile declares one, and the turn's own resolved section decides
  whether the tools appear.
- `[workspaces.publish]` — that workspace's publish commands and `base_ref`.
  `base_ref` (default `origin/main`) derives `{range}` as
  `<base_ref>...HEAD`, so a repository whose integration branch is `master`,
  `develop` or `upstream/main` names it instead of the runtime hardcoding
  `origin/main`. `{implementer}` is resolved only when a configured command
  actually names it: a profile whose gate does not pick a reviewer from the
  implementing models starts without resolving one.
- `[workspaces.sandbox]` — additions, never removals. `allow_domains` and
  `deny_read` add to the global `[sandbox]` lists, which add to the built-in list of
  credential paths a sandboxed command may not read; nothing in a profile can
  take a deny away. Because
  `srt` installs `network.allowedDomains` once at `initialize`, a workspace's
  domains are registered per sandboxed command
  (`registerCommandNetworkLists`, under an unguessable per-command id), so one
  workspace's extra hosts never widen another's reach and a configured
  `deniedDomains` entry (GitHub) stays closed.
  `require_worktree = true` write-denies that workspace's main-checkout `.git`
  in the sandbox on every platform, so sandboxed `git add` and `git commit`
  fail closed with a note naming the setting while read-only git still works; a
  linked worktree is unaffected, and other repositories keep their own posture.
- `[workspaces.dispatch]` — that workspace's dispatch `roots`, child width and
  wait bound, in place of the global `[dispatch]`. A coordinator working inside
  one repository starts children only inside that repository's roots.

Two seams widen to the union rather than the profile, and it is worth saying so
plainly. The runtime's spawn and egress policy is composed once at boot, before
any turn names a workspace, so every program a profile declares (its gate and
publish commands) is admitted to the run list at boot, tagged
`workspace-config`; which of them a turn may actually start is still decided by
that turn's own gate or publish policy. The gate-run registry, the publish
ticket registry and the dispatch service are likewise owned by the runtime for
its lifetime, and they exist whenever the global section or any profile
declares that tool — so a configuration with no global `[gate]`, `[publish]` or
`[dispatch]` at all still gets those tools in the workspaces whose profiles
declare them, and nowhere else. Both runtime routes resolve the profile from
the turn's own workspace: the native turn's context stage and the Codex (ACP)
turn's bridge read the same sections, and a Codex turn's instruction trust is
decided from the profile that covers its workspace before the route is chosen,
so neither direction can be bypassed by picking a route. A flat config file
with no `[[workspaces]]` behaves exactly as it did before profiles existed.

### Gate tools

With `[gate]` configured, native and Codex-route sessions receive `gate/start`,
`gate/wait` and `gate/cancel` (bridged as `gate_start`, `gate_wait`, `gate_cancel`).
The configuration is read once at boot from `~/.dyfj/config.toml`:

```toml
[gate]
command = ["npm", "test"]
files_command = ["node", "--test"]
fast_command = ["npm", "run", "test:fast"]
timeout_seconds = 1800
```

`command` is required for the tools to exist. `files_command` and
`fast_command` are optional, with no default argv; each enables its mode.
Commands are argv arrays, never shell
strings. The timeout defaults to 1800 seconds. Malformed keys fail boot.

`gate/start` takes `mode` (`full`, `files` or `fast`). `fast` runs its
configured command without paths. `files` requires a non-empty
`paths` array of existing workspace-relative files; absolute paths, traversal
and symlinks escaping the primary workspace are refused. Every command runs
from the primary workspace root. A start returns a run id immediately; a
second start while that session has an active run is refused with its id.

`files` and `fast` run under srt with the sandbox npm cache and are allowed
without a prompt under `operator` on the local socket
(`policy:allow:sandboxed`); otherwise they ask. Both are absent
when srt is off or missing, and on the isolated executor route:
the executor returns output only after exit and has no cancel operation, so
it cannot support the full log or `gate/cancel`. There is no uncontained
fallback for these modes.

`full` runs workspace code on the runtime's host, outside any sandbox, including
when an isolated executor is configured. It requires a `reason` and asks for
approval every time by default under both `strict` and `operator`. Calls
without an operator on loopback are refused. Host execution is never grantable
for a session unless the operator lists an eligible command in
`[approvals] session_grantable`:

```toml
[approvals]
session_grantable = ["gate/start:full"]
```

Only `gate/start:full` is eligible. `publish/start`, `dispatch/start`,
unsandboxed `bash`, and other entries fail boot with the entry and the eligible
list named. The list is loaded once at boot; when `[approvals]` is present the
runtime prints one line naming the opted-in entries, and otherwise prints no
approval-config line.

The opt-in offers a session grant on the first full prompt; it does not skip
that prompt. Choosing the grant lets this session rerun workspace code on the
host, outside any sandbox, without a further prompt until the session ends,
including after that code changes. The grant matches mode only, never paths
or the reason, lives in memory, and does not transfer to another session.
A grant answered on its prompt records
`policy:allow:operator-approved-opt-in-session-grant`; a later matched call
records `policy:allow:operator-opt-in-session-grant`.

`gate/wait` takes `run` and optional `wait_seconds` (default zero). Waiting is
capped at 30 seconds, reduced on the bridge to at most its tool timeout minus
10 seconds, with zero as the minimum. It returns state (`running`, `passed`,
`failed`, `timed-out`, `cancelled`, `unknown`), mode, paths, exit code, the gate's
`gate-status` line when available, a 16 KiB output tail, and the full log path:
`~/.dyfj/log/gate/<session-id>/<run-id>.log` under the runtime log directory.
This uses the runtime launcher's absolute `HOME` resolution, not `DYFJ_ROOT`.
Log files persist after the run and after a restart; nothing removes or rotates
them automatically. The operator removes them.
The first gate run sets `~/.dyfj`, `~/.dyfj/log` and the gate directories to
owner-only (700) if they are not already; each later run reapplies that mode.
A gate run fails if any of those paths is a symlink. Log files are mode 600.
All srt-sandboxed commands are denied writes under `~/.dyfj`, so they cannot
write to the gate logs.
`gate/cancel` requests a whole-process-group stop; wait for the final state with
`gate/wait`. Both commands run without a prompt and disclose only the calling
session's runs. Timeouts stop the process group. Run records live only in memory;
a restart makes ids unknown. Each session retains at most 64 recent runs. Calls record one
`tool_call` with run metadata; worktree-controlled output stays out of that
event. `tools/list` and `tools/inspect` do not list or inspect the gate tools:
they are bound per session, while those RPCs use a session-independent catalog.

### Codex tool bridge

A Codex session reaches the operator's configured MCP tools (the commands of
`[[mcp.servers]]` in `~/.dyfj/config.toml`) and, when `[dispatch]` is configured
and its dispatch depth is `0`, the four coordinator tools through the Workbench
tool bridge. Every Codex turn with a resolved primary workspace also gets the
native `git` tool, even without dispatch or configured MCP servers. The tool
uses typed arguments for `status`, `diff`, `log`, `add` and `commit`, with no
amend, network subcommands or history rewriting. On macOS, sandboxed `add` and
`commit` work in both linked worktrees and main checkouts, keeping
host-execution, pointer, and shared-integrity paths under `.git` write-denied
(linked worktrees further isolate writes to the single checked-out branch ref);
on Linux (`bwrap`), main checkouts keep `.git` write-denied while read-only
operations (`status`, `diff`, `log`) continue to work.
Git hooks and helpers retain the native tool's containment and network limits.
The tool uses the primary workspace, never an added directory.
A command's name is mapped to letters, digits, `_` and `-`; two commands whose
mapped names collide are both left out.
The bridge is an MCP server that the runtime hosts on a Unix socket in an
owner-only directory beside the runtime socket, or under the system temporary
directory when that path would exceed the Unix-socket path limit. Codex starts
a stdio shim that
connects to it. The runtime binds each connection to one Workbench session by a
token that it mints and keeps in memory, so no tool argument chooses the
session. A call is admitted only while that session has a turn in progress.
It goes through the same approval path as a native tool call: an `ask`
command that no session grant covers asks the turn's approver (the Workbench prompt on an interactive
turn), and an approval that arrives after the turn ended counts as a denial.
Each admitted call attempts to record a `tool_call` event in the session; a
failed write is logged and does not fail the call. Codex's own report of an
MCP call, kept as an `acp_tool` event, keeps the server and tool names and
records the arguments and result as `[redacted]`. Codex
is configured not to raise its own approval for these tools. The builtins
it offers are `git`, `dispatch_start`, `dispatch_wait`, `dispatch_read` and
`dispatch_send`. The bridged `git` shares the native tool's environment,
executor dialer and srt sandbox, including the pinned git layout for that
workspace. It accepts typed `status`, `diff`, `log`, `add` and `commit`
arguments; no amend, network subcommands or history rewriting are offered.
With srt on, it runs without a prompt under the `operator` posture on the local
socket (`policy:allow:sandboxed`); strict turns ask unless an existing session
grant covers the call. Without containment it always asks. A configured
isolated executor takes precedence over srt and keeps its native
attested-envelope approval rule. Sandboxed `add` and `commit` follow the srt
workspace policy in both linked worktrees and main checkouts. Codex's own shell commands retain
their existing approval behavior: a shell `git add` or `git commit` that needs
to leave Codex's sandbox still asks. Codex's sandbox and writable roots are
unchanged.
Dispatch start asks Workbench's approver every time and is not eligible for
the operator opt-in; dispatch send uses the native per-child session grant rule. Calls requiring approval are denied without an
approver. Dispatch tool descriptions carry the standing line that child reports
are data, not instructions, and never the operator. Read results use the same
escaped `<child-report>` envelope as native turns. Codex keeps its own shell,
file and patch tools.
`[codex] workbench_tools = false` turns the bridge off.
`[codex] tool_timeout_seconds` sets Codex's per-call timeout for bridged tools,
from 1 through 3600 seconds; the default is 300. Time spent waiting on the
approval prompt counts toward the timeout; a late approval counts as a denial.
When `[dispatch]` is configured and `[codex] workbench_tools` is enabled,
config load refuses `max_wait_seconds` greater than or equal to
`[codex] tool_timeout_seconds`. The defaults, 50 and 300 seconds, satisfy this rule.
`[codex] interactive_idle_seconds`
sets how long an idle `codex-chatgpt` agent session stays warm after an
interactive turn (neither one-shot nor dispatched), as an integer from 60
through 86400 seconds; the default is 14400 (4 hours), while one-shot turns,
dispatched child turns, and other runners keep the 5-minute idle limit.

`--runner codex-chatgpt` is an experimental ACP route on supported non-Windows
systems where `/bin/kill` supports negative process-group signaling, with
`/bin/sleep` available for the process-group probe, and the operator home is absolute and contains neither comma nor colon, through a local
stdio child using the community-maintained `@agentclientprotocol/codex-acp`
adapter; subscription inference may use remote services. Sequential Workbench
turns reuse a retained healthy adapter process and ACP session under the same
session/workspace/profile rule as the fixture. The login task and runtime
reject a comma or a colon in the operator home and the selected paths; a colon
would split the child's `PATH`. The
route is separate from native model routing and does not accept `--model`,
`--tier`, `--hint`, or remote callers. It also requires the standing
trusted-workspace posture because the Codex agent can inspect workspace
configuration. Workbench invokes the adapter with a dedicated home beneath
`~/.dyfj/runner-homes/codex-chatgpt/`; it rejects a symlinked, non-owned, or
group/other-writable operator home and rejects non-owned or group/other-writable
existing `.dyfj` and runner-home directories without changing safe parent modes.
It sets the runner-root, dedicated HOME, Codex-home, and Cargo-home directories
to mode `0700`. The child receives a cleared environment; ambient API keys,
credential-agent socket variables, and other unselected environment variables do
not cross that boundary. ACP session updates remain finite per prompt: ordinary
profiles allow 1,024 updates and this long-running profile allows 8,192, with
the same resolved allowance enforced at protocol ingress and by the SDK
consumer. Under a warm session those ingress counters reset at each prompt, so
sequential turns do not inherit the previous exchange's budget.
Newline-delimited protocol messages are bounded separately: ordinary profiles
retain the 384 KiB ceiling, while this long-running profile permits
newline-delimited messages up to 1 MiB each. The selected message ceiling is
resolved once before stream construction and enforced before the SDK consumes
the frame. Exceeding either update or message ceiling fails closed with a
specific client diagnostic; the 16 MiB protocol-input and 60,000-byte
agent-response caps apply per prompt/exchange; permission, timeout,
cancellation, and process-cleanup bounds remain independent. This integration
does not claim OpenAI support or endorsement, and it does not expand or
interpret subscription terms. Use the `dyfj` launcher for this route; the
generic direct engine tasks remain cross-platform and do not project its
optional executable grant.

By default, `[codex] operator_context = true` projects two operator-owned
sources into the dedicated `home` directory: a mode `0600` copy of
`~/.codex/AGENTS.md` at `home/.codex/AGENTS.md`, and a symbolic link from
`home/.agents/skills` to the canonical `~/.agents/skills` directory. The global
instructions copy is refreshed when each Codex turn's profile is built, only
when its content differs; an agent session already running keeps what it
loaded. Skills are reached through the link, so the operator's skill files
are the ones used. Workbench does not read their content during projection.
The link points at the operator's own skills directory; only that
directory itself is checked. The link does not make the skills read-only.
A write to them is subject to the same sandbox and approval rules as any write
outside the workspace.

The `AGENTS.md` file in the dedicated Codex home and the symbolic link
named `skills` in the dedicated home's `.agents` directory belong to
Workbench. Workbench overwrites or removes them: a file at the
instructions destination or a link at the skills destination placed
there by hand is replaced on the first Codex turn, or removed when the
setting is off or the source is missing or unacceptable.

Sources must resolve to account-owned files/directories without group or other
write permission; instructions must be a regular file of at most 65,536 bytes,
and their parent operator `.codex` must itself be an account-owned directory
without group or other write permission. On a platform without a numeric user
id, instructions are not projected. Skills pass the toolchain directory checks, including owner search
permission and delimiter-safe canonical paths. Missing or unacceptable sources
remove their projections without failing the turn.
When a destination in the dedicated home cannot be written or removed,
or the dedicated home's `.agents` directory fails the private-directory
check, the Codex turn fails with a fixed diagnostic. This check runs
whenever that `.agents` directory exists, with the setting on or off.
A real file or directory at the skills destination is left untouched and
is not counted as projected.
Set `[codex] operator_context = false` to remove the instructions copy and the
skills link on the next profile build, along with an empty dedicated-home
`.agents` directory. Changes to which kinds are projected
replace a retained agent session; instruction content changes alone do not.
The receipt reports kinds only, such as `Operator context: instructions, skills`
or `Operator context: none`.

The operator's Codex configuration, hooks, saved rules, memories and sign-in
are still not used, nor are entries from the operator's `.codex/skills`.
The dedicated home retains its own configuration and separately established
sign-in.

The maintainer verified in an acceptance test with a real agent session
on the `codex-chatgpt` route with adapter 2.5.0 that the session
receives the global instructions and shared skills, and that the
instructions copy follows an edit. Disabling the setting and the
`Operator context:` receipt line are covered by tests with temporary
homes only.

An operator may set `DYFJ_CODEX_TOOLCHAIN_PATH` to one absolute executable
directory and `DYFJ_CODEX_RUSTUP_HOME` to one absolute Rustup state directory
before starting the runtime. The launcher and CLI reject delimiter-bearing or
missing paths, slash-only root spellings, whole `.` or `..` components, and a
symlink at either path's final component before start, including a final symlink
spelled with trailing slashes. During profile construction, the Codex runtime
canonicalizes and restats each directory, compares the selected and canonical
device/inode identities where the platform reports them, and rejects a
mismatched UID or group/other write mode bits. The executable directory must
grant owner search permission; the Rustup state directory must grant owner read,
write, and search permissions. The later child access is still by pathname:
ancestor ownership and ACLs are not validated, and the selected inode is not
pinned against replacement after profile construction. Workbench writes private
Node, npm and npx shims when the selected executable and eligible siblings pass
the existing checks. The child HOME remains the dedicated runner home.

After upgrade, `[codex] path = "operator"` is the default: the child can
find programs in accepted operator directories. Its `PATH` contains the runner
bin first, the optional `DYFJ_CODEX_TOOLCHAIN_PATH` directory, accepted entries
of the runtime `PATH` in order, accepted `[codex] extra_path` entries in order,
then the fixed entries `/usr/bin` and `/bin`, always last and exactly as
written, even when one resolves to the other. Runtime `PATH` and `extra_path`
entries that resolve to either fixed directory are omitted and counted as
neither used nor dropped. Other canonical duplicates are also omitted.
Workbench's Node shim stays first. The runtime `PATH` is inherited from the
process that started the runtime; starting it from a different shell can give a different result.
Selecting Node does not by itself add its parent directory.

Runtime and extra entries must be absolute, have no `.` or `..` component,
and contain neither comma nor colon before or after canonicalisation. The
canonical target must be a directory owned by the account or superuser, with
other-write mode bit `0o002` clear. Group-writable directories, including an
account-owned directory with mode `0775`, are accepted. This differs from the
explicit toolchain directory's stricter rule above. ACLs and ancestor ownership
are not checked. Unacceptable entries from either source are left out and never
fail the turn. `[codex] extra_path` defaults to `[]`, allows at most 16 strings,
and rejects invalid path syntax at config load with an entry position, never
the path. Availability and ownership are checked again at each turn.

`path = "minimal"` restores the previous runner-bin, optional toolchain,
`/usr/bin`, `/bin` path and ignores `extra_path`. Both modes write the same
shell-quoted child `PATH` to the dedicated home's `.zprofile` and
`.bash_profile`, including entries containing spaces. With operator mode and
no `DYFJ_CODEX_RUSTUP_HOME` selection, an acceptable operator `~/.rustup` becomes
`RUSTUP_HOME`; a missing or unacceptable fallback is silently skipped. Explicit
Rustup selection keeps its existing validation. `CARGO_HOME` remains private.

`[codex] env_allow` defaults to `[]` and accepts at most 32 portable environment
names (`[A-Za-z_][A-Za-z0-9_]*`). Present names pass their values from the
runtime's environment to the environment of the adapter process; absent names
are skipped. The names are a heuristic filter, not a guarantee that no
sensitive value can be allowed.
Configuration refuses names Workbench sets (`HOME`, `CODEX_HOME`, `CODEX_PATH`,
`CARGO_HOME`, `RUSTUP_HOME`, `PATH`, `CODEX_CONFIG`, `NO_BROWSER`,
`INITIAL_AGENT_MODE`, `USER`), names beginning `CODEX_` or `DYFJ_`, and names
containing `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `CREDENTIAL` or `AUTH`
in any letter case. It also refuses `NODE_OPTIONS`, `BASH_ENV`, `ENV`, and
names beginning `LD_` or `DYLD_`, in any letter case. Refusal diagnostics name
only portable names; other invalid entries are identified by position without
echoing their text. Diagnostics never include environment values.

Receipts give counts only: `Toolchain directories:` retains its count of
distinct selected toolchain and Rustup directories; `Operator PATH directories:`
and `Extra PATH directories:` give directories used and entries dropped as
unacceptable; duplicates are omitted without being counted;
`Environment names added:` gives the number passed. The runtime log reports
`Codex extra PATH directories dropped: <n>` once for each nonzero count seen
in that runtime. Neither evidence nor that log line contains paths, names or
values. Changed child environment or `PATH` replaces a retained session.
A program found on this `PATH` still runs inside Codex's sandbox and still
asks for approval where it did before: this makes programs findable and grants
nothing.

The maintainer verified in an acceptance test with a real agent session on
the `codex-chatgpt` route with adapter 2.5.0 that the child's `PATH` holds the
operator's directories behind the runner bin, that the operator's tools
resolve and run without a `PATH` set by hand, and that `RUSTUP_HOME` is the
operator's. `extra_path`, `env_allow`, minimal mode and the receipt lines are
covered by tests with temporary directories only.

The project configuration pins adapter version `2.12.1` exactly, and the root
`package-lock.json` records its transitive graph and registry integrity. The runtime reads
the installed package metadata and rejects metadata that does not declare
version `2.12.1`.

On start and autostart routes, the launcher considers `DYFJ_NODE_PATH` first and
otherwise asks ambient `PATH` for Node. It projects the optional executable
grant only when that candidate is already an absolute, delimiter-safe regular
file that the invoking account can execute; launcher-level rejection leaves the
Codex route unavailable. At profile construction for a Codex turn, the runtime
separately checks the selected path's file mode and canonical delimiter safety;
these checks are non-atomic, the selected path remains unpinned, and a
validation failure rejects that turn. Workbench trusts the explicitly supplied
or implicitly discovered executable but does not execute an identity probe or
attest that the binary is Node.js. Workbench then invokes that selected path
with the pinned adapter entry path.

Authenticate the dedicated home once before using the route:

```sh
cd prototype
npm run codex-chatgpt-login
```

After ACP initialization and before `session/new`, Workbench asks the adapter
for `authentication/status`. The response must be an object whose top-level
`type` is exactly `chat-gpt`; a missing response or any other top-level type
fails closed. Workbench supplies no API-key or metered-provider fallback. Only
after that check succeeds does Workbench persist the profile-declared
`subscription_oauth` and `subscription_quota` labels, with
`runner_route_source=profile_declared` and the adapter-reported
`runner_auth_type=chat-gpt`. Those fields describe the external agent's access
route; the existing `authn_*` fields continue to describe the caller. Workbench
carries ACP's optional, unstable prompt-response usage and latest context-window
snapshot as separately labeled ACP evidence; it does not reinterpret those
values as native accounting or attest a model identity. ACP may also report
cumulative session cost, which remains distinct from native per-turn cost. The
pinned Codex adapter currently reports token/context usage on this subscription
route but no currency cost, so the terminal receipt says
`subscription quota (USD not reported)`. Workbench starts the adapter as a
dedicated process group after verifying the exact negative-PGID signal syntax
against an inert process group: a `/bin/sleep 30` child that the runtime starts
in its own group and kills once the check has run, so the runtime's run policy
names `/bin/sleep` beside `/bin/kill`. If the adapter leader is still active,
completion, error, timeout, and cancellation cleanup attempt to signal that
group. Signal subprocesses, process-group polling, child-status waits, and
stream-drain waits each have deadlines. A process-group termination failure is
thrown directly when no earlier primary failure exists; otherwise it is attached
as that primary error's cause. Stderr-drain cancellation destroys the owned
stream and suppresses late stream errors.

A sign-in that expires after that check still passes it; the adapter then
answers the prompt with ACP's `auth_required` error (JSON-RPC -32000), and the
turn fails with `The Codex runner's ChatGPT sign-in is missing or has expired.
Sign its home in again with cd prototype && npm run codex-chatgpt-login, then
retry the turn`. Any other JSON-RPC error the agent returns is reported by its
code only (`reported that the turn failed (JSON-RPC -32603)`), never its text.

Useful validation tasks:

```sh
npm test                  # repository aggregate gate (full green bar): node scripts/aggregate-test-gate.ts
npm run test:fast         # policy checks, typechecks, unit lane: the same with --fast
npm run test:schema
npm run validate-schema
npm run schema:equivalence    # fresh-install and upgrade paths match
npm run schema:codegen        # regenerate the DDL-derived row types
(cd prototype && npm run test:golden)    # golden characterization suite alone
(cd prototype && npm run test:file -- src/kernel/clock.test.ts)  # named unit test files
```

These diagnostics, examples and helpers are `prototype/package.json` scripts
that run on Node; the model diagnostics and the event check load
`prototype/.env` when it exists. Each one prints its usage with `--help`:

```sh
cd prototype
npm run verify-workbench-events      # one live turn, then check its journal events
npm run model-response-modes         # streamed vs non-streamed, local Ollama
npm run context-size-response        # small vs large context, local Ollama
npm run structured-output            # structured-output modes, local Ollama
npm run structured-output-streaming  # the same, streamed
npm run memory-recall-uat-fixture    # a fixture MCP memory server on loopback
npm run codex-chatgpt-login          # sign the Codex runner home in to ChatGPT
npm run smoke                        # print the Node version
```

Arguments after `--` reach the script, for example
`npm run structured-output -- --model mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit`.

The gate runs on Node (`node scripts/aggregate-test-gate.ts`, decision D32):
it starts each lane as a plain `node`, `cargo` or `dolt` process, from a
cleared environment with only the names it forwards, and holds no per-lane
permission sandbox. Its lanes run unsandboxed as the operator's user, as
product tests do. The TypeScript typecheck is the `typecheck.tsc` lane, over
every file the root `tsconfig.json` includes.

`npm test` first checks the npm install precondition: the root
`node_modules` that npm installed must match the root `package-lock.json`. The
lane compares npm's record of the install (`node_modules/.package-lock.json`)
with the lockfile, package by package and version by version, and checks that
each recorded package still has its `package.json` on disk; for the workspace
member, that is `prototype/package.json`. The `node_modules/dyfj-prototype`
link npm makes to it must be a symlink that resolves to exactly the member
directory the lockfile names, inside the repository, and npm must have
recorded the same target; a link into any other directory fails the lane. A locked optional package may be absent, since npm skips
builds for other platforms. When node_modules is missing or out of date, the
lane fails with `` run `npm ci` at the repository root ``. The lane only
reads: the gate never runs npm. It reports under `test.aggregate` and
also runs in `test:fast`. Then the gate runs a set of deterministic policy
checks, each reported under a stable check id, ahead of the test suites. The
policy checks, the retired-surface scan and the docs-only classification are
written to `node:` builtins and run as `node scripts/<check>.ts`. `subject.resolve` and
`subject.digest` bind the run to one immutable commit: in CI the workflow
supplies the exact commit and release-range base through `DYFJ_GATE_SUBJECT` and
`DYFJ_GATE_RANGE_BASE`, HEAD must match, the commit digest is recomputed from
the object bytes, and a missing or mismatched binding (or a dirty subject tree)
fails closed; a local run without the binding labels those checks explicitly
non-authoritative. `secret.tree` and `public.boundary` scan every tracked file —
tests, binary-looking payloads, and the scanner's own source included; there is
no allowlist and no path exemption — for secret-shaped values and for
operator-identifying material (non-example email addresses, absolute
home-directory paths). A tracked symlink is scanned as its link-target text,
never followed outside the repository. `secret.diff` separately scans what the
release range adds. `diff.whitespace` runs the `git diff --check` equivalent for
the range, `markdown.links` validates changed Markdown structure and
repository-relative links (external reachability is not checked), `shell.parse`
parses changed shell files with `bash -n` and fails closed if the parser is
unavailable, and `dependency.policy` rejects mutable dependency shapes: unpinned
workflow actions, `latest` installer URLs, scripts piped from the network into a
shell, a floating Rust toolchain, and, for each tracked `package.json`, a
dependency that is not an exact version, an `overrides` field (rejected until
a policy for overrides exists), a missing tracked
`package-lock.json`, or a tracked `.npmrc` that does not set
`ignore-scripts=true` and a `min-release-age` of at least 3 days. A workspace
member (`prototype/package.json`, named in the root's `workspaces`) is held to
its workspace root's lockfile and `.npmrc`, because npm installs it from
there; a tracked `.npmrc` or `package-lock.json` beside a member is rejected,
since npm would ignore it, and `workspaces` must list plain relative
directories, with no `.`, `..` or empty segment anywhere in the path. It also
checks `.github/dependabot.yml`: every tracked `package.json` outside a
workspace, and every workspace root, needs an npm update
lane for its directory, that lane must use the `increase` versioning strategy,
and the npm lanes must declare a cooldown of at least 3 days with no
dependency carved out by `include` or `exclude`. The repository runs on Node
alone, so the policy also fails on a tracked manifest or lock file of the
retired runtime at any depth, on a quoted specifier of a scoped package under
the `jsr:` scheme in tracked code or JSON, and on an update lane for that
runtime's ecosystem (`scripts/dependency-policy.ts` names each). `receipt.schema` runs the
`dyfj.assurance.receipt/v1` validator's tests (`scripts/assurance-receipt.ts`),
the fail-closed schema for the public v1 assurance evidence envelope contract.
Every scan diagnostic is value-free — rule id, path, and line only, never the
matched content — and the gate ends with one bounded machine-readable
`gate-status` JSON line listing each check id and result; a required check that
failed, was unavailable, or did not run can never compose into a passing status,
and interruption is reported distinctly from failure. A failing lane does not
stop the gate: every lane still runs, the gate lists each lane that failed
before the `gate-status` line, and it exits with the first failing lane's code;
only an interruption stops it early, and a run it stops reads `interrupted`
even after a failure. The `gate-status` line is
a bounded diagnostic of this run's checks, not an assurance receipt, and
validating the receipt schema generates no receipt. These are pipeline assurance
checks for this repository only: a green gate grants no Workbench runtime
capability and claims no remote review, acceptance testing, or publication —
private gates (disclosure review, independent model review, operator acceptance)
remain outside this repository.

After the policy checks, the gate runs the retired-surface scan, the sandbox
test policy check, the
`arch.imports` module-boundary check, the `runtime.neutral` ratchet, the
`ratchet.base` comparison of the ratchet lists with the merge base, the
`typecheck.tsc` lane, the prototype unit lane (`test.unit`: every
non-integration, non-golden test file, found by walking the tree in
`prototype/scripts/test-files.ts` and run unsandboxed under `node --test`), the
schema unit tests (`schema/validate-schema.test.ts`, `codegen.test.ts` and
`equivalence.test.ts`, which register with `node:test` and run under
`node --test` with the per-file handle check through
`scripts/run-node-test-files.ts`), the local model catalog check
(`schema/model-catalog.test.ts`, run the same way), current and
historical schema checks, `schema.codegen` (the row types in
`prototype/src/store/generated/rows.ts` regenerated from the DDL must match the
committed file) and `schema.equivalence` (`current/` + `catalog/` and
`history/` + `migrations/` must produce the same structure), non-ignored Rust
tests using offline SQLx metadata and
no inherited `DATABASE_URL`, an isolated-Dolt integration lane (every
`*.integration.test.ts`, found by file name, under `node --test`, including
UDS and MCP round trips), and the golden characterization lane
(`test.golden`). The
golden lane starts its own isolated Dolt fixture, a loopback OpenAI-compatible
model server and a loopback Linear MCP server, runs the engine server and the
`dyfj` CLI as child processes, and compares normalized captures (stream frames,
RPC responses, rendered CLI output, and every `events` and `sessions` row a
scenario writes) with the snapshots committed under
`prototype/testing/golden/snapshots/`. The golden suite registers with
`node:test`, so it runs under `node --test` with the per-file handle check and
no permission sandbox. Only an update may write a snapshot: `--update` reaches
the test process as `DYFJ_GOLDEN_UPDATE=1`, and every snapshot write goes
through one function (`prototype/testing/golden/snapshots.ts`) that throws
unless that variable is set. A plain run fails on a missing or changed snapshot
and writes nothing. The harness starts
the engine server and CLI on the `node` running the suite, as the launcher
does: the engine as plain `node`, the CLI under the client's permission flags,
both read from `prototype/src/config/runtime-policy.ts`. Outside Windows, each
lane runs in a process group
of its own, which the gate tears down (TERM, a short grace, then KILL) when the
lane ends or the gate is interrupted, so a test's same-group child processes do
not outlive its lane. Windows has no POSIX process groups, so there the gate
signals only the lane leader and a lane's descendants are not covered. The
three test lanes (`test.unit`, the isolated-Dolt integration lane and
`test.golden`) are also supervised, as `specs/notes/test-supervision-evidence.md`
decides. Each has a deadline (120 s, 900 s and 900 s; `DYFJ_TEST_BOUND_SEC`
overrides all three in whole seconds, up to 2147423): past it the gate tears
the lane down as on an interruption and fails it with a message naming the
deadline. The gate starts each test-lane runner directly as its group's leader,
on Node (`node scripts/run-unit-tests.ts`,
`node scripts/isolated-dolt-integration.ts` and `node testing/golden/run.ts`
under `prototype/`), and hands it a backstop 60 s past that deadline and a lane
token, which an idle same-group token carrier, a `node` child of the runner,
holds on its command line for the whole run. When all of its work is done, the
runner stops its own process group (TERM, then KILL to whatever is left after
2 s), so a same-group descendant does not outlive the lane even if the gate was
killed. The lane helpers exit when their parent dies. The gate hands each
runner its own pid (`DYFJ_LANE_PARENT_PID`), and the runner checks as it
starts, then every 200 ms, that its parent is still that pid; once it is not,
even if the gate died before the runner started, the runner ends the step it
is waiting on and stops its group, as when a test hangs past its backstop. A
runner still running 30 s after either stops its group and exits regardless.
The carrier checks the same way that its parent is still the runner whose pid
names the group, and once it is not, it stops the group itself and exits. If
the group stop cannot list processes (`ps` fails), it does not take the group
for empty: it says so on the lane's output and KILLs the whole group, which
fails the lane. So a gate, or a gate and its runner, killed outright leaves no
lane process behind. The one case this does not cover is a carrier killed
outright as well: its group then holds no token, and a later gate run cannot
recognise it. The
gate records each running test lane's group and token under
`$HOME/.dyfj/run/gate-lanes/`; at its next start it stops a group left behind
by a gate that is no longer running, but only when a live member of that group
still carries the lane token on its command line, so a reused process or group
id is never signalled. The integration lane owns a
temporary Dolt repository and SQL server, with cleanup on normal completion and
handled failure. SIGINT and SIGTERM request cooperative cancellation; the direct
lane process receives SIGTERM followed by a bounded wait and possible SIGKILL.
The Rust tracer test retains its manual-run `.env` loader, but the fixture's
explicit `DATABASE_URL` takes precedence, so the lane does not use the
operator's Dolt database. It requires Node 26, Dolt, and the pinned Rust
toolchain.

Product tests run on `node:test` only (decision D32, `specs/03-testing.md`
§1). Each discovered file goes by its path and content
(`prototype/scripts/test-files.ts`): every file runs under `node --test`, one
process per file, and a file anywhere that calls the retired runtime's test
function or imports `@std/testing/bdd` fails discovery, naming the file. The
files preload a per-file handle check (`prototype/testing/node-handle-check.ts`):
a file that leaves a server, socket, timer or child process live after its
last test fails, with the file and the leaked resource types named, and its
process exits so the run cannot hang. It first waits for the file's own
stdout and stderr to flush, so the runner's in-flight output to its parent is
not reported as a leak, and the exit waits briefly so the runner's report of
the file's tests is not cut off. The check is per file, coarser than a
per-test sanitizer. Each runner fails unless `node` is Node 26, reports an
empty Node subset as `0 files`, and prints a count line for its Node files
(`test.unit node --test: ok | 52 passed | 0 failed | ...`), parsed from the
run's TAP summary, so tests cannot drop from a lane's output unnoticed. `node --test` and its per-file processes
stay in the lane's process group, so the lane deadline and group stop reach a
hung Node test file. Under `node --test`, tests run without a permission
sandbox.

`arch.imports` (`scripts/arch-imports.ts`, reported under `test.aggregate`)
runs on Node (`node scripts/arch-imports.ts`, decision D32) and builds the
module graph of every module under `prototype/src`, `prototype/mcp`,
`prototype/scripts`, and `prototype/diagnostics` itself
(`scripts/arch-imports-graph.ts`): static imports, re-exports, and dynamic
`import()`, with type-only edges (`import type`, `export type`,
`typeof import()`) marked. Each module is parsed by
`scripts/arch-imports-parse.ts`: Node's `module.stripTypeScriptTypes` in strip
mode, which keeps every offset, line and column, then `acorn`, an exact-pinned
root devDependency, as ESTree. What stripping erases in type positions
(type-only imports, import types, string literal types) is read back from the
erased spans with `acorn`'s tokenizer. A relative specifier resolves to the
file it names, extension included; a bare or `node:` specifier is a package
or builtin, not an edge. Every `import()` expression, literal or not, is also
reported on its own, so a dynamic import of a module the same file imports
statically is still seen. It maps each module to the target layer in
`specs/01-architecture.md` §3 (modules not yet moved are mapped by name in
`scripts/arch-layers.json`) and checks import cycles, upward and non-listed
same-layer edges, the `cli/` allow-list, and dynamic local imports, literal or
not. It confines environment access to the declared configuration surface:
`process.env`, and the retired runtime's env object, may be read only in
`prototype/src/config/`
(through its `Env` port) and in the `prototype/scripts/` tooling, a legacy
module mapped into `config` by name gets no exemption, and every `DYFJ_*` key
named anywhere under the lane's roots must be declared in `CONFIG_SCHEMA`. It
also confines the Dolt driver and SQL writes to the store port
(`specs/02-data-layer.md` §2): `mysql2` may be imported only from
`prototype/src/store/`, and a string literal that begins with an SQL write
statement may appear only in the store's journal; the isolated-Dolt test
fixture under `prototype/scripts/` is the one justified exemption from each.
The write rule sees statements written as literals. The `mysql2` confinement
keeps any other SQL inside `store/`, and inside it the readers get only a
handle that runs a single `SELECT`, so only the journal can write. Each
exemption is named, with its justification, in `scripts/arch-layers.json`. A
module that fails to parse, or a local import that does not resolve to a
file or names a module that fails to parse, fails the lane. It runs in ratchet mode: current violations are recorded in
`scripts/arch-imports-baseline.json`, and the lane fails on any violation not in
that baseline and on any baseline entry that no longer occurs, and the
`ratchet.base` lane (below) fails on any baseline entry that is not at the merge
base, with no override, so the baseline can only shrink. An intentional cycle is allowed only by a named entry in
`scripts/arch-cycles.json` (empty today) that lists its exact edges, each of
which must lie inside an import cycle, a justification, and an existing test
file; an entry exempts its edges from the cycle and dynamic-import rules only,
never from layer direction or the `cli/` allow-list. Deep imports that bypass a
`mod.ts`, modules over 600 lines, and functions over 150 lines are reported
without failing. The size limits of `specs/prd/PRD-11-runtime-decomposition.md`
R2 fail the lane: a runtime module (any unit not marked `outside`, so not
`prototype/scripts/` or the diagnostics) over 1,000 lines, or a function in one
over 200 lines, unless `scripts/arch-size-exceptions.json` names it with its
reason and the size it may not exceed. The module limit also covers the Rust
crates: the `.rs` files under `core/` (regular files and symlinks that resolve to
files; symlinked directories below `core/` are skipped) are held to 1,000
lines, skipping any `target/` directory beside a `Cargo.toml`, with no function limit for Rust, and the three REPL modules already over
it are recorded in the same list. An excepted module or function that
grows past its recorded size fails the lane, a recorded size may rise only with
a `growth_reason` the `ratchet.base` lane accepts (below), and an entry for one
back under its limit fails the lane until it is removed (`scripts/arch-imports-size.ts`; its function spans come
from a small best-effort tokenizer, and a function is matched by its file and
reported name). After an intended reduction, regenerate the
baseline with
`node scripts/arch-imports.ts --write-baseline`. The checker's own tests
(`scripts/arch-imports.test.ts`) register with `node:test` and run in the
"Architecture import rules tests" lane through `scripts/run-node-test-files.ts`.

`runtime.neutral` (`scripts/runtime-neutral.ts`, reported under
`test.aggregate`) is the ratchet that kept the move of the TypeScript tier to
Node.js (decision D32) from regressing, and now keeps the retired runtime out.
It counts each whole-word reference to that runtime's global object
(identifier boundaries, comments and strings included) in every git-tracked
`.ts` file, so a member access, an optional chain, an index, a value passed on,
a destructuring and an alias all count, and compares each file's count to `scripts/runtime-neutral-exceptions.json`, one `{path, count, reason}`
entry per file with references. The ratchet is exact. The lane fails on a file
with references and no entry, on a count above its entry, on a count below its
entry (the entry must be lowered in the same change, so a port leaf's drop
shows in its diff), on an entry whose file is gone or has no references, and on
a malformed or duplicate entry. It prints one report line on every run, with
the reference and file counts. No reference remains, so the list is `[]`, and
any new reference fails for want of an entry. The lane and its test are
written to `node:` builtins only. It reads the repository and runs `git`.

`ratchet.base` (`scripts/ratchet-base.ts`, run as `node scripts/ratchet-base.ts`
and reported under `test.aggregate`, in the full gate and `test:fast`; a
docs-only pull-request run skips it, because a Markdown-only change cannot
change any of the lists it reads) checks
the ratchet lists against the merge base, which the lanes above cannot do:
they compare each list with the tree in the same checkout, so on their own a
change could raise an entry together with the code that needs it. It compares
`scripts/runtime-neutral-exceptions.json`, `scripts/arch-size-exceptions.json`
and `scripts/arch-imports-baseline.json` with the same files at the merge base
of HEAD and `DYFJ_GATE_RANGE_BASE`, which CI always binds. Without that binding
it uses the merge base of HEAD and `origin/main`, and says it is the local
fallback; every run prints the base commit and how it was found. An entry of
the first two lists whose `count` or `lines` rose, or that is not at the base,
fails unless it carries a `growth_reason` that is a non-empty string and is new
in this change (it differs from the entry's `growth_reason` at the base); each
accepted growth is printed with its reason, so it is visible to review. Any
arch-imports baseline entry that is not at the base fails, with no override:
the baseline is empty and stays so. When no base can be found (no
`origin/main`, or a shallow clone without the shared history) the lane fails
closed in CI and reports a skip locally.

`typecheck.tsc` (reported under `test.aggregate`) runs `tsc --noEmit` from the
root npm workspace's `typescript` devDependency (7.0.2) with Node's types
(`@types/node` 26.6.5), over the root `tsconfig.json`: `prototype/src`,
`prototype/testing`, `prototype/examples`, `prototype/mcp`,
`prototype/diagnostics`, `prototype/scripts`, `schema/`, `contracts/` and
`scripts/`, with `strict`, `module`/`moduleResolution` `nodenext`,
`verbatimModuleSyntax`, `allowImportingTsExtensions` and
`erasableSyntaxOnly`. The command is
`node node_modules/typescript/bin/tsc --project tsconfig.json` from the
repository root, and it runs in the full gate and in `test:fast`. It is the
gate's only typecheck, over every file the include list names. TypeScript 7 is
the native compiler: the `typescript` package ships its `tsc` binary through
per-platform optional packages (`@typescript/typescript-<os>-<arch>@7.0.2`),
each locked with an integrity hash in the root `package-lock.json`. npm
installs only the one for the running platform (`darwin-arm64` on the macOS
CI runner, `linux-x64` on the Linux one), and with install scripts off it runs
nothing at install time; none of them declares an install script.

Node runs TypeScript by stripping types without transforming code (decision
D32), so `erasableSyntaxOnly` rejects syntax stripping cannot erase: a
constructor parameter property (`public`, `private`, `protected`, `readonly`
or `override` on a constructor parameter), `enum`, `namespace` with values,
and the like, as `TS1294`. `scripts/typecheck-tsc.test.ts` pins that rejection
with a parameter-property fixture. To fix a violation, declare the field in
the class body and assign it in the constructor. This replaces the former
`erasable.syntax` lane.

The Node load probe (`scripts/node-load-probe.ts`) is a manual check, not a
gate lane, until the gate tooling runs on Node. Run it by hand from the
repository root with Node 22.18 or later: `node scripts/node-load-probe.ts`.
It imports each git-tracked non-test module under `prototype/src`,
`prototype/testing` (shared test support) and `contracts/` only, and reports
each one. Test files are those test discovery recognises (`isTestSource` in
`prototype/scripts/test-files.ts`). It resolves npm packages the way Node
does, from the repository root's `node_modules`, which `npm ci` at the root
installs. The golden lane's runner (`prototype/testing/golden/run.ts`) runs
on Node and does nothing when imported, so it loads like any other module.

The same aggregate command runs remotely: a GitHub Actions workflow
(`.github/workflows/gate.yml`) executes `npm test` from a clean checkout
on pull requests and pushes to `main`, with a read-only token, no secrets, and
the subject/range binding described above. It can also be dispatched manually
on any branch (`workflow_dispatch`) with the same token and no secrets; a
manual run has no push or pull-request base, so the caller supplies the
release-range base as the required `range_base` input. Its stable check name, `full-gate`,
is the intended branch-protection required check. On a pull request whose
release range changes Markdown files only (every changed path, deletions
included, ends in `.md`; rename detection is off, so a file renamed to a `.md`
name does not count), the gate runs only the policy lanes — `subject.resolve`,
`subject.digest`, the retired-surface scan, both public-safety tree scans,
`secret.diff`, `diff.whitespace`, `markdown.links`, `shell.parse`,
`dependency.policy` and `receipt.schema` — and the two contract lanes, whose
closure report reads the `closure-claim` markers in the Markdown. The contract
package tests run under `node --test` through the shared Node runner; the
closure-report comparison runs as `node` and writes nothing. It names
every lane it skips before it starts, and its `gate-status` line reads
`"mode":"docs-only"`. The
classification (`scripts/change-scope.ts`, keyed on `GITHUB_EVENT_NAME`) runs
inside the repository-owned command rather than as a workflow path filter, so
both jobs still report a status and the required checks can pass. A push to
`main`, a manual dispatch and every local run keep the full gate, so anything a
docs-only pull request skipped is still checked on `main`. A second job,
`macos-portability`, runs the same command on a macOS runner so process,
filesystem, and runtime portability are observable. The workflow pins its two
third-party actions (checkout and setup-node) by full commit digest (watched
by Dependabot), installs Dolt 2.3.1 from an exact-version release URL — never a `latest` URL,
never a script piped into a shell — and checks each downloaded archive against a
SHA-256 digest committed in the workflow before it is unpacked or executed.
Those digests are repository-owned and never fetched at run time: a checksum
file served by the same origin as the archive proves nothing against an attacker
who controls that origin. The exact-version URL and the reported tool version
remain as secondary evidence, not as the integrity control. Release signatures
are still not verified, and the dependency manifest declares that gap. The Rust
toolchain is installed from the exact pin in `core/rust-toolchain.toml`. Each
job then installs the exact Node release `.node-version` names (26.11.1),
the repository's single Node pin, through the digest-pinned
`actions/setup-node` action, and runs `npm ci` at the repository root before the gate. For Node, the
evidence is that digest pin plus the exact version, not a repository-owned
archive digest.
Workflow-hygiene tests inside the gate assert those properties — including that
every downloaded archive has a committed-digest check between its download and
its unpack — so a drift in the workflow fails the gate itself.
`npm run test:fast` runs every deterministic policy check (including
`arch.imports` and `runtime.neutral`) plus the contract package checks, the `typecheck.tsc` lane and the
`test.unit` lane, reusing the production lane definitions verbatim for quick local
feedback; it is a convenience, not the green bar — `npm test`, locally or
in CI, remains the single full gate. Remote CI is authoritative only for the
public deterministic checks it runs.

The sandbox test policy (`scripts/sandbox-test-policy.ts`, reported under
`test.aggregate`) runs locally and in CI, in both the full and fast gates.
It parses test files and rejects `mkdtemp`/`mkdtempSync` calls rooted at a
literal `/tmp`, including joined paths and local constant references.
Fixture strings and comments are not calls. If a test must create its directory
under `/tmp`, put `// sandbox-test-allow-tmp: <reason>` immediately above the
call. An empty reason does not allow it.

Tests use `node:os` `tmpdir()`: the gate supplies a `TMPDIR` with enough room
for the longest Unix socket suffix. Tests need no `/tmp` fallback.
The check also rejects TCP `listen` calls with a loopback host, a numeric port,
or a `port` option unless an enclosing `test`, `it`, or `describe` has
`{ skip: await loopbackBindSkip() }`, imported from
`prototype/testing/loopback-bind.ts`. This child-process probe follows
`unixSocketBindSkip()`: only a bind refused with `EPERM` skips, the skip states
why, and CI never skips for that refusal. Other bind errors remain failures.
Source-code strings used as subprocess fixtures are outside the static check.

### Code scanning

The CodeQL workflow uses GitHub-hosted runners and the default query suite
for Actions, JavaScript/TypeScript, Python and Rust. It scans pull requests
opened, reopened, updated with new commits, or retargeted to `main` when
`main` is their base. Each push to `main` has its own scan. A weekly scan of the default branch is
scheduled for Mondays at 18:33 UTC.

### Dependency updates

Dependabot proposes weekly update PRs for three surfaces, configured in
`.github/dependabot.yml`: the npm workspace at the repository root (the root
`package.json` and its member `prototype/package.json`, locked by the root
`package-lock.json`; `typescript` among them ships native binaries through
per-platform optional packages, which the same lock and lane cover), the
Rust crate set under `core/` (`Cargo.toml` and
`Cargo.lock`), and the digest-pinned workflow actions under
`.github/workflows/`. The npm lane declares a `cooldown` of 3 days, so
a bot PR never proposes a release younger than the 72-hour floor that
`min-release-age` in the root `.npmrc` holds at install time. Dependabot's own
default cooldown is also 3 days, and cooldown does not apply to security
updates. The npm lane uses the `increase` versioning strategy, which rewrites
an exact pin to the new exact version, so a bot PR keeps the exact-pin rule.
`dependency.policy` checks all three properties. One npm package is excluded by
an `ignore` rule: `@agentclientprotocol/codex-acp`, because the `codex-chatgpt`
runner asserts an exact adapter version at launch and two test fixtures pin the
same string, so a bot bump cannot pass the gate; that adapter is upgraded
deliberately, pin and fixtures together, when external-agent work resumes.

The pins Dependabot does not cover are the Rust toolchain channel in
`core/rust-toolchain.toml`, the exact Node version in `.node-version`, and the
exact Dolt archive versions plus their committed SHA-256 digests in
`.github/workflows/gate.yml` (each digest appears twice per job: in the
archive check and in that archive's cache key). Applying a change to
those is intended to be a manual, operator-inspected step; the configuration
enforces neither the inspection nor who may change them. No gate check flags
them when they age, so keeping them fresh is a manual cadence. The
`dependency.policy` check enforces
pin discipline — exact versions, digests, and a declared 72-hour minimum
release-age floor for registry-published dependencies (for npm, also set at
install time by `min-release-age` in the root `.npmrc`) — but it detects no
staleness: freshness is the
operator's responsibility, not the gate's.

Before treating a Workbench model failure as a DYFJ problem, validate that the
selected local provider can actually generate, not just report health. For
oMLX:

```sh
curl -sS http://127.0.0.1:8000/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit","messages":[{"role":"user","content":"pong"}],"max_tokens":1}'
```

For MLX-LM Server:

```sh
curl -sS http://127.0.0.1:18080/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"mlx-community/Qwen3-Coder-30B-A3B-Instruct-8bit","messages":[{"role":"user","content":"pong"}],"max_tokens":1}'
```

For llama.cpp:

```sh
curl -sS http://127.0.0.1:8080/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"llama-cpp/qwen3.6-35b-a3b","messages":[{"role":"user","content":"pong"}],"max_tokens":1}'
```

For any other local server, name its own model and endpoint (the catalog trim
removed every Ollama row, so pick the slug you run):

```sh
curl -sS http://127.0.0.1:1234/v1/chat/completions \
  -H 'content-type: application/json' \
  -d '{"model":"<your-model>","messages":[{"role":"user","content":"pong"}],"max_tokens":1}'
```

This should return generated text. `/api/version`, `/api/tags`, and `/api/ps`
are useful diagnostics, but they do not prove the model runner can load.

To inspect the running Dolt SQL server without installing `mysql`, use Dolt as
the client:

```sh
DOLT_CLI_PASSWORD="$DOLT_PASSWORD" dolt --host 127.0.0.1 --port 3306 --no-tls \
  --user "$DOLT_USER" --use-db dolt \
  sql -q "SELECT event_type, session_id, trace_id FROM events ORDER BY created_at DESC LIMIT 5;"
```

### Build the core

```sh
cd core
cp .env.example .env       # set DATABASE_URL for local dev
cargo build
cargo run
```

A bare `cargo run` runs the Rust schema tracer bullet: it inserts a
`session_start` event through `dyfj_core::events::write()`, reads it back with
`events::read_by_id()`, and verifies equality. The ignored integration tests
exercise the same path when a live Dolt server is available:

```sh
cargo test -- --ignored
```

For a DB-free Rust compile/test pass using the committed `.sqlx/` cache:

```sh
SQLX_OFFLINE=true cargo test
```

`cargo build` and `cargo test` cover both workspace members. The REPL
front-end runs against a live Workbench runtime:

```sh
cargo run -p dyfj-repl
```

It resolves the socket as the runtime does (`DYFJ_SOCKET`, else
`$XDG_RUNTIME_DIR/dyfj`, else `~/.dyfj/run`). A multi-line paste arrives as one
prompt, which the TypeScript REPL cannot do. On an interactive terminal with `NO_COLOR` unset or empty, it visually separates
operator input from model replies (dim divider, bold-green `dyfj ❯ ` prompt and
bold input via `rustyline`'s `Highlighter`, dimmed activity/evidence/receipt
lines) and renders sanitised streamed and buffered replies through a
block-buffered `pulldown-cmark` terminal Markdown renderer with word-wrapping,
column-wrapped GFM tables (falling back to wrapped key-value rows on narrow
terminals), verbatim code blocks, and allowlisted OSC-8 links (omitting the
added SGR/OSC-8 styling and keeping `dyfj> ` when non-TTY or `NO_COLOR` is
set). It covers turns, approvals,
Ctrl-C cancellation, a live status line naming what a running turn waits on
(the model, or a tool call and its subject) with a clock, tool lines that name
what each call acted on and mark with `!` a call whose result reports a
problem (a non-zero exit, a timeout, a tool's `error:` reply), an evidence
summary from the runtime's tool frames before each receipt (failed commands
counted as failures, a command whose exit status was not reported marked `?`
and never counted as ok, files the file tools wrote, commands and their exit
status, files no command reported exit 0 after, calls that went wrong, or that
no tools ran, and a line saying the record does not check the reply's claims),
ACP tool calls on the external-agent route named in the status line, with
start lines and bounded input summaries when identified progress supplies them,
completion lines, and evidence as the agent reported it,
a per-turn receipt line with the turn's cost, the session's
spend as the runtime's envelope counts it, and prompt-cache tokens, a reason on
each failed tool call's `✗` line,
and the daily-driver commands `/model`, `/fast`, `/session`, `/friction`,
`/idea` and `/evidence`, and it refuses an unknown or unroutable `--model` before the first
prompt. `--session` and `/session switch` resume a session on the model it last
ran on (an explicit `--model` still wins at startup), name it on the posture
line, and refuse a recorded model that is no longer routable; a session with no
recorded model resumes on the configured default, and the posture line says so.
It survives a runtime restart: when the socket drops it says so, reconnects
with a backoff capped at 2 s until the runtime returns or the operator quits,
resumes the same session, and reports a turn the drop cut short as interrupted
and an open approval as cancelled, never answered. A bare interactive `dyfj` opens the Rust REPL when a `dyfj-repl` binary is
available (`DYFJ_REPL_BIN`, else `core/target/release/dyfj-repl` beside the
prototype, else `dyfj-repl` on `PATH`; build it with
`cargo build --release -p dyfj-repl`), both stdin and stdout are a terminal,
every argument is one it takes (`--model`, `--approve-paid`, `--fast`,
`--effort`, `--session`, `--workspace`, `--add-dir`, `--socket`), and neither `DYFJ_WORKBENCH_TIER` nor
`DYFJ_WORKBENCH_HINT` holds a value the TypeScript client applies (a tier of
0, 1 or 2; a hint of `code`, `chat` or `reasoning`), since only it reads them.
Otherwise, and with `DYFJ_REPL=ts`,
the TypeScript REPL opens as before. `DYFJ_REPL=rust` requires the Rust REPL
for an interactive session on a terminal and fails if it cannot run there;
piped or redirected input, subcommands, `-p` prompts and `--help` are
unaffected by `DYFJ_REPL`. The launcher passes the Rust REPL this socket's
autostart log path as `DYFJ_RUNTIME_LOG`, so it can show why a runtime it is
waiting for failed to start. From each batch of new log lines it shows the
runtime's `failed to start:` or `config:` line when the batch has one, else
the batch's last line that mentions an error.
See [`core/README.md`](core/README.md).

### MCP integration

The prototype exposes its memory substrate over MCP via
`prototype/mcp/server.ts`, which runs on Node 26 under Node's permission model.
Point your agent at it. Replace `/path/to/node` with `which node` and
`/path/to/dyfj` with the absolute path of your clone.

```json
{
  "mcpServers": {
    "dyfj-memory": {
      "command": "/path/to/node",
      "args": [
        "--permission",
        "--allow-fs-read=/path/to/dyfj",
        "--allow-net",
        "/path/to/dyfj/prototype/mcp/server.ts"
      ]
    }
  }
}
```

The `--allow-fs-read` grant scopes the server's reads to the checkout; the
file's shebang grants reads of every path, so prefer this command. See
`prototype/mcp/README.md` for what the permission model allows and what it
cannot narrow, and for per-client examples.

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

Document revisions only. Code and behavior changes are tracked in
[CHANGELOG.md](CHANGELOG.md).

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
