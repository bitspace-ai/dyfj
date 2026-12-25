# DYFJ Prototype (TypeScript on Node)

This is the TypeScript prototype layer of DYFJ.

This layer contains working prototype code for Workbench CLI, the JSON-RPC/UDS transport seam, shared runtime execution, a local ACP-client foundation, memory, command routing, provider routing, budget tracking, session persistence, MCP, and tests. Stabilized components can move into `../core/` when the Rust boundary is worth the extra compile-time structure.

If you want to understand DYFJ's stance on why prototype-and-substrate coexist in the same repo, read the project README at the repo root, especially the Layer 0 stance on Rust as a moving boundary.

The [Rex MCP connector](mcp/rex/README.md) runs as a separate local process
and uses Workbench’s existing external MCP tool configuration.

## Run it

You'll need [Node.js](https://nodejs.org) 26 with npm: the runtime and the
`dyfj` CLI run on it, and the launcher refuses any other major version. npm
alone installs the npm dependencies. This directory is a member of the one
npm workspace at the repository root, so run `npm ci` at the repository root,
which holds the lockfile and installs into the root `node_modules`; rerun it
after any change to the root `package-lock.json`. The tests and the repository
gate run on Node too (`npm test` at the repository root).

```sh
(cd .. && npm ci)
./scripts/dyfj-launcher.sh
```

The earlier standalone in-process workbench CLI, with its launch tasks, is
removed; turns reach the engine only over
the Unix socket, through `dyfj` or the Rust REPL client in `../core/dyfj-repl`.
The bare `dyfj` invocation is the daily-driver path. It connects to the local
Unix-socket runtime and opens the streaming REPL; if no runtime answers, the
launcher starts one in the background and waits for it. On a terminal the REPL
is the Rust one in `../core/dyfj-repl` when its binary is built and the
arguments are ones it takes; `DYFJ_REPL=ts` keeps the TypeScript REPL (the
root README's "Build the core" has the details). Use `dyfj exec
"<prompt>"` for a one-shot turn, `dyfj status` to inspect the local runtime, or
`dyfj start` when you explicitly want to foreground the runtime. Link
`scripts/dyfj-launcher.sh` onto your `PATH` as `dyfj` to use it without the
path prefix; the launcher resolves its own symlink to find this directory.
It runs the client as `node --permission --allow-fs-read=* --allow-net
src/cli/main.ts`, except for `dyfj start` (and autostart's background start),
which runs as plain `node` and starts the runtime as plain
`node src/server/main.ts`; the root README's "Egress, spawn and environment
limits" section says why.

The launcher refuses a socket path longer than the platform allows before it
spawns the runtime. While it waits for a runtime it autostarted, it checks that
the process is still alive; once it has exited, the launcher prints the
runtime's last `dyfj runtime: failed to start:` (or `config:`) line from the
autostart log and the log path, instead of probing until it gives up with
`runtime is not answering`. The runtime's entry guard (`src/server/entry.ts`)
writes that line for a config error or any `DomainError`; the node:net adapter
raises `SocketPathTooLongError` (`src/transport/socket-failure.ts`) for a
socket path too long to bind or connect to, and `RuntimeListenError` for a
socket it cannot bind.

Inside the tool sandbox (srt sets `SANDBOX_RUNTIME=1` for each command it
wraps), the launcher does not autostart a runtime: the sandbox denies the lock
directory under `~/.dyfj`. A failed connect there (a refused, denied or
missing socket, not a timeout) is reported in one error line that names the
`workbench.models` tool, instead of the usual `dyfj start` advice.

A runtime the launcher autostarted belongs to the `dyfj` invocations that use
it: it stops on its own 10 s after its last client disconnects, through the same
shutdown as `dyfj stop` (warm ACP sessions and their children are closed, then
the store). A client that connects inside those 10 s keeps it, so back-to-back
`dyfj exec` calls share one runtime. A runtime started with `dyfj start` stays up
until `dyfj stop` or Ctrl-C. `dyfj start` holds the terminal until its runtime
has exited and leaves the terminal's modes alone, so Ctrl-C reaches the runtime
as a signal. A second Ctrl-C while the shutdown is pending prints what it is
waiting on; a third exits at once with status 130, without finishing the
cleanup. At boot the runtime records which code it loaded:
the checkout's git HEAD, read from the `.git` files without running git, and a
SHA-256 content hash of the files under `src/` (dotfiles and symlinks skipped;
`unknown` when either cannot be read). `dyfj status` shows it, along with open
clients and turns in flight, and says whether it matches the working tree. When
it does not, the REPL's posture line (TypeScript and Rust) warns
`runtime is behind the working tree`. Before an invocation that needs a runtime,
the launcher restarts a stale runtime it autostarted when the launcher is that
runtime's only client and no turn is in flight, and otherwise warns and leaves
it running. The runtime makes that check itself (`runtime/stop` with
`ifSoleClient`) and, when it stops, stops admitting connections in the same
step, before any cleanup; a client that connects after that is refused or
disconnected unserved, as after any stop. A runtime started with `dyfj start`
is never restarted for this. When
the Rust REPL binary at `../core/target/release/dyfj-repl` is older than a file
under `../core/dyfj-repl/src`, the workspace `Cargo.toml` files or `Cargo.lock`,
the launcher prints the `cargo build --release -p dyfj-repl` command; it builds
nothing itself.

`dyfj dev` is the variant for working on the harness itself, with the same
one-terminal shape. The launcher routes it to `scripts/dyfj-dev.ts` on plain
`node`, with the dev socket (`--socket`, else `$XDG_RUNTIME_DIR/dyfj/dev.sock`,
else `~/.dyfj/run/dev.sock`; `DYFJ_SOCKET` names the daily runtime and is not
read) and that socket's runtime log. It takes the arguments the Rust REPL
takes (`--model`, `--session`, `--workspace`, `--approve-paid`, `--fast`) and
refuses any other. It refuses to start when a runtime already answers on the
dev socket. Then:

- It builds the REPL with `cargo build -p dyfj-repl` (a debug build, into
  `../core/target/debug/`), starts a runtime on the dev socket with the real
  config and the real Dolt, and runs the REPL in the foreground. Every child it
  starts goes through the config unit's guarded spawn, with a run list of
  `node`, `cargo` and that REPL binary.
- The runtime's output goes to the dev socket's log under `~/.dyfj/log/`,
  held to what the autostart log is: the directory is set to 0700 and the
  file to 0600 whether or not they existed, a symlinked log is refused, and a
  log that cannot be made owner-only (another account's, say) stops the
  runtime from starting, with one line naming the path.
- The runtime runs in its own process group, so the terminal's Ctrl-C (the
  REPL's, to cancel a turn) never reaches it, and with the autostarted
  lifetime. The supervisor holds a connection to it, so it stays up while the
  supervisor runs; if the supervisor is killed without stopping it, the
  runtime stops itself 10 s after its last client, the REPL included, leaves.
  While that connection is open, the launcher's freshness check declines to
  restart it (`ifSoleClient` sees a second client); the supervisor owns its
  restarts.
- It watches `src/` and `../core/` with Node's recursive `fs.watch`, dropping
  editor scratch files, and takes each batch of saves 300 ms after the last
  one. `../core/target/` is not watched: `../core/`'s top level is watched on
  its own and each other directory recursively, so a directory added there is
  watched only after `dyfj dev` restarts. `scripts/dev-classify.ts` classifies the batch
  from the `arch.imports` module graph (`../scripts/arch-imports-graph.ts`),
  rebuilt for each batch: a module reachable from `src/server/main.ts` over
  value edges restarts the runtime; `contract/` and `transport/` restart the
  runtime and then the REPL; a test or fixture file, or a module only the
  TypeScript client reaches, restarts nothing; any other file under `src/`
  restarts the runtime. A file under `../core/` belongs to the Cargo workspace
  member with the longest matching directory (`cargo metadata`), and rebuilds
  the REPL when that member is `dyfj-repl` or a workspace crate it depends on
  by path; `Cargo.lock`, the root `Cargo.toml` and `rust-toolchain.toml` always
  do. Without `cargo metadata`, every `../core/` change rebuilds the REPL.
- A reload waits while `runtime/status` reports a turn in flight, and `/reload`
  in the REPL forces one now. A runtime restart goes through `runtime/stop`,
  then SIGTERM and SIGKILL to the runtime's process group if it has not exited
  in 10 s. The REPL shows `runtime reloaded (<n> files changed)` when it
  reconnects. A REPL rebuild asks the REPL to exit, then starts the new binary
  with `--session` and the session it was in.
- A REPL build failure changes nothing: the REPL and the runtime keep running,
  the first `error` line of the build is shown, and the next save retries.
- A runtime that boots on the working tree becomes the last good code
  (`scripts/dev-snapshot.ts`): `src/` is copied to a staging directory named
  for the process, the copy is kept only if its content hash is the
  `fingerprint.contentHash` the runtime reported (a save can land between the
  boot and the copy), and it is swapped in at `.dyfj-dev-last-good/` with a
  record of that hash, the time and the sha256 of `../package-lock.json`
  sampled just before the runtime was spawned. The
  copy sits beside `src/`, so the files the runtime finds from its own
  location resolve as they do from `src/`: the Codex ACP package from the
  directory above, the code fingerprint from the copy itself. Every
  `.dyfj-dev-*` directory is gitignored and outside every lane's roots
  (`scripts/dev-snapshot-exclusion.test.ts`).
- A runtime that fails to start (it exits, or does not answer in 60 s) is
  replaced by the last good code: `node .dyfj-dev-last-good/server/main.ts`,
  with the same args, env and socket, plus `DYFJ_DEV_BOOT_FAILURE`, the failed
  start's log output with repository paths made relative and the home
  directory as `~`. The REPL resumes on it. Before it runs, the copy is
  re-hashed against its record and the lock file compared; a mismatch refuses
  it with one line, and so does a missing copy, and the runtime then stays
  down while the REPL waits and shows the error from the log, as before. While
  the last good code runs, the next save of any file tries the working tree.
  A failed first start uses a copy from an earlier run if one passes those
  checks, and says it is from an earlier run; with none, `dyfj dev` exits.
- `/rollback` runs the last good code on purpose, for a runtime that starts
  but fails every turn; its `DYFJ_DEV_BOOT_FAILURE` says the operator rolled
  back. `/reload` or a save returns to the working tree.
- `DYFJ_DEV_BOOT_FAILURE` is a `dev`-domain key: declared in the config
  schema, never in the runtime's env grants, so the launcher never forwards an
  ambient value and only a runtime `dyfj dev` started as the last good code
  has it. The runtime sanitizes it again when it reads it
  (`src/context/dev-boot-failure.ts`: escape sequences, control and bidi
  characters stripped, capped at 2 KB) and `buildContext` adds it to each
  native loopback turn's system prompt (a turn on any other transport, or none,
  gets nothing) as a labelled block of local diagnostic output,
  framed as data and not instructions, with a `dyfj dev boot failure` line
  under the receipt's context sources. External-agent turns do not carry it.
- Quitting the REPL stops the runtime and ends `dyfj dev` with the REPL's exit
  status. SIGTERM or SIGHUP to `dyfj dev` stops both.

The supervisor talks to the REPL over a socket pair on the REPL's descriptor 3
(`DYFJ_DEV_CONTROL_FD`): the reload reason and an exit request go down, the
session id, `/reload` and `/rollback` come up. Under the channel, the REPL's
freshness warning says the runtime is the last good code or a reload still
pending, and that a save retries the working tree, instead of naming the
autostarted lifetime. When one change reloads the runtime and the REPL, the
new REPL is started with the reason in `DYFJ_DEV_RELOADED` and prints a single
`runtime and REPL reloaded (...)` notice. `scripts/dev-supervisor.ts` holds the reload
state machine over ports, so its timing is tested on a fake clock.

The local default is Qwen3 Coder 30B-A3B 8-bit served by [oMLX](https://github.com/jundot/omlx) (catalog slug `mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit`), reached through its OpenAI-compatible endpoint on `http://localhost:8000/v1` with a 262,144-token context window and an 8,192-token max output budget (matching the `--`-separated model ID and `max_model_len` observed from a default oMLX installation serving `mlx-community/Qwen3-Coder-30B-A3B-Instruct-8bit`; exact values depend on the operator's oMLX configuration and installed model). When oMLX is configured with API-key authentication, declare `OMLX_API_KEY` under `[secrets.pointers]` in `~/.dyfj/config.toml` (or export it in the environment); when set and non-empty after trimming, the OpenAI-compatible adapter requires the trimmed key to be printable ASCII with no whitespace, requires rows with `provider: "omlx"` to use an `http:` base URL targeting parsed hostname `localhost` or `127.0.0.1` on effective port `8000` with no `@` in the authority and no `?` or `#` delimiters (failing closed otherwise), and sends `Authorization: Bearer <trimmed>`. When unset or blank after trimming, no `Authorization` header is sent; rows with other local providers (`mlx-lm`, `ollama`, `llama-cpp`) do not read `OMLX_API_KEY`.

The default catalog no longer ships `llama-cpp` (`http://localhost:8080/v1`), Ollama (`http://localhost:11434/v1`), or MLX-LM Server (`http://127.0.0.1:18080/v1`) rows, though all three remain supported local providers in the OpenAI-compatible adapter and static loopback egress allowlist: insert a row into `models` and select it with `--model`, set `[companion] default_model` in `~/.dyfj/config.toml`, or mark the oMLX row `active = FALSE` in `models` so your Tier 0 row becomes the bare-turn fallback.

Workbench also carries a built-in row for the local default above and adds it when the catalog has no row for it. A catalog row set inactive stays out of routing and the model picker; the built-in row does not replace it. The Tier 0 local preference order selects whichever candidate carries `mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit`, and otherwise falls back to the first active Tier 0 candidate.

Agent-tool turns default to a soft limit of 32 steps. Every entrypoint accepts `DYFJ_MAX_TOOL_STEPS`; the UDS engine also loads `[agent].max_tool_steps` from `~/.dyfj/config.toml`. Values are integers from 1 through 256, and the environment value takes precedence. That limit is soft: after each tool step the turn's step budget (`src/engine/step-budget.ts`) weighs the step against its progress and its spend. Once a turn reaches its limit, a step that made forward progress — a call not already made this turn that did not fail, or a successful write or edit — extends it by half the soft limit, never past `[agent].max_tool_steps_ceiling` (`DYFJ_MAX_TOOL_STEPS_CEILING`, default 128). A step that made no progress extends nothing: it counts toward a stall streak, and two in a row stop the turn there; at the current limit a single unproductive step also ends the turn, since there is no chunk left to extend. A turn whose turn or runaway spend is already used stops before extending. Extension is on by default; `[agent] step_extension = false` (`DYFJ_STEP_EXTENSION`) restores the fixed limit exactly, with no `step_budget` event and the receipt it always printed. Each decision is one durable `step_budget` event carrying the soft limit, the ceiling, the effective limit, the step, whether it was productive, and the decision. The final receipt reports `Tool steps: used/limit` and marks when tool use ended; past the soft limit it adds `(soft N, stopped: <reason>)`, and a turn the budget stopped is named for what stopped it rather than as a limit reached. At the limit, the runtime makes a call that offers no tools and asks the model for a handoff (done, next, uncommitted state); if that call fails or a budget gate stops it, the turn ends on a runtime notice of its last tool calls. A session sets its own limit with `--tool-steps N` or `/steps N`, up to the ceiling, which the runtime refuses a value above; that number is a hard cap, so the turn stops there whatever its progress and the posture line reads `(ceiling M, hard cap)`.

The receipt line adds `cached N%` when a provider reports cache traffic: the share of the turn's input read from the prompt cache. The turn result's optional `tokens.steps` lists each agent-loop provider call whose usage was recorded (purpose, fresh input, cache read, cache write, output and cost), and `/receipt steps` prints one line per listed call of the last turn in both REPLs. A call that failed before returning usage is not listed.

With no configured companion default, a bare turn uses the registry's local
default. The operator can instead configure a hosted companion default or
select a hosted model listed by `dyfj models`. Paid inference requires approval
on a loopback session through `--approve-paid`, `/model <slug> --approve-paid`,
or the standing `[paid].approve_paid_default` posture. Ordinary approved calls
inside the configured spend limits run without another budget prompt; a call
that crosses limits asks once per check, naming every limit it crosses, and
non-loopback callers fail closed. `/budget` in either REPL shows the limits,
and `--budget-turn`, `--budget-session`, `--budget-day`, `--budget-per-call`
and `--budget-runaway` set them for one session. Every call is receipted with
cost and prompt-cache telemetry. On the hosted OpenAI-compatible providers the
cached share of the prompt is reported apart from input and priced at the
catalog's cache rates, or at the input rate when a row has no cache price.

Each hosted provider fails closed without its credential. The recommended
credential posture is to declare pointers under `[secrets.pointers]` in
`~/.dyfj/config.toml`; `dyfj start` resolves them into the runtime environment at
boot, without storing secret values in the config file. An already-set env var
wins. See the root README's "Hosted inference" section for the resolver shape,
isolation, and fail-closed behavior.

Configured external MCP tools join the same session-first resolution batch but
use a separate `[secrets.named]` map. A successful probe lets the bounded
followers run; a generic resolver is not guaranteed to share authentication
between subprocesses. Named credentials remain in memory and are not projected
into environment variables. `[[mcp.servers]]` currently accepts only strict MCP
`2026-07-28` Streamable HTTP servers with bearer authentication. Each registered
tool must be both discovered and named in the server's configured `tools`
allowlist; boot names each configured tool that is not offered or whose schema
is rejected, with the reason, and `dyfj status` repeats those lines. Read tools
may be configured with `approval = "allow"`; every
`write_external` tool requires `approval = "ask"`. Set
`minimum_clearance = "loopback"` to withhold a server's tools from remote-clearance turns,
or `"remote"` to declare eligibility on both transport clearances. The current
boot integration is the UDS daily-driver runtime. Use `dyfj start` so the launcher
can derive the configured host grants. The complete configuration, trust,
result-framing, and receipt-redaction contract is in the root README under
"Configured external MCP tools."

Both `save_issue` and legacy `create_issue` are reserved across configured servers.
Configure exactly one with the Linear binding; search/fetch mappings are rejected.
Both expose only local `mcp.<server>.create_issue`. Calls to `save_issue` omit `id`,
patches and template fields, so this binding grants creation only. Boot diagnostics give fixed withholding reasons for a missing
binding, missing discovered tool, or unsupported schema. The native runner
exposes it
only when that server also has a valid loopback-only `linear_issue_creation`
binding with one fixed team ID and an exact project-name-to-ID allowlist. Local
validation requires title, description, project, and priority; related issue
identifiers are optional. Description length is at most 16,000 UTF-16 code units.
Schema validation precedes approval, with relation count checked before individual
items; distinctness is checked after approval but before any connector call. For valid arguments, the connector
receives configured IDs, never a model-selected team
or project ID. Each connector write requires operator approval. A validated success returns and
persists only the issue identifier; transport or response ambiguity is not
retried and requires reconciliation. Bare ACP sessions, a REPL command, and an
`/idea` file workflow are not part of this surface. See the root README for the
configuration and exact local limits.

The operator commands are:

```sh
dyfj                      # streaming multi-turn REPL; autostarts the runtime
dyfj exec "Summarize this repository"
dyfj --model codex-chatgpt/gpt-6.1-terra --approve-paid --fast exec "Fast one-shot turn"
dyfj --model codex-chatgpt/gpt-6.2-sol --approve-paid --effort xhigh exec "Plan this change"
dyfj --workspace ~/work/main-repo --add-dir ~/work/other-repo --add-dir ~/notes:ro
dyfj --runner fixture exec "Exercise the local ACP fixture"
dyfj --runner codex-chatgpt --approve-paid exec "Inspect this repository"
dyfj status
dyfj stop
dyfj models
dyfj sessions
dyfj sessions show <session> --events [--json]
```

Inside the REPL, `/session` prints the current session id, `/model` shows or
switches the active model (with optional `--fast` or `--no-fast`), `/fast [on|off]`
toggles the fast speed tier for supported models,
`/effort [low|medium|high|xhigh|default]` shows or sets the reasoning effort of
the session from the next turn, on a model whose catalog row supports effort
control (see the root README),
`/friction <sev> [--escaped] <text...>` posts a numbered daily-driver friction
entry through the configured Linear MCP tools, and `/quit` or `/exit` quits
cleanly. `/idea mark|list|show` marks and reviews candidate ideas for the
session, and `/packet draft|list|show` drafts work packets from them; both are
held in the runtime's memory only (see the root README's UDS method notes).
`/friction last` shows only the last successfully posted receipt from
the current REPL. Its posted `Context:` line contains exactly the model slug,
workspace basename, and previous slash command when one exists; the slash
command is capped at 120 characters with a visible `…` marker, and free-text
prompts and absolute workspace paths are never posted.

The HTTP peer server is retired. UDS JSON-RPC is the only seam (`dyfj`); a remote or browser surface returns later as a thin gateway client of that seam.

The launcher's background runtime and `dyfj start` both serve the JSON-RPC seam
over a Unix domain socket, the canonical `loopback` transport, on Node:

```sh
dyfj start
```

It serves a duplex JSON-RPC 2.0 protocol — read methods for `runtime/liveness`,
`runtime/status`, `surface/snapshot`, `models/list`, `sessions/list`,
`sessions/inspect`, `events/query`, `ideas/list`, `ideas/get`, `packets/list`,
`packets/get`, `tools/list`, and `tools/inspect`; `runtime/stop`; the narrow
operator-approved `friction/post` method; `ideas/mark` and `packets/draft`; plus
streaming `turn` and cancellation `turn/cancel` methods — over a socket resolved
from `DYFJ_SOCKET` (else `$XDG_RUNTIME_DIR/dyfj`, else `~/.dyfj/run`), running
the shared turn core. `runtime/status` also reports the runtime's code
`fingerprint` (`{ head, contentHash }`), its open `clients` and its
`inFlightTurns`; `runtime/stop` with `{ ifSoleClient: true }` answers
`{ status: "declined", reason }` instead of stopping while another client is
connected or a turn is in flight. Clients that predate these fields ignore them.
`friction/post` accepts
`{ severity, escaped, text, context?: { sessionId, model, workspace, command } }`
and returns `{ number, escapeNumber?, commentId, firstLine }`. The resulting
`Context:` line contains exactly the model slug, workspace basename, and
previous slash command when one exists; it never contains a free-text prompt or
absolute workspace path. It reuses the configured `linear.get_issue`, `linear.list_comments`, and
comment-write command policies and their redacted tool-call receipts. The write is
either `linear.create_comment` or `linear.save_comment`, whichever the configured
server exposes. Comments come from `list_comments`, which is paged; the read follows
the continuation shapes it recognises to the end or fails, because the next number is
derived from the highest one already present and a partial read could reuse a number
that exists.
Set `DYFJ_FRICTION_ISSUE_ID` on the runtime to identify the operator's
friction-checkpoint issue; `friction/post` fails at the `configuration` stage
when the variable is unset or blank. `runtime/status` includes grouped method
catalog metadata for client surfaces.
A second client, the Rust REPL front-end in `core/dyfj-repl`, speaks the same
protocol for interactive turns, approvals and `turn/cancel`, and for the
`/model`, `/fast`, `/session`, `/friction` and `/idea` commands (`models/list`,
`sessions/list`, `sessions/inspect`, `friction/post`, `ideas/mark`,
`ideas/list`); `sessions/inspect` also reports the session's recorded model,
which the Rust REPL restores on `--session` and `/session switch`; see
[`../core/README.md`](../core/README.md). The engine-free `dyfj` CLI reaches the
read methods over it with `dyfj models`, `dyfj sessions`, and
`dyfj sessions show <session> --events [--json]` (which reads up to 1,000
events from `events/query` over the socket and prints each projected turn's
first-line previews of the persisted `session_start` content and last
`agent_response` or `model_response` content after control-character stripping,
credential-shape scrubbing, and 200-byte clipping, its reconstructed
tool-evidence summary line, and its ordered tool events with their outcome,
tool name, and, when present on the projection, kind, title, status, gap reason
code, and 240-byte checked input preview for both external-agent and native
turns); after a TTY-backed
UDS turn connects, Ctrl-C sends `turn/cancel` for REPL and one-shot turns, while pre-connection and non-TTY
SIGINT behavior remains unchanged. After an autostarted server installs its
SIGINT handler, when cancellation is the terminal outcome after the active
provider or tool operation settles, the turn stops without stopping the runtime;
a REPL allows another turn on the same session, while a one-shot exits with its
interrupted receipt. An independent provider or protocol error that settles
first remains an error rather than being masked. The launcher grants the
concrete Unix-socket permission at runtime so custom `DYFJ_SOCKET` /
`XDG_RUNTIME_DIR` paths keep working.

External-agent `agentProgress` frames are ephemeral display data. Tool frames
use the evidence accumulator's merged title, name, kind and status after each
patch; the accumulator's recording rules are unchanged. With a usable call ID,
only first sight, a changed received title or a changed status emits a frame. Optional
`toolCallId` and `toolKind` are bounded to 128 UTF-8 bytes. Empty, oversized or
credential-shaped IDs are omitted and use the old per-update path, with none
of `input`, `cwd`, `locations` or `inputWithheld`. Kind cuts
end in `…` within the bound.

A call's first available summary goes on the next emitted frame: optional
`input` (string command or string array joined with spaces), `cwd`, and up to
three `locations` paths. The workspace directory is omitted (ignoring trailing
slashes), and paths inside the workspace are relative; outside paths, paths
equal to the workspace and paths with a `..` component keep their received
spelling before display sanitizing and cutting. No filesystem resolution is
performed. Each workspace path followed by `/` is removed from the displayed
title before cutting unless the workspace is root or empty after trimming
trailing slashes. The displayed title also passes the command-summary
credential checks before cutting. Each summary value is terminal-sanitized and capped at
240 UTF-8 bytes, including a trailing `…` when cut. The full command, directory and all
location paths pass the raw and terminal-sanitized credential checks plus
`historyTextContainsSecretShape` before workspace shortening or cutting; a
match sends only `inputWithheld: true`, never a scrubbed summary. After
scrubbing, titles and names that still match the history credential check
become `[withheld]`; a matching tool kind is omitted. MCP calls send none of
these fields, and calls with neither command nor locations have no summary.
The TypeScript client uses the merged title only as a spinner label, with no
new printed lines. On a terminal, the Rust REPL prints only failed calls by
default; `/activity on` prints the lines described here, and `/evidence full`
shows the last turn's details afterwards (see `core/README.md`). With activity
on, it prints identified starts, available input
summaries and completion marks, pairs by ID (title fallback), and keeps the
latest running call named in its status line. It omits input equal to the
frame's title after display sanitizing and before cutting. The second line
shows a differing input with optional `[in <cwd>]`, a directory alone, paths,
or the withheld text; absent all of these, it prints no second line. ID-less frames retain the old
completion-only scrollback. No output or thought text is added to progress;
progress is not recorded, replayed or added to the agent prompt or receipt.
`FIXTURE_TOOL_ACTIVITY` exercises a shell start, two output-only patches, a
titleless completion, and a read call with locations but no raw input.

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

`FIXTURE_PLAN_PROGRESS` sends a three-status plan, its duplicate and a status
change. `FIXTURE_EDIT_PROGRESS` sends a two-hunk update and an added file, then
a status-only completion.

External-agent tool evidence merges each call's updates and records only calls
with a final `completed` or `failed` status, checked identity and input, and
checked output within the field bounds. Terminal commands can supply output
through `_meta.terminal_output_delta.data` (string chunks) and an exit through
`_meta.terminal_exit.exit_code` (integer or `null`), without `rawOutput`.
These keys were inspected in the `@agentclientprotocol/codex-acp` **2.14.1**
bundle; `FIXTURE_TERMINAL_COMMAND` exercises the real protocol parser and stored
events in isolated Dolt. The maintainer verified terminal command
evidence in an acceptance test with real agent turns on the `codex-chatgpt`
route with adapter 2.5.0.
The stable result fields are `exitCode` (default `null`) and `output` (default
`""`); other fields of a checked `rawOutput` object are retained, with terminal
fields winning name collisions. An exit without text can be recorded, and
calls carrying only `rawOutput` retain their existing shape. Other metadata,
terminal ids and signals are ignored.

Capture retains at most 8,192 UTF-8 bytes of terminal text per call and stops
appending after overflow. Credential-shape checks cover each chunk of terminal
text, and the kept output. The assembled result uses
the same JSON bound, sanitizing and credential checks as `rawOutput`; JSON
overhead and other result fields also count toward the bound. Oversized output
stays `partial` with `oversized_output` and a marked cut copy; an unfinished
call stays a gap. For non-MCP calls, malformed terminal values or
credential-shaped content in each chunk of terminal text, and the kept
output, reject the call without keeping its output, and later terminal
updates cannot clear those problems. MCP calls instead
retain the existing argument/result redaction, including terminal metadata.
See the root README's external-agent section for the
complete evidence bounds and checks.

Cold turns with a session map can be `durably-resumed` when the adapter
advertises `session/load` (present in the pinned codex-acp 2.14.1 bundle;
exercised with fixture tests and 2.5.0, not yet re-exercised live on 2.14.1).
Only the latest `agent_response` is eligible: it must
have an external session id, nonempty recorded content and a matching `runner_resume_digest`. The digest
binds the workspace and canonical profile with the Workbench bridge token and
runtime-generated socket path (`mcp_servers.workbench.args[1]`) removed from
`CODEX_CONFIG` before hashing; the shim path, approval mode, timeout, model, effort, roots and other
configuration still participate. Legacy events without the digest reconstruct.
`session/load` requires the advertised capability and support for any added
directories. Verification requires success and equal SHA-256 digests of the
recorded reply and all replayed agent text after the last replayed user message.
`src/runners/acp/durable-replay.ts` owns replay verification and the loaded
session's prompt queue. Replay is discarded before prompt processing, rendering, tool evidence and
journalling. Its named limits are `ACP_REPLAY_TIMEOUT_MS` (10 seconds),
`ACP_REPLAY_UPDATE_LIMIT` (8,192 updates) and `ACP_REPLAY_BYTE_LIMIT` (8 MiB of
update lines), with the existing profile line limit also enforced. Prompt
counters reset afterward. A failed load or verification closes that handle,
starts `session/new`, and reconstructs with `durable_resume_failed`; its header
says the prior session could not be verified. Both clients describe that reason
as “its saved native context could not be verified”. Verified resume adds no
pre-turn notice: its footer and receipt report the continuity. The direct
one-shot path without a session map remains unchanged. The fixture advertises
load support when `ACP_FIXTURE_HISTORY_FILE` enables its persistent replay log;
load mismatch, count/byte bounds, error, timeout and oversize-line modes exercise
the fallback.

When an ACP text chunk changes message ID (including to or from a missing ID),
the live stream (`src/runners/acp/message-display.ts`, bound per prompt by
`acp-client.ts`) adds only the newlines needed for a blank line between messages;
this break is display only and leaves recorded response text and replay unchanged.

The experimental `--runner fixture` selector takes the separate external-agent test path. It launches the repository's deterministic ACP v1 fixture over local stdio without a shell, passes only a profile-selected environment and the resolved workspace, and emits runner-specific outer evidence rather than model/provider accounting. Sequential turns that share a Workbench session, workspace, and execution profile reuse a healthy ACP worker and session only while that handle remains retained; a concurrent turn for that same key fails as busy instead of queueing. Turn cancellation keeps a healthy handle; a protocol or process failure removes it so the next turn can create a replacement. Idle handles retire on a per-session idle limit chosen by the most recent turn that released the handle (5 minutes by default, and `[codex] interactive_idle_seconds` after an interactive `codex-chatgpt` turn). A one-shot `exec`, `ask`, or `-p` turn closes that session's idle external-agent handle before the receipt returns, while the session lock is still held. Cleanup waits for every matching entry still retained — an idle handle, a close already in progress, or a retained entry whose close failed — and reports failures from those waits. A receipt for a finished turn is returned only after that wait. A TTL close that failed but already removed its entry is not reported by the one-shot turn, and its slot is free. A close that fails and leaves the handle alive keeps its slot, and a finished turn does not return its receipt. The slot is free once teardown removes the handle. If the client leaves during the turn or during that close, the slot can stay occupied after the disconnect. A one-shot turn that fails requests that same close before its error returns; if the close also fails, the turn's error is the one returned and the slot may still be held. An interactive turn does not release its handle when the turn ends; that idle handle stays until its idle limit expires, a new session closes it at capacity, a runtime stop, or a later one-shot turn on the same session. An idle live session keeps one of the map's 8 capacity slots, as does an entry whose close is in progress; when `acquire` needs a new entry at capacity and an idle entry exists, it closes the idle entry with the earliest idle deadline within the shutdown close bound and logs one content-free runtime line before starting the new session, while active entries are never closed for capacity and `acquire` fails closed with `AcpSessionCapacityError` if no entry is idle or that close fails or times out. UDS close, a foreground SIGINT, or `dyfj stop` wait for in-flight creation and for every started close to settle, then surface a retained close failure rather than reporting success. A shutdown failure exits with status 1. On an interactive TTY, ACP activity remains visible through the terminal result: thought/tool updates select a bounded label, text/status/approval output temporarily owns the terminal, and the indicator resumes with the original elapsed timer and a truthful generic `working…` label when no more specific activity is known. Raw thought text is not rendered, persisted, or replayed. Interactive Unix-socket clients render every accepted ACP permission option (up to 16) as a numbered choice and return the exact selected option identifier. Invalid input re-prompts inside the same exchange up to three times before failing closed; empty or closed input, non-interactive use, or an unavailable approver selects the request's rejection option when present, otherwise the request is cancelled. Empty option lists and empty or duplicate identifiers fail at protocol ingress. The same permission-selection contract applies to every ACP profile. On non-Windows systems, fixture containment requires `/bin/kill` with negative process-group support: before each spawn the runner starts an inert `/bin/sleep 30` child in its own process group, checks that `/bin/kill -0 -- -<group>` reaches it, then kills it, so the runtime's run policy names `/bin/sleep` beside `/bin/kill`. When its parent dies, the fixture agent reaps its own process group with a signal (`process.kill(-pid, "SIGKILL")`), starting no process, so no spawn grant or permission model can refuse the reap. The probe child is a system binary rather than the runtime itself, and it exits on its own if the runtime dies mid-probe. Windows uses direct-child signaling. The fixture agent (`scripts/acp-fixture-agent.ts`) is written to `node:` builtins, and the fixture profile starts it as `<node> <script>` on the Node executable running the product (`process.execPath`), with no permission sandbox. `fixtureAgentCommand` in `src/acp-fixture-command.ts` builds that command, and the ACP tests that start the fixture themselves use it too. Initialization, prompt, cancellation acknowledgement, signal subprocesses, and child cleanup waits each have deadlines.

For each ACP permission verdict, the runner writes `agent_permission` followed
by `policy_decision`. The second event records whether an approver was
available, the resolution, and the final basis. A denial before asking records
`none` and a NULL verdict. Policy denial after asking records a denied policy
answer, even when ACP must reply with cancellation because it lacks a reject
option. Interrupting the ask records `cancelled`.
Both events go in one journalled batch, so the pair is atomic: an abort before
the store commits leaves neither, so no row reports a decision asked and nothing
about how it ended, while a lost acknowledgement after its COMMIT may leave
both even though the caller saw a rejection - never one without the other. One
request records at most one pair. If cancellation wins while confirmation is pending,
the client records cancellation even if an answer arrives later. Once the client
starts writing an answer, it keeps that answer on retry. If the write fails
while the turn is cancelling or the permission window has closed, the client
retries once with a fresh timeout. If the retry cannot establish that the pair
was stored, the permission exchange fails. If a write fails while the turn
and permission window remain open, the client propagates the error without
retrying. A stored approval describes the selected option even if the agent
never received the reply.

The writer generates both event IDs on the first attempt and reuses them on
retry. A rejected write may already have committed, so the retry first checks
for the verdict with `EventReader.exists`. If the lookup fails, the writer
returns the lookup error without attempting another write. If it finds the
verdict, it keeps the stored pair. Otherwise it retries the write.

If the retry write fails while time remains, the writer checks again in case
the first commit finished during the retry. Unless this second lookup finds
the verdict, the caller receives the write error, even if the lookup failed.
Both lookups share the retry deadline. On expiry the Dolt reader stops
waiting and closes the client connection running the query. The server may
still finish the statement. A connection that arrives after expiry returns
to the pool unused.

A dispatched child's record names the coordinator session it sits under in
`request.actor.parentSessionId`, for every ACP profile rather than the Codex
route alone: the dispatch record's parent on the turn that creates the child,
and the session's recorded lineage when it resumes. Both come from the session
setup the turn already performs, so no extra lineage read is made. It says where
the session sits, never that the child may use the parent's grants: a grant
lives in one session and never reaches a child.
The tool kind and its mapped effect come from the agent. The record stores a
SHA-256 digest of the canonical arguments, or an empty string when the agent
omits them or canonicalization fails. An explicit `null` is hashed
as a JSON value. The duration measures recording time up to construction of the decision record. Approving an ACP request
creates no Workbench session grant.

The experimental `--runner codex-chatgpt` selector uses a local stdio child and the community-maintained `@agentclientprotocol/codex-acp` adapter requiring adapter-reported ChatGPT authentication that the Workbench profile classifies as subscription-backed. Sequential Workbench turns reuse a retained healthy adapter process and ACP session under the same session/workspace/profile rule as the fixture; `[codex] interactive_idle_seconds` (integer 60 through 86400, default 14400) sets how long an idle `codex-chatgpt` handle stays warm after an interactive turn (neither one-shot nor dispatched), while one-shot and dispatched child turns keep the 5-minute limit. It runs on supported non-Windows systems with `/bin/kill` and `/bin/sleep` (the process-group probe above) and an absolute operator home containing neither comma nor colon; inference may use remote services. Colons would split the child's `PATH`, and commas stay refused from the comma-separated grants the login once used, so the login script and the runtime reject either delimiter. The TypeScript CLI receipt names the routed model slug (for example, `codex-chatgpt/gpt-6.2-sol`) before the ACP protocol and access-route evidence; the runner result exposes it as optional `runner.modelSlug`, with the profile label used when absent. The Rust REPL's footer names the same slug, or the profile when the slug is absent; when a replacement native session reconstructs a session, `AcpSessionHandleMap` chooses one of seven fixed reason codes (`durable_resume_failed`, `agent_settings_changed`, `idle_limit`, `capacity`, `agent_session_failed`, `released`, or `not_held`) from its live entries and its bounded 256-session in-memory removal record (`MAX_ACP_REMOVED_SESSION_RECORDS`), the runtime awaits one `continuityReconstructing` event (`sessionId`, `reason`, `priorMessagesProjected`, `priorMessagesLeftOut`) after `reconstructPrompt` succeeds and before sending the prompt to the agent, and both the non-`--json` TypeScript client (`formatRuntimeEvent`) and the Rust REPL (`activity::describe`) print `· agent session replaced: <phrase>. Sending <N> earlier messages.` (`1 earlier message` when `<N>` is 1, and `, <M> left out.` when `priorMessagesLeftOut > 0`, using `reason not reported` for an unrecognized code) before any `agentProgress` or text delta of that turn; when the 10-turn conversation cap dropped zero messages and the complete, unlabelled transcript passes every check and fits the 32-message and 60,000-byte prompt bounds, the whole history is sent with no shortened label whatever the size of its oldest exchange; otherwise `reconstructAcpContinuityPrompt` (`src/runners/acp/continuity-reconstruction.ts`) runs a newest-to-oldest text pass (where tool results and text-free agent messages with tool calls do not count toward the 32-message bound) to choose the kept span and then a newest-to-oldest whole-call-group tool pass inside that span within the same 32-message total, per-field byte, and 60,000-byte prompt bounds (a session whose text fills the 32-message bound sends no tool calls), marks consecutive left-out call groups inside the kept span with `[Tool calls left out: <n>]` and no call content, adds `Tool calls left out in shown part: <n>. Tool calls shown: <m>.` to the shortened transcript header when any tool call in the kept span was left out, records `priorMessagesLeftOut`, `leftOutCauses`, and (when above zero) `toolCallsLeftOut` on `runner.continuity` (and `, <n> tool calls left out in shown part` in the receipt text), and leaves both footers and `continuityReconstructing` unchanged on the two message counts while unpaired tool history anywhere in the kept span and malformed, over-complex, or credential-shaped tool records reached by the tool pass still fail closed; the root README's external-agent section lists the rest of that footer. The route requires standing workspace trust and rejects remote calls and model-routing flags. Workbench uses a dedicated home under `~/.dyfj/runner-homes/codex-chatgpt/`, rejecting a symlinked, non-owned, or group/other-writable operator home and non-owned or group/other-writable existing `.dyfj` and runner-home directories without changing safe parent modes. It sets the runner-root, dedicated HOME, Codex-home, and Cargo-home directories to mode `0700`; the adapter receives a cleared allowlisted environment. ACP session updates remain finite per prompt: ordinary profiles allow 1,024 updates and this long-running profile allows 8,192, with the same resolved allowance enforced at protocol ingress and by the SDK consumer. Under a warm session those ingress counters reset at each prompt, so sequential turns do not inherit the previous exchange's budget. Newline-delimited protocol messages are also bounded by profile: ordinary profiles retain the 384 KiB ceiling, while this long-running profile permits newline-delimited messages up to 1 MiB each. The selected message ceiling is resolved once before stream construction and enforced before the SDK consumes the frame. Exceeding either update or message ceiling fails closed with a specific client diagnostic; the 16 MiB protocol-input and 60,000-byte agent-response caps apply per prompt/exchange; permission, timeout, cancellation, and process-cleanup bounds remain independent. This integration does not claim OpenAI support or endorsement and does not expand or interpret subscription terms. The project configuration pins adapter version `2.14.1` exactly, the npm lockfile records its transitive graph and registry integrity, and the runtime rejects installed package metadata that does not declare that version. The launcher selects the delimiter-safe regular executable path from `DYFJ_NODE_PATH` or ambient `PATH` and adds it to the runtime's run policy; at profile construction, the runtime resolves and validates the target then invokes the selected path without pinning that target or attesting that it is Node.js. `DYFJ_CODEX_TOOLCHAIN_PATH` selects an account-owned executable directory with
no group/other write permissions and owner search permission; explicit
`DYFJ_CODEX_RUSTUP_HOME` selection additionally requires owner read/write.
Both reject delimiters, dot components, slash-only roots and a final symlink.
The private shim files are created exclusively beside their destination and
renamed into place; failures use fixed diagnostics. Node sibling shims retain
the existing effective-credential execute checks.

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

Authenticate the dedicated home out of band before the first turn:

```sh
cd prototype
npm run codex-chatgpt-login
```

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

The login runs the adapter on `DYFJ_NODE_PATH` when it is set, and otherwise on the Node running the script.

The `codex-chatgpt` profile attaches a bounded, deterministic Workbench runtime
grounding block (`src/runners/acp/runtime-grounding.ts`, capped at 4,096 UTF-8
bytes and trimmed automatically to fit if long tool or server names would
otherwise exceed the cap) delivered per session through ACP's `systemPrompt`
(`append` mode) on `session/new` and durable `session/load`. The ACP transport
helpers (`src/acp-session-roots.ts`, `src/runners/acp/durable-replay.ts`) enforce
the same 4,096-byte cap and send `systemPrompt` only when a profile sets it and
the adapter advertises `sessionCapabilities.systemPrompt` (by bundle inspection,
`@agentclientprotocol/codex-acp` 2.14.1 advertises `sessionCapabilities.systemPrompt`
and forwards append-mode `systemPrompt` as Codex developer instructions; automated
tests verify delivery and capability gating against the ACP fixture adapter).
Grounding is composed purely from validated turn metadata — whether the session
is a dispatched child (`depth >= 1`) and which bridged tool groups are actually
attached for the turn (`dispatch/*` for root sessions, `gate/*`, `git`,
`remote_git`, and external MCP server prefixes whose bridged tool names match `mcp_<server>_*`,
up to 16 explicit server entries) — never raw user prompts, host paths, or
secrets. It states that the session runs in an isolated runner `HOME` with a
scrubbed environment (so host `dyfj` CLI/socket probing is expected to fail,
commands needing `~/.ssh`, an SSH agent, or HOME-relative keychain lookups can
fail even outside a network sandbox, and permission prompts, sandbox boundaries,
and parked approvals are normal Workbench controls), directs sessions to keep
stderr visible on failures and continue local or bridged-tool work instead of
stalling on an unavailable remote check, lists the
attached `mcp.workbench.<tool>` tools (including `gate_start` + `gate_wait`
guidance only when both are attached and `dispatch_read` handoff guidance only
when attached), and sets coordinator vs dispatched-worker execution posture.
Because delivery goes per session over ACP rather than via
`home/.codex/AGENTS.md`, grounding adds no shared-file writes to the runner
home, leaves `~/.codex/AGENTS.md` and any projected copy untouched, and applies
identically under `[codex] operator_context = true` and `false`. Non-empty
`systemPrompt` values participate in `canonicalExecutionProfileDigest` (and
therefore `canonicalResumeDigest`, which hashes the profile digest), so changes
to the grounded toolset start a fresh session instead of reusing stale
grounding.

The Workbench tool bridge (`src/workbench-tool-bridge.ts`) gives Codex the
operator's configured MCP tools and the four dispatch tools when `[dispatch]`
is configured and the loopback session's dispatch depth is 0. A resolved primary
workspace also supplies the native `git` tool and starts the bridge without
MCP or dispatch. Codex sees `git`, `remote_git` (host-side bounded remote git:
`ls-remote` and `fetch` over SSH, always asking the operator, never granted for
a session; it verifies the trusted workspace layout, pins `core.sshCommand` to a
non-interactive host `ssh`, allows only the ssh transport, refuses endpoint
rewrites detected at resolution time, and updates only `refs/remotes/<remote>/*` with no
tags, submodules or `FETCH_HEAD`), `dispatch_start`, `dispatch_wait`,
`dispatch_read` and `dispatch_send`, plus `gate_start`, `gate_wait` and
`gate_cancel` only when `[gate]` is configured. Bash and file tools are not bridged.
Git takes typed `status`, `diff`, `log`, `add` and `commit` arguments, with no
amend, network subcommands or history rewriting. It uses the primary workspace,
never an added directory, and shares native git's environment, executor dialer,
srt sandbox and pinned workspace layout. With srt on, operator turns on the
local socket run without a prompt; strict turns ask unless an existing grant
covers the call. Without containment git always asks; an isolated executor
retains the native attested-envelope rule. On macOS, sandboxed `add` and
`commit` work in both linked worktrees and main checkouts: in a main checkout
`srt` keeps `.git/config`, `.git/config.worktree`, `.git/commondir`,
`.git/gitdir`, `.git/hooks`, `.git/info`, `.git/objects/pack`,
`.git/objects/info`, `.git/packed-refs`, `.git/shallow`, `.git/worktrees`,
`.git/refs/remotes`, `.git/refs/tags`, and `.git/refs/replace` write-denied
(other local branch refs under `.git/refs/heads/*`, `HEAD`, `.git/refs/notes/*`,
and refs in `extensions.refStorage=reftable` repositories stay writable as
stated residuals, whereas a linked worktree isolates writes to the single
checked-out branch ref). On Linux (`bwrap`), main checkouts keep `.git`
write-denied so read-only `status`, `diff`, and `log` work while sandboxed
`add` and `commit` fail closed with a clear note. Hooks retain
the native containment and network limits. Shell git commands inside Codex
keep their existing sandbox and approval behavior.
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

On macOS when the `srt` sandbox is active and supports `updateConfig`, `bash`
advertises and supports `sandbox: "loopback-pty"` to keep a command inside the
OS sandbox (filesystem, credential `deny_read`, non-loopback outbound network
allowlist, and Unix socket limits stay enforced) while enabling loopback TCP
(`localhost`/`127.0.0.1` ports on the host) and PTYs for that wrapped command
only. Wrapping is serialized per `SrtLibrary` around the temporary
`updateConfig` toggle, restores the library's initialized config after each
wrap, and poisons that library's lock fail-closed if restoration throws or if
an abort/timeout leaves an active wrap unresolved. Calls using
`sandbox: "loopback-pty"` fail closed off loopback, on unsupported
platforms/backends, when the sandbox is inactive, or when combined with
`unsandboxed: true`, and otherwise ask on loopback when no matching session
grant exists. Under the `operator` posture with session grants active,
answering `s` grants `sandbox: "loopback-pty"` in memory per session id only
when the client confirms displaying `grantDescription` (older clients without
that confirmation authorize only the current invocation); under `strict`, `s`
stays exact-command scoped. Valid `unsandboxed: true` calls reaching approval
remain non-grantable and ask on loopback each time.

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

### Codex tool bridge session binding

The runtime binds the connection to its session with a token, and no
tool argument chooses that session. Each call uses the turn's Workbench
approver, grants, permission level and journal. Dispatch start asks every time:
host execution is never grantable unless the operator lists an eligible command
in `[approvals] session_grantable`, and `dispatch/start` is not eligible.
Dispatch send uses the native per-child grant. Calls requiring
approval are denied without an approver. Child sessions get none of the dispatch
tools, and the bridge exposes no parked-approval answer operation or prompt
content. Dispatch tool descriptions carry the shared standing child-report
line; read results use the existing escaped `<child-report>` formatter.
`[codex] workbench_tools = false` disables all Workbench tools.
`[codex] tool_timeout_seconds` (default 300, range 1–3600) includes time waiting
for approval; an approval arriving after cancellation counts as denial. With
`[dispatch]` configured and `[codex] workbench_tools` enabled, config load
requires `max_wait_seconds` (default 50) to be strictly below that timeout.

Before `session/new`, Workbench requires `authentication/status` to return an object whose top-level `type` is exactly `chat-gpt`. A missing response or any other top-level type fails closed, and Workbench supplies no API-key or metered-provider fallback. Durable `runner_route_source` and `runner_auth_type` fields record the profile's declared route classification separately from the authentication type reported by the adapter and from caller `authn_*` fields. Workbench carries optional unstable ACP-reported prompt-response usage, context-window occupancy, and cumulative session cost as explicitly ACP-sourced receipt evidence rather than native accounting. The pinned Codex adapter reports token/context usage on this subscription route but not currency cost; the receipt states that USD cost was not reported. See the root README for the complete boundary and evidence contract.

**Runtime policy — committed lists vs. launch-resolved.** The runtime policy module (`src/config/runtime-policy.ts`) is the one committed source of the runtime's static net, run and env lists (`RUNTIME_NET_GRANTS`, `RUNTIME_RUN_GRANTS`, `RUNTIME_ENV_GRANTS`); the net and run lists are derived from tagged tables (`RUNTIME_NET_GRANT_TABLE`, `RUNTIME_RUN_GRANT_TABLE`) that give each entry its role, and `composeRuntimeGrants` records where each composed entry came from. The effective role policy (`src/config/effective-policy.ts`, with `-digest`, `-subset` and `-compile`) is built from that same composition. Natively, nothing reads or enforces it yet. On the opt-in contained Linux target (`sandbox/linux/README.md`), `scripts/sandbox-install.ts` derives the role policies from it, and `core/dyfj-sandbox` enforces their compiled output; `src/config/linux-launch-plan.ts` turns each role's compiled output into its bubblewrap, Landlock and nftables plan. There the launcher sets `DYFJ_EXECUTOR_SOCKET`, and the `bash` and `git` tools send their commands to the executor over it (`src/tools/builtin/executor-transport.ts`) instead of spawning them. The single declared engine surface (`CONFIG_SCHEMA` in `src/config/schema.ts`) is asserted against the env list by a parity test, so a runtime env var can't be declared without reaching the runtime, or reach it without being declared. Runtime code reads the environment only through the `Env` port in `src/config/env.ts`, and every `DYFJ_*` key it names is declared in `CONFIG_SCHEMA`; the `arch.imports` gate lane enforces both. A few entries are inherently machine- or operator-specific and so are *never* committed — `dyfj start` and the engine at boot compose them into the runtime policy (`composeRuntimePolicy`): the private memory-endpoint host, configured external MCP hosts, `[network] allow` entries, `<ip>:53` for each `nameserver` in `/etc/resolv.conf` (the web tools' address check resolves hostnames through them), the configured `DOLT_HOST:DOLT_PORT`, and — when a `[secrets]` resolver is configured — the resolver command binary. The runtime runs on Node as plain `node`, with no permission flags (`RUNTIME_NODE_PERMISSION_FLAGS` is empty), and enforces the policy in code at its seams (`src/config/egress.ts` for HTTP and the Dolt pool, `src/config/spawn-guard.ts` for child processes); the root README's "Egress, spawn and environment limits" section describes them and why Node's `--permission` is not used for the runtime. `dyfj start` also starts the runtime with an explicit environment, exactly the policy's names plus `TMPDIR`, `TMP` and `TEMP`, and `DYFJ_SOCKET` set to the socket the client resolved: it reads `.env` itself (ambient values win, as with `--env-file`), filters the result to those names, and starts the runtime without `--env-file`. Node has no environment permission, so the CLI reads every variable in its own environment. Fail-closed: `dyfj start` refuses to run when it can't establish a trusted prototype root (`DYFJ_PROTOTYPE_ROOT` or its own on-disk install location), rather than trusting the current directory's `src/server/main.ts` and `.env`. See "Hosted inference" and "Configured external MCP tools" in the root README for the configuration shapes.

For an operator-facing recall check without an external memory or credential,
run `npm run memory-recall-uat-fixture` (add `-- --port <n>` for another port than 43137). It serves a strict modern MCP endpoint
on loopback, prints its local URL, exposes only `fixture-search`, never prints
the query, and returns fixed synthetic text. Point `DYFJ_MEMORY_MCP_URL` at the
printed URL, set `DYFJ_MEMORY_MCP_TOOL=fixture-search`, and set
`DYFJ_MEMORY_MCP_TOKEN` to the empty string before starting the isolated
runtime. A successful UDS turn renders the bounded `Memory recall MCP:`
negotiation line on the client event stream; it does not enable the runtime's
general narration on the server console.

Recall calls carry validated W3C trace context in MCP `_meta`, derived from the
same canonical trace and tool-span identifiers written to the event log. The
production recall-tool row records the current trace flags, `client` span kind,
and local-parent evidence; raw `traceparent` and baggage are not stored. The
event schema and reusable extraction helper support normalized trace state and
remote-parent evidence for the first inbound MCP consumer, without claiming
one exists today. The conformance fixtures also pin bounded multi-round-trip
input, completion, request-stream cancellation, safe retry classification,
stable list ordering, cache TTL/scope partitioning, and local JSON Schema
2020-12 `$ref` handling for later MCP consumers. Workbench does not yet own an
MCP OAuth consumer seam, so this boundary does not invent issuer-keyed
credentials or an authorization callback solely to host conformance tests;
issuer and RFC 9207 response checks belong with the first real consumer.

The prototype reads Dolt connection settings from environment variables. For the default local server:

```sh
export DOLT_HOST=127.0.0.1
export DOLT_PORT=3306
export DOLT_USER=dyfj_runtime
export DOLT_PASSWORD=<your-local-dolt-password>
export DOLT_DATABASE=dolt
```

Run the Workbench as its own Dolt user, not `root`. The user and the table
grants it needs are in [Dolt users](../schema/README.md#dolt-users). If
`DOLT_USER` is unset, the runtime connects as `root`. The store's pool
(`src/store/dolt-pool.ts`) reports a refused login, an endpoint that does not
answer, a missing database and a statement refused for want of a grant as
`DomainError`s that name the configured user,
the endpoint or `DOLT_DATABASE` and the fix, never the driver's text. The
runtime boots past a refused login, an endpoint that does not answer and a
missing database, and `dyfj status` shows those three; it does not check
table grants.

Useful checks:

```sh
npm run test:file -- <path>... [--filter <pattern>]
                         # named unit test files, no full typecheck
                         # (paths and one --filter only; exits 2 otherwise)
npm run verify-workbench-events  # one live turn, then check its journal events
npm run test:golden      # golden characterization suite (needs Dolt)
npm run test:golden -- --update  # rewrite snapshots (see below)
(cd .. && npm test)      # repository aggregate gate, typecheck included
```

Use `test:file` for tight iteration loops on a unit test file: it skips the full
typecheck and runs only the named files, unsandboxed under `node --test`. It runs
unit files only: a `*.integration.test.ts` path is rejected before any test starts,
with exit 2 and a message naming the file and the integration lane (`npm test` from
the repository root), since an integration file needs the isolated Dolt fixture. Use
the root `npm test` before commit: it typechecks the entire codebase
(`typecheck.tsc`) and runs every lane.

The `test.unit` and integration file lists are derived by walking the tree
(`scripts/test-files.ts`); nothing is hand-listed. The tier is the file name:
`*.integration.test.ts` files run in the isolated-Dolt integration lane,
`testing/golden/` has its own lane, and every other `*.test.ts` is a unit test.

Tests run on `node:test` only (decision D32, `specs/03-testing.md` §1). Each lane
checks every file it discovers: a file that calls the retired runtime's test
function or imports `@std/testing/bdd` fails discovery with its path in the
message. All three runners run their files with `node --test --import
testing/node-handle-check.ts --test-concurrency=<jobs> --test-reporter=tap`, one
process per file, with the lane's environment (`scripts/node-test-lane.ts`). Each
runner needs Node 26 on `PATH` and fails with a message saying so otherwise. An
empty run is reported as `0 files`, and each run ends with a count line, for example
`test.unit node --test: ok | 52 passed | 0 failed | ...`, parsed from the TAP summary.
The handle check is preloaded into each file's process: it fails a file that
leaves a server, socket, timer or child process live after its last test, naming the
file and the leaked resource types, and exits that process so the run cannot hang.
Before it compares, it waits for the file's own stdout and stderr to flush, since a
write still in flight there is the runner's output to its parent, not a leak; and it
lets the runner finish reporting the file's tests before the exit. It
is per file, so it is coarser than a per-test sanitizer: it names the file, not the
test. Under `node --test`, tests run with no permission sandbox.

The integration lane stays hermetic, so the real `node:dns` resolver's
`DnsResolver` conformance cases (`src/tools/web/dns.integration.test.ts`) are
reported skipped there. They query the system resolver, and run only when
`DYFJ_TEST_REAL_DNS=1` is set; the lane does not pass that variable through, so run
the file directly to exercise them:
`DYFJ_TEST_REAL_DNS=1 node --test --import=./testing/node-handle-check.ts src/tools/web/dns.integration.test.ts`
from `prototype/`.

Product unit and component tests run unsandboxed under `node --test`, so nothing
stops one from reaching Dolt, the network or a child process; keeping them off those
is the test author's job. Write fixture output to a temp directory
(`mkdtemp(join(tmpdir(), prefix))` from `node:fs/promises`, `node:os` and `node:path`),
never the working tree.
`src/engine/headless-host.component.test.ts` uses these fakes to exercise the
native runtime directly from two isolated host configurations and to check a
denied mutation; it does not start the socket server or a cluster workload.

Shared test support lives in `testing/` (never imported by runtime code): the golden
suite in `testing/golden/`, loopback servers in `testing/servers/`, and the port fakes in
`testing/fakes/`: `ScriptedHttpTransport` (`HttpTransport`), `ManualClock` (`Clock`),
`MapEnv` (`Env`), `ScriptedDnsResolver` (`DnsResolver`), and `fakeIo` (the CLI's terminal
`Io`), plus `SequentialIds` (ULID-shaped IDs), which landed ahead of an `IdSource` port.
The `Store` fake, `MemoryStore`, lives in `src/store/`. Builders for the tool-call
decision planner's cases - a command definition, a call, a session registry, a policy
result and the containment verdicts - live in `testing/builders/tool-call.ts`, and the
planner's cases are split by subject: the decision in `src/tools/decide-tool-call.test.ts`,
the offer's contract form in `decide-tool-call-evidence.test.ts`, the inputs read
once in `decide-tool-call-once.test.ts`, the order of the reads in
`decide-tool-call-order.test.ts`, and the caller's view of a denied call in
`src/tools/invoke-denial.test.ts`, so `invoke.test.ts` keeps its existing cases unchanged.
A unit test replaces a port with
its fake; module mocking is not allowed (`specs/03-testing.md` §1). A fake's conformance
suite lands with the port it stands in for; `fakeIo`'s is deferred (`specs/03-testing.md` §3).
Tests do not define their own fake `fetch` or loopback server: code that takes `typeof fetch`
is scripted through `ScriptedHttpTransport.fetchLike`, and real-socket tests use
`testing/servers/` (`model-server.ts`, `mcp-server.ts`, `scripted-http-server.ts`, and
`listeners.ts` for a listener that never answers, a connected Unix-socket pair, or a stale
socket file).

An integration test that binds or dials a real Unix socket takes its path from
`testing/servers/uds-sockets.ts`: the isolated-Dolt integration lane creates one
directory and passes it in `DYFJ_UDS_TEST_SOCKET_DIR`. A new socket-using test adds
its socket name there.

Local imports name the file they load, extension included (`./utils.ts`, not
`./utils`), so an extensionless local import fails the typecheck. Third-party
packages are imported by package name and resolve from the root `node_modules`;
the dependency policy rejects a `jsr:` specifier.

`test:golden` runs the golden characterization suite in `testing/golden/`:
thirteen black-box scenarios that drive the engine server (`src/server/main.ts`)
and the CLI (`src/cli/main.ts`) as child processes against an isolated Dolt
fixture, a loopback model server (`testing/servers/model-server.ts`) and a
loopback Linear MCP server (`testing/golden/linear-mcp.ts`, built on the shared
loopback MCP server in `testing/servers/mcp-server.ts` that the MCP integration
tests also use). Each scenario's stream frames, RPC responses,
rendered CLI output, and `events`/`sessions` rows are normalized (generated
IDs, timestamps, durations, temp paths, PIDs and the fixtures' loopback
endpoints only) and compared with `testing/golden/snapshots/`. During the
phase-1 restructuring a snapshot may change only for a reason the PR states,
as `specs/03-testing.md` §4 sets out; `--update` rewrites them.

The golden suite registers with `node:test` and runs under `node --test` with the
per-file handle check, which passes a test file no arguments and has no permission
sandbox. So `testing/golden/run.ts` turns `--update` into `DYFJ_GOLDEN_UPDATE=1` for
the test process, and every snapshot write goes through `writeSnapshot` in
`testing/golden/snapshots.ts`, which throws unless that variable is `1`. A plain run
fails on a missing or changed snapshot without writing it; `snapshots.test.ts` pins
both cases and the update path. Before the move to `node:test`, the runner's write grant
on `testing/golden/snapshots` enforced the same rule. Any suite argument other than `--update` is refused, because nothing could pass it
on.

### Reasoning and output caps

`dyfj models` shows `output-cap=<tokens>` for a native hosted request's
default total output limit and `reasoning=<level> (<levels>)` when the
adapter sends a reasoning effort: the level a request sends when the turn
names none, and the levels that row accepts. A Codex row's level there is the
runtime's configured `[codex] reasoning_effort` (else `medium`), not the
native `low`, so the list never reports a Codex session as running at `low`.
OpenAI rows with `reasoning_effort_control` enabled also show `(tools=none)`:
tool-bearing calls keep their existing `none` setting, while text-only calls
request the row's level.
Local and external-agent rows have no hosted request cap to display.

Hosted rows with the `reasoning` capability default to 32,768 total output
tokens, including reasoning and answer tokens. The catalog's
`max_output_tokens` bounds that default. Explicit caller caps still take
precedence and are bounded by the catalog. Other hosted rows retain their
8,192-token default, or 16,000 for Anthropic. Local requests keep the
server's default unless the caller supplies a cap.

The `reasoning_effort_control` catalog flag enables effort control, and the
turn's own `--effort` / `/effort` level (or a dispatched child's `effort`)
reaches the provider through the mapping `modelReasoningEffort` in
`src/providers/shared/reasoning-effort.ts` applies:

| Provider | Request parameter | Levels |
| --- | --- | --- |
| OpenAI | `reasoning_effort`, `none` on a tool-bearing request | low–xhigh |
| xAI | `reasoning_effort` | low–xhigh |
| OpenRouter | `reasoning: { effort }`, and `max_price` routing | per model (below) |
| Anthropic | `output_config: { effort }` | low–xhigh |
| Google | `generationConfig.thinkingConfig.thinkingLevel` | low–high |

OpenRouter's levels depend on the model behind the slug, not on the provider:
every OpenRouter request accepts a `reasoning_effort` field, but the model
decides which values it honours, and an unsupported one is an upstream
rejection rather than a downgrade. `OPENROUTER_MODEL_LEVELS` in
`src/providers/shared/reasoning-effort.ts` holds the shipped rows' levels,
checked against OpenRouter's per-model `supported_parameters` and each
vendor's documentation: `deepseek/deepseek-v4.1-flash-1214`, its retained
predecessor `deepseek/deepseek-v4.1-flash-1017`,
`deepseek/deepseek-v4-pro-0813`, `z-ai/glm-5.3` and
`moonshotai/kimi-k3.1-pro` take `low` and `high`; the two Meta Muse rows and
`x-ai/grok-4.7` take all four. A slug the table does not name, or a row that
names no model levels, gets `low` and `high` — the pair OpenRouter documents
as the fallback for a model that supports only those — so a level above them
is refused rather than sent to an upstream that would reject it. Adding a row
means adding its levels there; nothing else changes.

Gemini 3.x rows take a thinking level independently of
`reasoning_effort_control`: their request carries `thinkingConfig` either
way. For the providers in the table, reasoning models with that flag disabled
receive the reasoning-model cap without an explicit effort parameter (Gemini
still gets its default level).
Effort is advisory, so a long reasoning run can still exhaust the cap. This
is not a fixed reservation for answer tokens. Higher output caps also
permit more billed output and reserve more context space; existing spend
checks still apply.

`models/list` reports this capability per row, so neither client hardcodes a
slug prefix: `reasoningEfforts` lists the levels the row accepts and is
absent when it takes none; `reasoningEffort` and `toolReasoningEffort` are
the values a request sends; `reasoningEffort` on a Codex row is the runtime's
configured `codexReasoningEffort`. Route resolution
(`refuseUnsupportedEffort` in `src/engine/route.ts`), the dispatch planner
(`validateDispatchModel`) and the two REPLs all refuse a bad effort through
the same message (`unsupportedReasoningEffort`), naming the levels the model
accepts. A level the operator names that a provider API does not accept is
therefore refused before the turn runs, never silently downgraded.

Parameter references checked on 2026-11-24:
[OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create/),
[OpenRouter reasoning](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens),
[Anthropic effort](https://platform.claude.com/docs/en/build-with-claude/effort),
[Gemini thinking](https://ai.google.dev/gemini-api/docs/generate-content/thinking),
and [xAI reasoning](https://docs.x.ai/developers/model-capabilities/text/reasoning).
OpenRouter's [model metadata](https://openrouter.ai/api/v1/models) supplies
per-model supported effort levels, and [OpenRouter reasoning
tokens](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens)
documents the effort values it maps onto each upstream. Apply
`schema/migrations/024_models_reasoning_effort.sql` to an existing database
to update effort-support flags on up to eight existing model rows and the
16,384-token provider limits for Muse Glimmer and Qwen3 Next Instruct.
Fresh installs use the matching catalog seed. The migration preserves
prices and activation.

### Disposable runtime

From `prototype/`, `node scripts/scratch-runtime.ts up` starts a foreground
instance and prints its state-file path once it answers liveness. Keep that
terminal open; copy the path into `scratch_state` in another terminal:

```sh
scratch_state=/tmp/dyfj_s_EXAMPLE/state.json  # use the printed path
node scripts/scratch-runtime.ts env --state "$scratch_state"
node scripts/scratch-runtime.ts exec --state "$scratch_state" 'Say hello.'
node scripts/scratch-runtime.ts evidence --state "$scratch_state"
node scripts/scratch-runtime.ts down --state "$scratch_state"
```

`exec` launches the product's `dyfj exec --json` and records its reply and full
receipt for `evidence` and `down` (the latest invocation). `down` prints the commands, reply, receipt and boot commit after the
recorded processes (the supervisor, Dolt and the engine) stop and the
temporary root is removed. It does not track `exec`'s CLI children, so run
`down` only after every `exec` has returned. Before
signalling a process, `down` requires the state file to be owned by the current
user with mode `0600`, checks that the PID's command line matches an
invocation of `scratch-runtime.ts up`, and checks that the PID's start time
matches the one `up` recorded. The command-line check does not tell two
checkouts apart. The start-time check refuses a PID whose start time differs,
such as one another process has reused. It also refuses a state file written
before the check existed; stop such an instance by hand. `up` sets its umask
to `077`, which the Dolt and engine processes inherit. `down` prints
an explicit notice if no turn was recorded. Ctrl-C or SIGTERM in the `up`
terminal also attempts to stop the instance and remove its root. A startup failure
attempts the same cleanup. Exported variables point at deleted paths after shutdown; use them
inside a separate shell.

For direct CLI use, `env` prints quoted shell exports. Start a shell with
`env -i PATH="$PATH" /bin/sh`, apply those exports there, then use
`node src/cli/main.ts exec --json 'Say hello.'` or the checkout's `dyfj`
launcher as usual. Read the full `receipt` field from the JSON result.

`testing/probes/long-turn/` drives the Rust REPL through one long scripted turn
on a disposable runtime: a file write, a 35-second command that exits 7, a
command that times out, a reply that claims everything passed, then a second
prompt the model holds until Ctrl-C. Build the REPL (`cargo build -p
dyfj-repl` in `core/`), then from `prototype/` run
`python3 testing/probes/long-turn/drive.py <transcript>` and
`python3 testing/probes/long-turn/render.py <transcript>`. Its `README.md`
lists what to look for. It is a manual probe, not a gate lane.
Bare `/receipt` is unavailable in both existing REPLs; `/receipt steps` only
shows per-call usage for a turn run in that REPL. Direct invocations are not captured by the
recording helper; retain their output separately.

`up --script replies.json` accepts a nonempty JSON array of loopback model
replies, consumed in order with the last reply repeated:

```json
[{"kind":"text","text":"A deterministic reply.","usage":{"promptTokens":10,"completionTokens":5}}]
```

The accepted reply shapes are:

- `{"kind":"text","text":"A reply."}`. Optional `finish` is `"stop"`
  (the default) or `"length"`; empty text is valid, including at a length finish.
- `{"kind":"tool","tool":"read_file","arguments":{"path":"a.txt"}}`.
  The registry tool ID must have been offered in the request; otherwise the
  script returns HTTP 500.
- `{"kind":"tool","wireName":"unoffered_tool","arguments":{}}`.
  Use exactly one nonempty `tool` or `wireName`. An explicit wire name is sent
  unchanged, even when the request offered no tools.
- `{"kind":"hold","text":"Waiting"}` keeps a streamed response open for
  cancellation; it requires a streamed request.

Both `text` and `tool` accept optional `reasoning` (a string),
`reasoningTokens` (a nonnegative integer), and `usage` (nonnegative integer
`promptTokens` and `completionTokens`, defaulting to 10 and 5). Reasoning is
sent before content in a streamed reply, using `reasoning_content`, and as
`message.reasoning_content` in a buffered reply. The reasoning token count
is emitted as `usage.completion_tokens_details.reasoning_tokens`; it does
not add to the completion count. Without these optional fields, existing
scripts produce the same wire responses.

For example, this reply spends its entire completion on reasoning and ends
at the output cap:

```json
[{"kind":"text","text":"","reasoning":"Still thinking.","reasoningTokens":5,"finish":"length","usage":{"promptTokens":10,"completionTokens":5}}]
```

A `--script` path, even an empty one, is read and its
replies validated before boot; a missing or malformed script fails. The default is the fixed
text `Scratch reply.`. The only active model is `scratch-local`, with zero
cost and a loopback endpoint; real-model behavior and paid routes require
maintainer runtime verification. The runtime and CLI children start with an
explicitly built environment that carries no operator credentials; the `up`
supervisor process itself keeps the environment of the shell that started it.

The boot path lives in `scripts/disposable-runtime.ts`, shared with the golden
harness: isolated Dolt and catalog seed, model server, Linear MCP fake, engine
profiles, and CLI launches. For this command the Dolt repository, temporary
HOME, configuration, workspace, temp files and socket all live under its fresh
root. Each Dolt fixture child uses `<fixture-root>/home` as HOME. The state
file is owner-readable/writable and carries the supervisor PID, child PIDs,
socket, CLI environment and boot commit. The lifecycle isolation test runs in
the existing integration lane (`scripts/scratch-runtime.integration.test.ts`).

The root aggregate gate runs the schema, Rust, isolated-Dolt integration, and
golden characterization lanes in addition to this prototype unit suite. The integration
lane runs every `*.integration.test.ts`: product files under `node --test` with the
per-file handle check, which catches a leaked server, socket, timer or child process, per
file. Under the gate,
the unit, integration and golden runners are supervised test lanes
(`scripts/lane-supervision.ts`): each runs on Node, has a deadline, a backstop for when
the gate itself is gone, and stops its own process group when its work is done or its gate
dies; the root README describes it. A direct `npm run` of a lane is unsupervised. The lane owns
a temporary Dolt repository and SQL server, with cleanup on normal completion and handled
failure. SIGINT and SIGTERM request cooperative cancellation; the direct lane process
receives SIGTERM followed by a bounded wait and possible SIGKILL. The Rust tracer test
retains
its manual-run `.env` loader, but the fixture's explicit `DATABASE_URL` takes
precedence, so the lane does not use an operator database.

For Workbench failures that look like "the model never responds", check the selected local provider directly before debugging DYFJ. For oMLX:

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

The response must include generated text. Health/list endpoints such as Ollama `/api/version`, `/api/tags`, and `/api/ps` do not prove the model runner can load.

## Layout

- `src/` — the `dyfj` CLI's interactive REPL (`cli.ts`, entered through `cli/main.ts`), the engine entrypoint (`server/main.ts`), the JSON-RPC/UDS transport seam, shared runtime boundary, native provider path, ACP client runner, tests
- `src/kernel/` — layer L0: pure shared helpers with one implementation each (UTF-8 byte bounding, code-point prefixes, terminal escape stripping, boundary-text sanitizing, ULID/trace/span IDs, canonical JSON, the time-bounded regex matcher, lexical path checks, credential-shape detection and scrubbing (`sensitive-shapes.ts`), the shared file-stat shape (`FileStat`, `fileStat`, `hasVerifiableIdentity`) that the file tools and the repo-context loader both read through, and the `Clock` port with its system adapter, which `testing/conformance/clock.ts` holds to the same contract as the `ManualClock` fake), imported through `src/kernel/mod.ts` and importing nothing from other runtime layers
- `src/contract/` — layer L1: the runtime contract shared by the engine, its runners, the server, and the CLI (turn request, receipt and stream-frame types, runtime auth and event types, the persisted session-event read shape (`WorkbenchSessionEvent`), history-omission notices, `DomainError`, the `Runner` interface, the provider-neutral decision-gate seam (`DecisionGate` and the typed `DecisionQuestion`/`DecisionAnswer` shapes it exchanges at the `pre_turn` and `post_tool` hook points), the permission decision contract (`policy-decision.ts`: the `OperationRequest`, `DecisionResult`, `DecisionResolution` and `DecisionRecord` shapes one permission decision is described by, whichever path makes it, with `DecisionResult` a discriminated union on the outcome so a `deny` carries a `reason` string and no defined value is assignable to `grantOffer` on `allow` and `deny`, for a value that reaches the union through a variable as much as for a literal (an explicit `grantOffer: undefined` key is still accepted, so a reader checks the outcome rather than the key); that a reason's text is fixed and a scoping value never loosens a decision are obligations on the producer, not something these types check; and the normalized `OperationEffect` classes, in the serialization order the record's effect list is sorted in, which is not a risk ranking), and the wire trust policy in `summarizeError` and `workspaceRootForTransport`), imported through `src/contract/mod.ts` and importing only `src/kernel/`; wire types stay plain data. The engine binds its external-agent (ACP) runner through the `Runner` interface: the UDS server composes it, so the engine never imports the ACP runtime
- `src/config/` — layer L1: the declared configuration surface, imported through `src/config/mod.ts`: the env-key schema (`CONFIG_SCHEMA` in `schema.ts`, every `DYFJ_*` key declared), the `Env` port (`env.ts`, over `process.env`, the only runtime module that reads the process environment), the one default text-file reader the loaders share (`read-text-file.ts`), the launcher's `.env` parser, TOML loading and the engine config, the `[secrets]` and `[mcp]` parsers, the `[publish]`, `[dispatch]` and `[decisions]` parsers (`publish-config.ts`, `dispatch-config.ts`, `decisions-config.ts`), the operator-owned `[[workspaces]]` profiles and the resolver that decides which section applies to a turn's workspace (`workspaces-config.ts`, `workspace-policy.ts`), the budget and agent defaults, and the Dolt connection settings (`dolt.ts`), the launcher's MCP and Dolt net-grant derivation (`mcp-net-grants.ts`) and the memory-recall endpoint rule, https or loopback-only http (`memory-url.ts`), secret-pointer resolution into the engine's environment at boot with the launcher's resolver run grant (`secrets.ts`), the `[network] allow` parser (`network-config.ts`), the runtime's egress, spawn and env policy (`runtime-policy.ts`) with the guards that enforce it at the product's seams: the guarded fetch and the Dolt endpoint check (`egress.ts`) and the guarded spawn (`spawn-guard.ts`), and the effective role policy built from the same composition, with its digest, subset check and platform compilers (`effective-policy*.ts`, not yet read at runtime). The `arch.imports` lane enforces that no other runtime module reads the environment
- `src/store/` — layer L2: the store port and the only code that issues SQL (`specs/02-data-layer.md` §2), imported through `src/store/mod.ts`. `journal.commit` is the one mutation path: a batch's events, their projections and its declared unjournaled mutations (`store/unjournaled.ts`, each kind with the reason it has no event yet) commit in one transaction. Read-only readers cover events, sessions, memories (the loopback/non-loopback/MCP-stdio clearance rule lives in `store/memories.ts`), the model catalog, prompts and spend baselines. `store/sessions.ts` holds the session-record helpers over the port: session create and update through the journal, the session list and record reads, and the typed read-back of a session's events. `DoltStore` runs over one `mysql2` pool the composition root builds from `src/config/dolt.ts` and passes in (`createDoltPool` refuses any endpoint but the runtime policy's configured Dolt host and port); `MemoryStore` is the in-memory adapter for tests. Both pass `testing/conformance/store.ts`. `writeModelSelectedEvent` (`model-selected-event.ts`) commits the `model_selected` event through the journal. The readers get only a handle that runs a single `SELECT`; only the journal holds a write-capable connection. `mysql2` may be imported only here, which the `arch.imports` lane enforces. `store/generated/rows.ts` is generated from the DDL by `schema/codegen.ts` (row and insert types, column tuples and declarations, SQL enum unions; never hand-edited, and the `schema.codegen` gate lane fails when it is stale). Every event is built with its per-type constructor in `store/events/builders.ts`, so `journal.commit` takes only typed `EventInsert` values. At boot, `serve-unix` runs `DoltStore.assertCanonicalColumns`: a reachable database missing a canonical column stops the engine with the missing columns named; there is no fallback for an un-migrated database
- `src/budget/` — layer L2: per-session spend tracking and its gates, imported through `src/budget/mod.ts`: the tracker (`tracker.ts`: per-turn accumulation, the pre-call figures for every spend limit, the tool-progress mark the runaway limit measures from, and the `budget_summary` event written through the journal), spend baselines and the local-day boundary (`spend.ts`, read through the store's spend reader and the `Clock` port; a baseline sums every paid call's `provider_call` cost, so a turn that failed or halted counts too), the spend check (`envelope-gate.ts`: the per-call, runaway, turn, session and daily limits, one warn-then-confirm prompt per call, fail closed without a confirmation channel), the ceiling confirmation store (`confirmations.ts`: one `CeilingConfirmationStore` per engine, held by the engine's `SessionOwners`, which the composition root in `src/server/main.ts` builds, and reached by the runtime as each session's budget scope). Imports only `src/kernel/`, `src/contract/`, `src/config/`, and `src/store/`
- `src/context/` — layer L2: what the model sees on a turn, imported through `src/context/mod.ts`: workspace/repo context packing and AGENTS.md loading (`repo-context.ts`), operator global instructions loading (`operator-instructions.ts`: `[context] operator_instructions` / `DYFJ_OPERATOR_INSTRUCTIONS` for native loopback companion turns, with parent `realpath` + owner/no-shared-write checks, no-follow leaf + `(dev, ino)` TOCTOU verification, 64 KiB / 16,000-token fail-closed bounds, path-free warnings on missing or refused files, and path-free `operator instructions <config:context.operator_instructions>` source reporting), companion prompt composition (`prompts.ts`), transcript compression (`compression.ts`, which withholds `dispatch/read` result bodies from the compressor's input, so its user-role summary is not built from them; the coordinator's own assistant text, quotes included, is still copied), length-stop and context-overflow recovery (`length-recovery.ts`), request fitting (`request-fit.ts`: the input budget a request may fill on a model's context window, the window-bounding of a fresh tool result, and the shrinking of earlier tool results to a prefix plus a marker the model can read), and the conversation projection that rebuilds a session's prior turns from its events (`conversation.ts`). Imports `src/kernel/`, `src/contract/`, `src/config/`, `src/store/`, and provider types only
- `src/transport/` — layer L2: the JSON-RPC 2.0 process seam over Unix sockets (codec and framing, request dispatch, the duplex connection peer, socket-path resolution, the client connect, the server bind/accept loop, and the request-parameter sanitizers every method module runs its params through (`rpc-params.ts`)). The peer, client and listener depend on the byte-stream ports in `connection.ts` (`ByteConnection`, `ConnectionListener`, `SocketHost`); `node-socket.ts` is the one `node:net` adapter behind them and today the only non-test module that imports `node:net`; the `arch.imports` lane confines `node:net` to `src/transport/`. Imported through `src/transport/mod.ts` and importing only `src/kernel/`, `src/contract/`, and `src/config/`. The CLI reaches the engine only through it; the engine's method handlers are in `src/server/rpc/`. The Rust REPL client in `../core/dyfj-repl` speaks the same wire format, so framing, method names, error codes, and socket-path resolution stay byte-identical
- `src/providers/` — layer L2: model providers behind one `ProviderAdapter` interface (`specs/01-architecture.md` §5.2), imported through `src/providers/mod.ts`. `registry/` parses the catalog from the store's model reader (declared structurally, so `providers/` does not import `store/`), routes turns, holds the built-in local defaults, and dispatches each turn to the adapter serving the selected model's provider; a provider no adapter serves fails closed. One directory per API family (`openai-compatible/`, `anthropic/`, `gemini/`) holds its request, stream, usage and stop-reason code; `decisions/` holds the TypeSafe Jev `DecisionGate` backend behind the provider-neutral decision contract (`src/contract/decision.ts`): `jev-wire.ts` maps the contract's `predicate` / `choice` / `score` questions to the wire's `noul` / `choice` / `score`, carries a score answer's per-level `probabilities` through unchanged (the wire and the contract key them by the same 0-based rubric index, every level reported), refuses the request conditions it cannot send — a score rubric that repeats a level, a choice criteria map naming no alternative, a score rubric naming no level, and a request asking no question — before any request exists, carries the response's model identifier only when it is a plausible model name of at most 256 characters, defaults an unusable reported token count to zero rather than feeding it to `costUsd`, and validates every answer strictly; and `jev-adapter.ts` pins the endpoint to `https://api.typesafe.ai/v1/systemone`, reads `TYPESAFE_API_KEY` through the `Env` port trimmed, bounds the whole call by its `timeoutMs` deadline (a non-2xx body included), caps the response body at 256 KiB, settles a caller abort as the shared `ProviderRequestAbortedError` wherever it lands and a fired deadline as `ProviderUnreachableError` with reason `timeout`, and maps the remaining failures onto the shared provider failure classes, with the requests it refuses failing as `DecisionGateRequestInvalidError` rather than as response errors; it writes no event and no engine hook calls it yet; `shared/` holds what they share (SSE line reading, text tool-call extraction and its bounds and argument-coercion helpers, the DeepSeek DSML text tool-call dialect, token estimates, wire-safe tool names, base-URL rules); `http.ts` holds the `HttpTransport` port and the header deadline. The OpenAI-compatible adapter recovers a tool call a model writes as text in either dialect it is known to leak — a complete `<tool_call><function=NAME>…</function></tool_call>` block (Qwen) or a complete DeepSeek DSML `calls` / `function_calls` block (`shared/dsml-tool-calls.ts`; its tags are wrapped in the fullwidth vertical bar or the ASCII pipe, its invoke name resolves through the same wire-name mapping as a structured call, and a `parameter` marked `string="true"` is literal text while one marked `string="false"` is JSON and must parse) — only when the request offers every tool it names, so a forced conclusion, which offers none, never runs one; any tool-call markup left in the text that ran no tool (each function element of a complete Qwen block recovery did not run, counted once toward its innermost wrapper, plus unmatched `<tool_call>` openings when there are two or more, plus each whole DSML block left in the text or cut off after revealing DSML structure — a wrapper opening that never closed but did reveal an invoke name included) is reported as the result's `unparsedToolCallMarkup` count, which the engine records on the `provider_call` event and discloses as an `unparsedToolCallMarkupDetected` runtime event. Both
dialects are withheld from live output while they stream — including an opener
a tokenizer splits across deltas, and with the prose after a recovered block
forwarded as it arrives — and a candidate block is withheld only while it may
still turn out recoverable, so markup-shaped prose holds text back no longer
than one wrapper and invoke tag. A reply that ends inside a block the presenter
was still withholding drops that block from its text, while a block that closed
but does not follow the dialect is prose and the presenter carries on, so a
recoverable block later in the same reply is still recovered rather than shown.
A closed body recovery does not run as one whole block — malformed, naming a
tool the request did not offer, or holding an argument it cannot read — is not
shown raw either: the presenter releases its first character and re-reads the
rest under these same rules, so a complete call inside it is still withheld and
recovered and an incomplete one is still withheld until it settles or the reply
ends. The presenter and the finish strip read one per-candidate decision — a
block's *first* invoke name, and nothing later, read after the wrapper's own
whitespace and nowhere else — so the block a reader withheld is exactly the
block the strip cuts, and a wrapper quoted in prose cannot borrow an invoke
written further down the reply and hold back the text between them. A withheld
block's chunks are held as they arrived and only the carried tail plus the
newly arrived characters are probed for the close tag, so a long block costs
wall-clock time linear in the characters that arrived. A `parameter` marked
`string="true"` is budgeted on characters alone: the value is the model's
literal text and is never parsed, so its commas and brackets are content and a
long command line or file body is not refused for looking like deep or wide
JSON, while one past the canonical-JSON character budget still fails closed.
The Anthropic adapter keeps a buffered reply's blocks in order when the reply carries `thinking` or `redacted_thinking` blocks, as the result's `replay`, and the agent loop carries it on that tool step's assistant message, in memory only. The next request of the turn sends that reply back unchanged, as Anthropic requires within a tool turn, while the `system` prompt, the tools and every earlier message are what the reply was produced under (a SHA-256 digest of that prefix rides with it); after a forced conclusion, a context fit or a compression has changed the prefix, that reply and every later one are sent as text and tool calls without thinking. Nothing new is journaled, and a resumed session rebuilds history without thinking, which Anthropic allows across turns. A model whose catalog capabilities include `thinking-progress-updates` (Claude Sonnet 5.5) is sent `thinking: {"type": "adaptive", "display": "updates"}` with the `thinking-display-updates-2026-08-18` beta header, and the text and progress updates of each tool-calling reply reach the operator as text frames before its tools run, and the turn's buffered reply then goes out as frames too, since a client that saw frames does not print the reply from the result; other Anthropic models are sent no thinking configuration. Each result's `usage.cost` carries a `basis`: the OpenAI-compatible adapter sends an OpenRouter request the row's prices as `provider.max_price` and records OpenRouter's billed `usage.cost` (`provider_billed`) when the usage that carried it covers the whole call, and falls back to the catalog rates (`catalog_estimate`), as every other adapter does. The engine writes the basis to `events.cost_basis` on `provider_call` and, for the turn, on `model_response` (billed only when every call was). A provider's failures are classified at the adapter, never relayed: `shared/failure.ts` reads the HTTP status and the body's documented markers (OpenAI-compatible including llama-server and OpenRouter, Anthropic, Gemini) and the runtime's `fetch` rejection, and every adapter throws one `ProviderFailureError` subclass (`errors.ts`: context exceeded with the provider's counts, authentication failed, rate limited or out of quota or overloaded, model not found at the provider, unreachable (refused, unresolved, network, or the header deadline), a redirect the adapter refused to follow, request too large by size, an OpenRouter request no upstream would serve at or below its price cap (`ProviderPriceCapRefusedError`, which states the cap), and the unclassified `ProviderRequestFailedError`), each a `DomainError` whose message Workbench writes from the provider name, the model, the status and a recovery hint, so the operator line, the `turnFailed` frame and the `error` event carry the condition instead of the opaque `[Error, N bytes]` label. An unclassified failure keeps the opaque treatment of the foreign part (the body's byte count, or the `summarizeError` label of a transport throw) and adds the provider and status. Every adapter reads a non-2xx body through `shared/error-body.ts`, to a 64 KiB cap with the rest cancelled and the cut reported, counting bytes as they arrive. The body is matched and dropped; the fixtures the classifier is pinned to are in `../testing/providers/failure-fixtures.ts`, and the DSML fixtures assembled from captured replies are in `../testing/providers/dsml-fixtures.ts`. Every adapter passes the provider conformance kit (`testing/conformance/provider-adapter.ts`) with recorded fixtures replayed by the scripted `HttpTransport` fake (its request building and stream parsing are pinned there too, as further named cases), which passes the port's own conformance suite (`testing/conformance/http-transport.ts`) alongside real `fetch`. Adding a provider follows `../specs/recipes/add-provider.md`
- `src/tools/` — layer L2: the command primitive (`specs/01-architecture.md` §5.4), imported through `src/tools/mod.ts`. `CommandDefinition` (`definition.ts`) is the one tool shape; the registry (`registry.ts`), argument validation (`validate.ts`), the call-shape policy (`policy.ts`), the shared redactor that applies each definition's declared argument and result redaction to the durable `tool_call` event (`redaction.ts`), the tool-call decision record builder (`tool-call-decision-record.ts`: projects the invocation's finished evidence — the planner's plan, the approver's verdict with its `source`, and the result — onto one `DecisionRecord` written as a `policy_decision` event before the call's `tool_call` event, hanging under the tool call's span; an unknown command and a precheck refusal take the fixed no-plan forms; raw arguments enter only as the digest and the declared scoping values, and a call whose arguments hold an accessor or a value the canonical serializer refuses (checked by `validate.ts`'s `hasAccessorArgumentValue`, which walks own property descriptors and never reads a value itself) records the contract's no-digest and empty-scope forms instead of reading them), the deterministic mappings onto the permission decision contract (`policy-decision.ts`: a command's declared effects, an ACP tool kind and an existing `authz_basis` to the contract's classes and authority, plus the argument digest and the declared scoping values the record carries, read from own properties only, so a value inherited from the argument object's prototype is not one the call supplied; the pattern bounds a scoping value's characters and shape rather than its meaning, admitting `.`, `_`, `:`, `/` and `-` after the first character, so a path or a URL matches it as an identifier does; the scoping record is partial audit evidence rather than a picture of the call, since it holds only the names the command declared and cannot show whether a declared value failed the pattern or was never supplied; `authorityForBasis` classifies only a basis a decision started from and returns nothing for one it does not know, so an operator's answer and an unmapped new basis are not filed as rule decisions; the four-argument cap on a declared scoping list and which commands may offer a grant are obligations on the declaration validation and the grant consumers still to be written, so nothing here checks either; `policyDecisionEventFields` is the one exception that builds something: it projects a finished `DecisionRecord` onto the `policy_decision` event's columns (the principal, the verdict, the tool name and call id, the runner columns on an `agent_permission` request, and `content` as the record's canonical JSON, so equal records store equal content, which says nothing about row identity). The projection holds itself to 16 KiB, its own limit rather than the column's: it returns the whole record, retries past that with `request.scope` empty, and throws `DecisionRecordTooLargeError` rather than truncating a fitted copy still over or a record the shared canonical serializer refuses. `src/runners/acp/permission-record.ts` uses this projection to record ACP permission verdicts), the tool-call decision planner (`decide-tool-call.ts`), which turns a command's policy verdict plus the session's grants into one plan: the outcome, what decided it, the basis string, the key a session grant matches, and the contract form of the grant an approval would offer (evidence beside the key, not a second statement of it: `values` keeps the declared values that match `SCOPE_VALUE_PATTERN` and an `exact_call` digest is `""` whenever canonicalization produced no usable result, while the key compares the whole selection as its JSON rendering). When a call requires a grant key, selecting its arguments and serializing the tuple must succeed before approval. The empty digest fallback applies only after the key renders. The session-grant lookup lives there rather than inside `invoke.ts`'s approval path, so one function says what the call's decision is and `invoke.ts` only acts on it; the planner asks nobody and records nothing, it reads the session's grant registry once for a call whose preliminary eligibility says it may be granted and the plan carries that value back so an approved grant lands in the store the lookup read, it renders the grant tuple once with `JSON.stringify` and takes the offer's values and digest from element 1 of that render, and it names the id the call declared (`call.commandId`) rather than the registry's copy of it. An `exact_call` slot whose quoted strings alone are past the canonical character budget is not parsed, because its digest would be `""` regardless; the bound counts decoded code units, so a long slot that canonically renders short is still digested. A slot the bound clears is parsed at most once. A `deny` returns its plan before reading anything else, so the planner reads no argument, registry, containment scope or declaration for a refused call (a pre-flight refusal and an unknown command return before the planner, so neither has a plan), `invoke.ts` passes the policy context through untouched rather than spreading it (a spread would drop an inherited `loopback`), and `invoke.ts` re-exports its `sessionGrantKey` for callers, the operator's one-line failure reason, withheld when it echoes an argument value (`failure-reason.ts`), the subject and result status a live tool frame shows, derived from what that durable event keeps (`call-subject.ts`), and invoke-with-event (`invoke.ts`) serve every tool. `buildToolCatalog` (`catalog.ts`) is the one place a registry is assembled: the runtime's per-turn toolset, the `tools/list` and `tools/inspect` listing, and the Linear command set the linear extension resolves for friction all come from it. The builtin tools live beside their executors, each exported as a `define<Name>`: `builtin/memory.ts` (`memory.read`, `memory.search`), `builtin/models.ts` (`workbench.models`, offered on a loopback companion turn: the active model catalog's slug, provider, tier, access modality and input and output price per row, read through the same loader as `models/list` (`src/engine/model-catalog.ts`) and allowed without a prompt; it shows no base URL, API kind or config value), `builtin/publish.ts` (`publish/start`, `publish/status`, `publish/cancel` and `publish/push`, registered when `[publish]` is configured), `builtin/dispatch.ts` (`dispatch/start`, `dispatch/wait`, `dispatch/read` and `dispatch/send`, registered on loopback native and Codex depth-0 sessions when `[dispatch]` is configured; Codex receives them through the enabled Workbench bridge, with `<child-report>` and `<coordinator-message>` escaping in `builtin/dispatch-envelope.ts`), `builtin/file.ts` (the workspace file tools, with their executors split across `builtin/file-read.ts`, `file-write.ts`, `file-search.ts` and `file-glob.ts` over the shared containment and escaping in `file-access.ts`; each tool's own result cap (`read_file` 64 KiB, `grep_files` 128 KiB, `bash` 64 K characters) is a memory bound, not the model's: the engine bounds every result again against the window left for the turn, see `src/engine/` below; every call verifies the workspace root against the anchors in `builtin/root-anchors.ts`: one `RootAnchors` per engine, built in `server/main.ts` and handed to each turn through the engine's ports, so a root pinned on first use stays pinned for the engine's lifetime), `builtin/exec.ts` (`bash`, which runs in the workspace root or in the workspace directory its optional `cwd` names; under the `operator` posture on a loopback turn a call that `builtin/bash-allowlist.ts` classifies as read-only runs without a prompt, with basis `policy:allow:bash-allowlist`: a hand-written lexer accepts a small shell subset, chains of `git status|diff|log|show|rev-parse|branch --show-current`, `ls`, `cat`, `head`, `tail`, `wc`, `grep`, `rg` and `sed -n` line printing joined by `&&` or `;`, optionally led by the no-op `cd "$PWD" &&` (any other `cd` asks; pass `cwd` instead), a trailing `2>&1` and `| head` or `| tail`; each command and git subcommand accepts only the options in its `OptionSpec`, every operand and every file-valued option (attached or separate) must resolve inside the workspace with symlinks followed segment by segment, an option-shaped word is an option unless it follows `--` (bash starts with `PWD` and `OLDPWD` set to its real directory and no `CDPATH`), and anything else asks; such a call runs with git's program-running config switched off (`GIT_SAFETY_ENV`: no fsmonitor, no worktree or global attributes and so no textconv or filter driver, no implicit bare repository, no signature check, no pager), and the write tools refuse any path with a `.git` segment so repository config cannot be planted), `builtin/git.ts` (`git`), `builtin/remote-git.ts` (`remote_git`, host-side bounded remote git over SSH: typed `ls-remote`, `fetch` and `push`, always asking and never grantable, with [push approval](../docs/codex-tool-bridge.md#push-approval) bound to the remote, SSH endpoint, checked-out branch and full HEAD, verifying the layout through `builtin/publish-git.ts`, child env from the shared git child base with repository paths pinned and `GIT_NO_REPLACE_OBJECTS=1` for pushes, accepting only the operator's configured `[remote_git] ssh_auth_sock` / `DYFJ_REMOTE_GIT_SSH_AUTH_SOCK` socket when it is a live Unix socket — never an ambient `SSH_AUTH_SOCK`; an unusable configured socket fails the call naming the setting), each spawning through `builtin/bounded-process.ts`, which starts the command in its own process group and, at the call's timeout (for `bash`, 120 s unless the call's optional `timeoutSec` asks for another, up to a 600 s ceiling that is refused rather than clamped, with the effective deadline named in the approval prompt's title; 30 s for `git`), stops the whole group (TERM, a short grace, then KILL, each signalled through `/bin/kill` as the ACP runner signals its agent's group), drops output written after the deadline, and reports in the status line whether a descendant could have survived; the web capability tools are in `web/web.ts`, and their address check, which refuses a target it cannot verify as public, looks up hostnames through the `DnsResolver` port (`web/dns.ts`), whose `node:dns` `Resolver` adapter (a resolver per lookup on the system's default nameservers, read first so a process without the `sys` `networkInterfaces` grant reports the resolver unavailable; an abort cancels that lookup) and `ScriptedDnsResolver` fake both pass `testing/conformance/dns-resolver.ts`. Every tool the catalog can register passes the tool conformance kit (`testing/conformance/tool.ts`), which `src/tools/conformance.test.ts` runs over the builtins and the MCP-derived commands. Adding a tool follows `../specs/recipes/add-tool.md`
- `src/engine/` — layer L3: the turn pipeline (`specs/01-architecture.md` §5.1), imported through `src/engine/mod.ts`. It holds the turn entry (`turn.ts`: `executeTurn` runs a resolved turn under its session's lock, rebuilds the resumed conversation inside that lock, and binds boundary config and the transport's paid verdict; `turn-request.ts`: `resolveTurnFromBody` validates a turn request), session ownership (`session-owner.ts`: `SessionOwners` is the single writer for each session's turn lock (a turn that starts a new session gets its id allocated there at admission, so later turns naming it queue behind it), its budget scope (the ceiling confirmations, reached through `budgetScope`), its per-session approval grants (`session-grants.ts`, reached through `sessionGrants`: in memory only, never persisted, so a new session or a runtime restart has none; exact-command scoped for ordinary and `strict` `bash`, child-scoped for `dispatch/send`, and capability-scoped to `sandbox: "loopback-pty"` across commands, working directories, and timeouts within the same session and sandbox backend under `operator` when the client acknowledges `grantDescription`), its tool history (`tool-history.ts`, reached through `toolHistory`: a copy of each successful result whose durable event holds only the redaction sentinel, and of the arguments the model sent for a call whose command declares `redactArguments`, as the turn added them to the model's transcript, kept in memory for the engine's lifetime and never persisted, so a restart loses it; bounded to 64 sessions, 1,024 results and 2,000,000 characters per session, oldest dropped first; keyed by the turn's trace id and the call id, and readable only in the clearance scope that recorded it), and each admitted turn's cancel signal, a `TurnTicket` the server routes `turn/cancel` to), route resolution (`route.ts`: `resolveRoute` chooses the native or ACP runner and, for an ACP route, checks workspace trust and runs the paid-escalation preflight; `selectModelRoute` is the native turn's model selection; `confirmPaidRoute` is the one preflight both paths use), the resumed session's route (`session-model.ts`: before route resolution, a turn that names an existing session and no model, tier, hint or runner of its own is routed to the model the session last ran on, the model of its latest completed `provider_call` or `model_response` (compression calls excluded; `model_response` is an integrity write, so a turn whose best-effort `provider_call` write was skipped still counts; a model a turn only selected, or whose call failed, never dispatched or was cancelled, does not count) or of a later completed catalog-routed `agent_response` that recorded `model_id`, reported with the route reason `session_model` on native routes; a recorded model that is no longer routable fails the turn with `SessionModelUnavailableError` instead of falling back to the configured default, and a session whose latest completed turn ran on an external-agent runner with no recorded catalog model (a newer completed `agent_response` with `model_id` null, such as explicit `--runner` or older rows) fails it with `SessionRunnerNotRestorableError` rather than route the runner's conversation to an older native model), the observed provider call (`observed-call.ts`: `observedProviderCall` calls the provider, writes the `provider_call` event and records usage with the budget tracker, for both the agent loop and transcript compression), the engine's error classes and `classifyErrorKind` (`errors.ts`), and best-effort event writes (`event-writes.ts`). The native turn is `native-runner.ts` (`runWorkbenchRuntime`, which also hands an ACP route to the bound external-agent runner port), which runs the pipeline stages in order over an engine-owned `TurnState` (`turn-state.ts`, with the `NativeTurnPorts` the stages use: store, budget confirmations, clock, env, the provider transport, the spend rollup and the overflow compressor). The stages are `openSession` (`open-session.ts`: identity, budget posture, `session_start`), `buildContext` (`build-context.ts`: workspace root, repo or companion context, AGENTS.md elevation, the history-omission notice), `budgetGate` (`budget-gate.ts`: model selection, the entry spend check and the paid-consent check, `model_selected`) and `loadTranscript` (`load-transcript.ts`: the first call's conversation, with proactive compression through `compression.ts` on a model whose adapter sends the transcript (never on Gemini, which sends only the prompt), which the agent loop's overflow recovery and the request fit share; a compression request is sized against the compressor's own window, so an elder larger than it is compressed from its oldest turns in passes, with the rest kept verbatim between the summary and the tail until the next pass). `agentLoop` (`agent-loop.ts`) runs the model and tool steps up to its step budget (`step-budget.ts`: the soft limit, extension on progress, the ceiling, and an early stop on a stall or on spent spend, with each decision written as a `step_budget` event by `step-budget-events.ts`; the handoff instruction and the failed-handoff notice are text only, in `step-limit-handoff.ts`), and ends tool use early, with a no-tools concluding call, when the model repeats prior calls or a call is not approved (the model then reads an `approval_denied:` refusal in place of a result, `toolCallCompleted` carries `verdict: "approval_denied"`, and the operator gets control back); its calls go through `observed-turn.ts` (per-call gates, recording, frames) and `recovered-turn.ts` (length-stop recovery, and, on an adapter that sends the transcript, the refit-then-retry when a provider rejects a request as larger than its context window, where a refit that cannot bring the request under the window fails the turn with the provider's measured sizes rather than the fit's estimate; Gemini sends only the prompt, so its rejection fails the turn as context overflow without a retry). Every call is fitted to the selected model's context window first (`fit-request.ts`): the request is estimated with its tool definitions against the window less the output cap the request transmits in full (`modelTransmittedOutputCap`; a bounded default when it sends none, as a local request with no cap requested does), and one over that budget is shrunk before it is sent, earlier turns' tool results first (oldest first, to a 1 KiB prefix and a marker that says what was cut and how to get the rest), then elder turns compressed through `compression.ts`, then the current turn's results; a request that still does not fit fails the turn with `ContextWindowOverflowError` and is never sent (the estimate measures what the adapter puts on the wire, `modelRequestCarriesTranscript`: Gemini sends only the system prompt and the current prompt, so it is sized by those alone; the length-recovery retries are fitted the same way, shrinking only). Each tool result is bounded the same way as it is produced, to its share of the window left for the turn, so a result larger than the window (a search over the whole workspace, a whole changelog, a test run's output) reaches the model cut and marked rather than failing the call. Shrinking is a projection of what the model is sent: the durable `tool_call` event keeps the result within its own column limit, and resume rebuilds from the events, where the next turn's fit shrinks again. Both are reported as `toolResultTrimmed` and `contextFitted` runtime events. On that rebuild, a successful result whose event holds exactly the redaction sentinel (`bash`, `git`, Linear, MCP and web) is replayed from the session owner's tool history when this caller's clearance recorded it, and otherwise as a line saying the output is not available and that rerunning the command shows it, never as the bare sentinel. A replayed call to a command that declares `redactArguments` is handled the same way: the arguments the model sent come from that history, and a call with no saved arguments replays `{"_withheld": "arguments not kept in session history"}` rather than the sentinel. The decision is the command's, keyed on its id (`redactsArgumentsById`), never the persisted value, so a command that declares no argument redaction replays what it was given unchanged. `finalize.ts` ends every turn: `completeTurn` records a finished or cancelled turn, `failTurn` classifies a failure by its real class (a classified provider failure is recorded as an expected condition, with its class in the `error` event's `provider_error_class` and its Workbench-written message as the content), and `finalize` writes `session_end`, the budget summary, the receipt and the session record, then returns the result or rethrows the turn's error after the receipt. Receipt and tally formatting are in `receipt.ts`, the next-work worklet in `next-work.ts`, runtime-event delivery in `runtime-events.ts`, and the runtime's input/services/result types in `runtime-types.ts`. A turn calls back to its caller only through the ports on its input: the `Approver` (paid escalation, spend checks, tool approval and ACP permission options), the `FrameSink` (runtime events, text deltas and narration), and its ticket's `CancellationWindow`; the spend rollup and the context-overflow compressor are services (`WorkbenchRuntimeServices`). Engine tests run on `node:test` against the fakes in `testing/builders/engine.ts`, with no mocked modules: per-stage units, and component tests (`*.component.test.ts`, with `engine.component.test.ts` for the whole pipeline) that drive whole turns through a scripted provider transport, the real provider adapters and the real tool catalog.
- `src/extensions/` — layer L4: optional features behind the Extension interface, one directory per extension, each importing only lower layers and never another extension; the core never imports them, only `src/server/` and the CLI's `client.ts` entries do. `extensions/ideas/` serves two extensions, `ideas` (`ideas/mark`, `ideas/list`, `ideas/get`) and `packets` (`packets/draft`, `packets/list`, `packets/get`), built as a pair by `createIdeaPacketExtensions` over one `IdeaPacketRegistry` the pair owns (a packet references its idea, and eviction crosses the two). The registry is in memory, so ideas and packets last as long as the engine process. `idea-packet.ts` is the domain (marking, drafting, the Markdown rendering); `client.ts` is what the REPL imports for its in-process `unix: false` path, whose registry the REPL session owns. `extensions/linear/` holds the bounded Linear issue-creation tool (`linear-tools.ts`), whose builder the composition root hands MCP discovery as its `buildIssueCreationCommand` port, so discovery never imports it; and the `linear` extension, which resolves once, from the discovered commands, the Linear commands other extensions call (`get_issue`, `list_comments`, and `create_comment` or `save_comment`) and invokes them through one registry of exactly those commands, each call receipted. `extensions/friction/` holds `friction/post` (`mod.ts`) and its numbering and comment domain (`friction.ts`); it reaches Linear only through those resolved commands, which arrive in `ExtensionDeps.linear`, asks the client, through the deps' `toolApprover`, only for a call the call-shape policy marks as needing approval, and owns the queue that runs posts one at a time. Its `client.ts` gives the REPL's `/friction` command the context normalization and receipt type. The `arch.imports` lane enforces that only `src/server/` and `src/cli/` import `extensions/` (`importOnlyFrom` in `scripts/arch-layers.json`)
- `src/server/` — layer L5: the engine server. `rpc/` holds one RPC method module per namespace, each a `build<Namespace>Handlers(deps)` over only the readers and settings it uses: `runtime.ts` (`runtime/liveness`, `runtime/status` with the method catalog, the code fingerprint and the client and in-flight-turn counts, `runtime/stop` and its conditional `ifSoleClient` form), `surface.ts` (`surface/snapshot`), `models.ts`, `sessions.ts`, `events.ts` and `tools.ts`, with the mapping of a client's `approval` answer to a verdict in `approval.ts` (also `approverOver`, the one turn approver both the client path and the parked path build, so an answer is parsed the same fail-closed way whoever gave it), and `approvals.ts` (`approvals/pending` and `approvals/answer`, the operator's methods for parked approvals), and `workers.ts` (`workers/list`, a read-only runtime-socket method, not registered as an agent tool, that returns the dispatched child sessions owned by a coordinator session with `awaiting_approval` state and pending counts for in-flight turns, plus up to three bounded, sanitized recent activity lines built from tool names, allowlisted locator keys, response outcomes, and error classes while omitting parked-approval events, tool results, and body/command arguments). `turn-core.ts` resolves and runs a turn with the approver and frame sink its caller passes in, and refuses a turn that names a session with a parked approval or a headless turn running (`HeadlessSessions`, written only by the headless service, from the turn's start when it resumes a session or its `sessionStart` when it opens one, until it settles). `headless-turn.ts` (`buildHeadlessTurns`, exposed as `startHeadlessTurn` on the served runtime) runs a turn with no client connection: its sink learns the session from the `sessionStart` event, and its approver parks each request raised after that in `parked-approvals.ts` (a request raised before it, or whose park cannot be recorded, is denied). `ParkedApprovals` is the single writer of the pending set: it lists a request only after its `approval_parked` event is written, and settles it when it is answered, times out 24 hours after the request as a denial, or is withdrawn by the turn's cancellation, writing a best-effort `approval_resolved` that the turn does not wait for. It lives in memory only, so a restart loses it. `dispatch.ts` (`DispatchService`, with preflight planning in `dispatch-plan.ts` and structured event emitters in `dispatch-events.ts`) starts and tracks depth-1 child turns through `headless-turn.ts` for `dispatch/start` and `dispatch/send`, parks their approvals in `ParkedApprovals`, notifies connected coordinator clients of parked child approvals (`childApprovalParked`) and child settlements (`childSettled`, structured `idle`/`failed`/`cancelled` metadata only, suppressed for abandoned children or after the dispatch service closes) via `rpc/turn.ts`, and releases idle child width slots after 30 minutes with a best-effort request to drop the child's warm ACP handle. `extensions.ts` defines the Extension interface (`../specs/01-architecture.md` §6): an extension has an id and returns its JSON-RPC methods from the `ExtensionDeps` the composition root hands it (the session readers, the Linear commands, and `rpcToolApprover`, which asks the client to approve a tool call the call-shape policy gates, and fails closed), and `buildExtensionHandlers` merges them, refusing a duplicate id or method. `turn.ts` holds `turn` and `turn/cancel`: it admits each turn through the engine's `SessionOwners`, records which turn each connection is running so `turn/cancel` reaches only its own, carries approvals to the client as server-initiated `approval` requests and streams deltas and runtime events back as `stream` notifications. The tests call the handlers through the transport's `dispatchRequest` (`testing/builders/rpc.ts`) with a scripted client context, with no socket. `lifetime.ts` owns the count of connected clients, which the transport reports, and stops an autostarted runtime 10 s after its last client leaves. `main.ts` is the composition root and the engine entrypoint (`dyfj start` runs it; its SIGINT handling is in `sigint.ts`): it loads the config, resolves secrets, builds the store (and runs the boot-time column check), the external MCP commands (handing discovery the Linear extension's issue-creation builder), the session owners, the turn runtime (binding the ACP runner and its warm-session map) and the ACP session map, builds the static extension list (every extension enabled; each engine owns its extensions' state), wires every RPC module and the extensions' methods, and binds the socket. `serveWorkbenchUnix` is that composition without the boot, which the socket-level tests (`main.integration.test.ts`, `console-canary.integration.test.ts`, `events-asof.integration.test.ts`) build over their own store
- `src/cli/` — layer L5: the `dyfj` client's non-interactive parts, the ones that stay in TypeScript while the interactive REPL in `src/cli.ts` is replaced by the Rust client in `../core/dyfj-repl`. `main.ts` is the client entrypoint (the launcher and the golden harness run it on Node): it parses the arguments and dispatches to a one-shot turn, a subcommand or the REPL. `args.ts` holds argument parsing (also the launcher's validity contract, through `--parse-check`), config resolution and the help text; `io.ts` the client's ports (the terminal `Io`, the turn's Ctrl-C source and the socket `ConnectFn`) and their real adapters. `turn-client.ts` builds the turn request and runs a turn over the socket: it streams frames to its handlers and owns turn cancellation (`turn/cancel`, its acknowledgement and settle deadlines). `posture.ts` reads and prints the REPL's posture line and the `runtime is behind the working tree` warning, and holds an interactive session's connection to the runtime between turns, so an autostarted runtime does not stop under an idle REPL. `approval.ts` answers a mid-turn approval request interactively (an ACP permission option, a mutating tool, or a spend check), printing C0/C1 control characters other than newline in its title and arguments as visible `\xNN` escapes, and fails closed without a terminal; on a request the runtime marks `grantable` (`bash` or `dispatch/send`) it asks `approve? [y/N/s]`, where `s` allows that exact command (ordinary and `strict` `bash`), that child label (`dispatch/send`), or `sandbox: "loopback-pty"` across commands, working directories, and timeouts within the same session and sandbox backend (under `operator` on macOS when the client acknowledges the displayed `grantDescription`) for the rest of the session; `exec` and the REPL share it. `render/` holds the turn's terminal output: streaming markdown (`streaming-markdown.ts`, `turn-output.ts`, which also renders runtime events as status lines), the busy spinner and its label sanitizing (`busy-spinner.ts`, `turn-spinner.ts`), the receipt line (`receipt.ts`) and error reporting (`errors.ts`). `commands/` holds one module per command (`exec`, `models`, `sessions`, `status` with the liveness probe, `stop`, `start`), and `freshness.ts`, the launcher-internal `--freshness-probe` that restarts a stale autostarted runtime. `launcher/grants.ts` reads the launch-resolved configuration the runtime policy is composed from (memory MCP and external MCP hosts, `[network] allow`, the Node executable, the secrets resolver and its inherited env names) and builds the runtime's Node arguments, and `launcher/runtime.ts` starts the runtime on the client's own Node from a trusted prototype root, foreground or autostarted. The client imports only `kernel/`, `contract/`, `config/`, `transport/` and `extensions/*/client.ts`, which the `arch.imports` lane checks; the launcher takes its net-grant and memory-endpoint rules from `config/`, so the client has no baselined exception. Tests use the `FakeIo` terminal fake and the scripted connectors in `testing/builders/turn-client.ts`; the real-socket `stop`, `status` and turn round-trip cases are integration tests
- `src/tools/mcp/transport.ts` — the MCP transport every MCP consumer shares: the byte-bounded fetch, the untrusted-result framing, bearer-header construction, and the one SDK client factory, used by the external MCP adapter (`src/tools/mcp/adapter.ts`, which derives a `CommandDefinition` from each configured server's discovered tools), the web tools (`src/tools/web/web.ts`), and memory recall (`src/tools/mcp/memory-search.ts`); `src/tools/mcp/conformance.ts` holds the MCP trace-context propagation, list freshness and retry rules they share. The memory record format, untrusted-memory framing and system-prompt assembly are in `src/tools/builtin/memory-records.ts`
- `mcp/` — MCP server (`server.ts`), a separate stdio entrypoint that builds its own `DoltStore` and reads and writes through the same journal and readers as the runtime
- `scripts/export-otlp.ts` — standalone OTLP/HTTP batch trace exporter over Dolt `events`, outside the runtime graph (`tooling` unit). Combines the pure `scripts/otlp-mapper.ts` projection (GenAI semantic conventions `invoke_agent`/`chat`/`execute_tool` plus OpenInference metadata `openinference.span.kind`, `session.id`, `llm.model_name`, `llm.provider`, `tool.name`, and `llm.token_count.*` on per-call `LLM` spans or on the `AGENT` root only when no token-bearing `provider_call` child spans exist, synthesized `approval.wait` spans, ACP outer-evidence rollups, `links[]` between exported coordinator/child and multi-turn rows, and `Resource` tags for `--service-name`, `--env`, `--node`), the zero-dependency proto3 encoder `scripts/otlp-protobuf.ts` (`application/x-protobuf`, default for HTTP POST, with `--format json` optional), and `scripts/otlp-transport.ts` (allows plain `http://` only for literal `127.0.0.0/8`, `::1`, or `localhost`, requires `https://` elsewhere, rejects embedded URL credentials, refuses HTTP redirects with `redirect: "manual"`, bounds `--batch-size` and `--timeout-ms`, and reports partial batch delivery counts on failure). Reads Dolt strictly through `selectOnly` (`--session` repeatable with bounded `--include-children` discovery on by default, or strict ISO-8601/relative `--since`/`--until`, reporting row or discovery truncation explicitly), supports `--endpoint` (default `http://127.0.0.1:6006/v1/traces` for local Arize Phoenix), `--out <file>` (written `0600` refusing a symlink at the output path), and `--dry-run`. Defaults to metadata-only (omitting `content`, `thinking`, `tool_arguments`, `tool_result`, and `runner_workspace` at the SQL and mapper layers); `--include-content` caps each fetched content/thinking/tool column in SQL (`LEFT(..., 16385)` characters), emits bounded `dyfj.thinking` plus OpenInference `input.value`/`output.value`/`tool.parameters` (trimmed to 16 KiB UTF-8, labeling tool arguments `application/json` only when still valid JSON), and is refused for non-loopback HTTP endpoints.
- `diagnostics/` — the manual local-provider and event-sequence diagnostic helpers (`model-response-modes.ts`, `context-size-response.ts`, `structured-output.ts`, `workbench-events.ts`) that the `examples/` programs run; outside the runtime graph, so no runtime module may import them
- `examples/` — diagnostic programs, verification helpers, and historical transport spikes; these are not operator launch paths

The diagnostics, `verify-workbench-events` and the `smoke` example are npm
scripts in `package.json` that run on Node and print their usage with `--help`
(`npm run <name> -- --help`); all but `smoke` load `.env` when it exists. The
`context-size-response`,
`model-response-modes`, `structured-output` and `structured-output-streaming`
scripts are manual local-provider diagnostics.
Pass their `--model` and `--base-url` options (after `--`) when testing the current local
stack; their built-in values target the registry's local default,
`mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit` on `http://localhost:8000/v1`.
`verify-workbench-events` is the live event-sequence check, and `smoke` prints
the Node version. The transport implementation lives in `src/transport/`,
with the engine's method handlers in `src/server/rpc/`.

## Where this is heading

Components in `src/` that prove out and stabilize will get re-implemented in `../core/` (Rust). TypeScript stays here for prototyping anywhere that velocity matters more than substrate-level correctness; Rust earns its way in component by component.
