# Setup and Runtime Guide

Detailed prerequisites, repository setup, Dolt initialization, running Workbench, building the Rust core, and MCP integration. See the [root README](../README.md) for the quick start, decisions, and architecture overview.

## Prerequisites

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

## Set up the prototype

```sh
git clone https://github.com/bitspace-ai/dyfj
cd dyfj
npm ci
cp prototype/.env.example prototype/.env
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
([`docs/agents/rooms.md`](agents/rooms.md)). Feature branches, a linked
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
[Dolt users](../schema/README.md#dolt-users) describes, then set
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


## Initialize Dolt and apply the schema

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
[`schema/README.md`](../schema/README.md)):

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

## Run Workbench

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

### Working on the harness from inside it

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

### JSON-RPC seam over a Unix domain socket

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
[reasoning and output caps](../prototype/README.md#reasoning-and-output-caps)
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

On a terminal, the Rust REPL prints only failed external-agent calls by default.
`/activity on` or `DYFJ_ACTIVITY=on` prints the lines described here, output
that is not a terminal always has them, and `/evidence full` shows the last
turn's inputs, edits and latest plan afterwards (see `core/README.md`).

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
details arriving after a call's start line are not printed live;
`/evidence full` shows them.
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
external session identity. The pinned codex-acp 2.14.1 bundle advertises
`session/load` (durable resume was exercised with fixture tests and 2.5.0, not
yet re-exercised live on 2.14.1):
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
`@agentclientprotocol/codex-acp` **2.14.1** bundle; the real protocol parser and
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


## Build the core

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
ACP tool calls on the external-agent route named and counted in the status
line, with evidence as the agent reported it, a line for each call that went
wrong, and start lines, bounded input summaries and completion lines when
activity is on,
a per-turn receipt line with the turn's cost, the session's
spend as the runtime's envelope counts it, and prompt-cache tokens, a reason on
each failed tool call's `✗` line,
and the daily-driver commands `/model`, `/fast`, `/session`, `/friction`,
`/idea`, `/activity` and `/evidence`, and it refuses an unknown or unroutable `--model` before the first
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
See [`core/README.md`](../core/README.md).

## MCP integration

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
