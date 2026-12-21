# Codex Tool Bridge

Detailed reference for running Codex over ACP with Workbench's bridged MCP tools, workspace roots, approvals, and continuity. See the [root README](../README.md) for overview and decisions.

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
On loopback turns, a resolved primary workspace also offers the host-side `remote_git` tool when
the runtime holds workspace-root anchors. It offers `ls-remote` (read remote refs),
`fetch` (sync one remote's `refs/remotes/<remote>/*`, no tags, submodules
or `FETCH_HEAD`, pruning only with `prune: true`) and [push](#push-approval). It runs
git on the host, outside Codex's sandbox and isolated `HOME`, so a session can
reach an SSH remote with the operator's credential source without forwarding
`SSH_AUTH_SOCK` into Codex. It accepts a configured remote name and, for
`ls-remote`, optional ref patterns. Only SSH remotes are reached.
The tool verifies the trusted git layout and refuses endpoint
rewrites by `url.*.insteadOf` detected at resolution time. It pins `core.sshCommand` to
non-interactive SSH with agent forwarding and connection reuse disabled,
and every call asks the operator (`ask` under both
postures, never grantable for a session). Its credential source is the
operator's explicit `[remote_git] ssh_auth_sock` /
`DYFJ_REMOTE_GIT_SSH_AUTH_SOCK` setting. Only the `remote_git` child process
tree receives the socket path through `SSH_AUTH_SOCK`. Codex receives neither
setting. The tool ignores ambient `SSH_AUTH_SOCK`. A configured path that
does not name a live Unix socket fails the
call with a message naming the setting.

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
it offers are `git`, `remote_git`, `dispatch_start`, `dispatch_wait`,
`dispatch_read` and `dispatch_send`. The bridged `git` shares the native tool's environment,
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

The project configuration pins adapter version `2.14.1` exactly, and the root
`package-lock.json` records its transitive graph and registry integrity. The runtime reads
the installed package metadata and rejects metadata that does not declare
version `2.14.1`.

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

## Push approval

Native and bridged loopback calls use the same `remote_git` command. For
`operation: "push"`, supply all four arguments below.

| Argument | Required value |
| --- | --- |
| `remote` | Configured remote name, even for `origin` |
| `endpoint` | Exact SSH URL from `remote.<remote>.url`, such as `git@example.org:team/repo.git` |
| `branch` | Current short branch name, such as `feature/example` |
| `head` | Current 40-character lowercase SHA-1 commit ID from `git rev-parse HEAD` |

Push accepts SSH endpoints containing only ASCII letters, digits and
`._@:/~-`. The remote must have a default branch with a commit. Its name
must use the same restricted branch syntax as the local branch.

The runtime checks the local checkout and destination before prompting.
Each approval covers one call, including an SSH lookup of the remote's
symbolic HEAD. After approval it rechecks the layout, branch, commit and
endpoint both before and after the SSH lookup. It refuses a separate
`pushurl`, a matching
`pushInsteadOf` rewrite or a configured remote named after the URL itself. It checks
the effective URL before pushing. Keep trusted host and repository Git
configuration stable until the push finishes. Git reads it again when
starting the push. The tool compares the requested branch with
`main`, `master` and the live default branch without regard to ASCII case
and refuses any match. The lookup must identify one symbolic HEAD and its
commit. Other refs ending in `/HEAD` do not count. Local tracking refs cannot establish
the default. The lookup and push are separate Git operations. Server-side
branch protection remains authoritative if the default changes between them.

The destination is always `refs/heads/<branch>`. The tool accepts no
flags, force options or caller-supplied refspecs. It sends no extra tags or
submodules. Durable tool events redact the endpoint and the Git result.
This operation neither runs `publish/*` nor opens a pull request.
