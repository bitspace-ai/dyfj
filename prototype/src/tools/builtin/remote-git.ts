/**
 * Host-side bounded remote git over SSH. A push requires a fresh approval
 * for one branch at its current commit and one verified destination.
 *
 * Why host-side: a Codex runner keeps an isolated HOME and scrubbed
 * environment (no `SSH_AUTH_SOCK`) and its sandbox denies network and Unix
 * sockets, so a shell `git fetch` there fails at SSH auth even after approval.
 * Forwarding `SSH_AUTH_SOCK` into that runner would hand silent SSH
 * authentication to every escalated shell command in the session. This tool
 * runs git on the host, with the operator's own credential source, and the
 * operator approves each call.
 *
 * What bounds the call:
 *
 * - **A closed operation set and a typed argv.** The caller names a configured
 *   remote and, for `ls-remote`, ref patterns. The push endpoint argument
 *   must match the repository's own `remote.<name>.url`.
 * - **The endpoint is checked, not assumed.** The URL must be an SSH URL, and
 *   `git ls-remote --get-url` must report the same endpoint: a `url.*.insteadOf`
 *   rewrite detected at resolution time is refused.
 *   Only the ssh transport is allowed, so `ext::` and `file://` are refused
 *   whatever a config says.
 * - **`fetch` changes only `<remote>`'s remote-tracking namespace.** The child
 *   gets `--refmap=` to ignore configured fetch mappings and an explicit
 *   refspec, `+refs/heads/*:refs/remotes/<remote>/*`. The flags
 *   `--no-tags`, `--no-prune-tags`, `--no-recurse-submodules`,
 *   `--no-write-fetch-head` and the matching config keys keep tags, submodules
 *   and `FETCH_HEAD` out of it. Prune runs only when the call asks.
 * - **The worktree is verified first** with `readPublishGitLayout` (BIT-786):
 *   anchored workspace root, trusted layout, no `include`, no per-worktree
 *   config. After discovery, resolution and execution share the same
 *   `GIT_DIR` and `GIT_WORK_TREE` pins.
 * - **Every child environment is an allowlist** (the shared git child base —
 *   no runtime credentials), plus the operator's SSH agent socket when one is
 *   configured and is really a Unix socket.
 * - **`core.sshCommand` is pinned to a non-interactive `ssh`**, so repository
 *   config cannot point an SSH operation at another program while host ssh
 *   still runs.
 *
 * Stated limits: the credential source is the operator's explicit setting
 * (`[remote_git] ssh_auth_sock` / `DYFJ_REMOTE_GIT_SSH_AUTH_SOCK`), never an
 * ambient `SSH_AUTH_SOCK`: a runtime forwards no ambient socket into a pane's
 * children. Without a configured socket, ssh uses the non-agent authentication
 * allowed by the host ssh configuration. A socket that does not accept connections
 * at call time is refused with a diagnostic naming the setting, never echoed
 * back and never replaced by an ambient socket. The child is host git, like
 * the publish tool, so the operator's own git and ssh configuration is outside
 * this module.
 */

import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Env } from "../../config/mod.ts";
import { pathFreeReason } from "../../kernel/mod.ts";
import { type BoundedResult, formatBoundedResult, runBounded } from "./bounded-process.ts";
import {
  type GitConfigEntry,
  type GitLayout,
  PUBLISH_GIT_CONFIG,
  gitChildEnvBase,
  gitConfigArgs,
  gitConfigEnv,
  layoutsMatch,
  readPublishGitLayout,
} from "./publish-git.ts";
import type { CommandCall, CommandDefinition } from "../definition.ts";
import type { RootAnchors } from "./root-anchors.ts";

export const REMOTE_GIT_OPERATIONS = ["ls-remote", "fetch", "push"] as const;

export type RemoteGitOperation = typeof REMOTE_GIT_OPERATIONS[number];

/** The default remote name when a call names none. */
export const DEFAULT_REMOTE = "origin";

/**
 * A remote name: 1-64 characters, starting alphanumeric, of letters, digits,
 * `.`, `_` and `-`, with no `..`, no trailing `.` and no `.lock` suffix. The
 * schema pattern and `isRemoteName` are the same rule.
 */
export const REMOTE_NAME = /^(?!.*\.\.)(?!.*\.lock$)(?!.*\.$)[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

/** A `ls-remote` ref pattern: a ref-name-shaped word, never an option. */
const REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/*-]{0,255}$/u;
const BRANCH = /^(?!.*\.\.)(?!.*\.lock(?:\/|$))(?!.*\/$)(?!.*\.$)[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/u;
const HEAD = /^(?!0{40}$)[0-9a-f]{40}$/u;

const MAX_PATTERNS = 20;
const DEFAULT_MAX_BYTES = 64 * 1024;
const REMOTE_GIT_TIMEOUT_MS = 120_000;

/**
 * The pinned `core.sshCommand`: host ssh, non-interactive. Repository config
 * could otherwise name any program this tool would run.
 */
export const SSH_COMMAND =
  "ssh -o BatchMode=yes -o IdentityAgent=SSH_AUTH_SOCK -o ForwardAgent=no -o ControlPath=none";

/**
 * The config block every remote-git child gets: the publish block minus its
 * `/bin/false` ssh pin (this tool does run ssh), plus the transport, tag,
 * prune and submodule bounds. Each entry carries its why.
 */
export const REMOTE_GIT_CONFIG: readonly GitConfigEntry[] = Object.freeze([
  ...PUBLISH_GIT_CONFIG.filter(([key]) => key !== "core.sshCommand"),
  [
    "core.sshCommand",
    SSH_COMMAND,
    "repository config could point any ssh operation at any executable; this " +
      "pins a non-interactive host ssh instead of disabling ssh",
  ],
  [
    "protocol.allow",
    "never",
    "only the ssh transport is allowed, whatever a config file says",
  ],
  [
    "protocol.ssh.allow",
    "always",
    "the one transport this tool uses; paired with protocol.allow=never",
  ],
  ["fetch.followTags", "false", "fetching refs must not bring tags along"],
  [
    "fetch.pruneTags",
    "false",
    "prune must stay inside the selected remote-tracking namespace",
  ],
  ["fetch.prune", "false", "prune happens only when the call asks for it"],
  ["submodule.recurse", "false", "no submodule fetch or update is part of this tool"],
  ["push.pushOption", "", "clear configured instructions to remote hooks"],
] as GitConfigEntry[]);

/** `-c key=value` arguments for the pinned config, for git this module starts. */
export function remoteGitConfigArgs(): string[] {
  return gitConfigArgs(REMOTE_GIT_CONFIG);
}

/** The `GIT_CONFIG_*` block every child of this tool receives. */
export function remoteGitConfigEnv(): Record<string, string> {
  return gitConfigEnv(REMOTE_GIT_CONFIG);
}

/** What one call asked for, after validation. */
interface PushRequest {
  operation: "push";
  remote: string;
  endpoint: string;
  branch: string;
  head: string;
}

export type RemoteGitRequest = PushRequest | {
  operation: "ls-remote" | "fetch";
  remote: string;
  patterns: readonly string[];
  prune: boolean;
};

export type RemoteGitPlan =
  | { request: RemoteGitRequest; error?: undefined }
  | { request?: undefined; error: string };

/**
 * Whether `name` is a legal remote name: non-empty, at most 64 characters,
 * alphanumeric first character, and no git ref-name component hazards (no
 * `..`, no `@{`, no slash, colon, whitespace or control character, no leading
 * or trailing dot, no `.lock` suffix).
 */
export function isRemoteName(name: string): boolean {
  return REMOTE_NAME.test(name);
}

/**
 * Validate a call's arguments into a request. Every value is checked here so
 * nothing caller-supplied reaches an argv unchecked; the schema refuses the
 * same shapes before any approver is asked.
 */
export function parseRemoteGitArguments(
  args: Record<string, unknown>,
): RemoteGitPlan {
  const operation = args["operation"];
  if (typeof operation !== "string" || operation === "") {
    return {
      error: `error: operation is required (${REMOTE_GIT_OPERATIONS.join(", ")})`,
    };
  }
  if (!(REMOTE_GIT_OPERATIONS as readonly string[]).includes(operation)) {
    return {
      error:
        `error: unsupported remote git operation. Allowed: ${
          REMOTE_GIT_OPERATIONS.join(", ")
        }.`,
    };
  }
  const op = operation as RemoteGitOperation;

  let remote: unknown = args["remote"];
  if (remote === undefined && op !== "push") remote = DEFAULT_REMOTE;
  if (typeof remote !== "string" || !isRemoteName(remote)) {
    return {
      error:
        "error: remote must be a configured remote name: letters, digits, " +
        "'.', '_' and '-', starting with a letter or digit, at most 64 " +
        "characters, with no '..' or '.lock'",
    };
  }

  if (op === "push") {
    const { endpoint, branch, head } = args;
    if (Object.keys(args).some(key => !["operation", "remote", "endpoint", "branch", "head"].includes(key))) {
      return { error: "error: push takes only remote, endpoint, branch and head" };
    }
    if (typeof endpoint !== "string" || !isSshRemoteUrl(endpoint) ||
        !/^[A-Za-z0-9._@:/~-]+$/u.test(endpoint)) {
      return { error: "error: push requires the exact configured SSH endpoint" };
    }
    if (typeof branch !== "string" || branch.length > 256 || !BRANCH.test(branch) ||
        /^(main|master)$/iu.test(branch)) {
      return { error: "error: push requires a non-protected local branch name" };
    }
    if (typeof head !== "string" || !HEAD.test(head)) {
      return { error: "error: push requires the full 40-character HEAD commit" };
    }
    return { request: { operation: op, remote, endpoint, branch, head } };
  }
  if (["endpoint", "branch", "head"].some(key => Object.hasOwn(args, key))) {
    return { error: "error: endpoint, branch and head apply to push only" };
  }

  const rawPatterns = args["patterns"];
  let patterns: string[] = [];
  if (rawPatterns !== undefined) {
    if (!Array.isArray(rawPatterns)) {
      return { error: "error: patterns must be an array of ref patterns" };
    }
    if (rawPatterns.length > MAX_PATTERNS) {
      return { error: `error: at most ${MAX_PATTERNS} patterns per call` };
    }
    for (const entry of rawPatterns) {
      if (typeof entry !== "string" || !REF_PATTERN.test(entry)) {
        return {
          error:
            "error: each pattern must be a ref name or glob: letters, digits, " +
            "'.', '_', '-', '/' and '*', starting with a letter or digit, at " +
            "most 256 characters",
        };
      }
    }
    patterns = [...rawPatterns as string[]];
  }

  const prune = args["prune"];
  if (prune !== undefined && typeof prune !== "boolean") {
    return { error: "error: prune must be a boolean" };
  }
  if (prune === true && op !== "fetch") {
    return { error: "error: prune applies to fetch only" };
  }
  if (patterns.length > 0 && op !== "ls-remote") {
    return { error: "error: patterns apply to ls-remote only" };
  }

  return { request: { operation: op, remote, patterns, prune: prune === true } };
}

/**
 * The exact argv for one request against the resolved URL. Exported because
 * the argv is the security surface: tests assert it directly.
 */
export function buildRemoteGitArgv(
  request: RemoteGitRequest,
  url: string,
): string[] {
  if (request.operation === "push") {
    return [
      "push", "--no-force", "--no-follow-tags", "--no-recurse-submodules",
      "--no-signed", "--receive-pack=git-receive-pack", "--", url,
      // A bare SHA can resolve as a same-named branch in a push refspec.
      `${request.head}^{commit}:refs/heads/${request.branch}`,
    ];
  }
  // `--upload-pack` pins the remote command git runs over ssh, so a
  // repository's `remote.<name>.uploadpack` cannot choose a program.
  const uploadPack = "--upload-pack=git-upload-pack";
  if (request.operation === "ls-remote") {
    return ["ls-remote", uploadPack, "--", url, ...request.patterns];
  }
  return [
    "fetch",
    "--refmap=",
    "--no-tags",
    "--no-prune-tags",
    "--no-recurse-submodules",
    request.prune ? "--prune" : "--no-prune",
    "--no-write-fetch-head",
    "--no-auto-maintenance",
    "--no-auto-gc",
    uploadPack,
    "--",
    url,
    `+refs/heads/*:refs/remotes/${request.remote}/*`,
  ];
}

/**
 * Whether `url` is an SSH remote endpoint: an `ssh://` URL with a host, or the
 * scp-like `user@host:path` form. Every other transport is refused.
 */
export function isSshRemoteUrl(url: string): boolean {
  if (url.length === 0 || url.length > 2048) return false;
  if (/[\s\u0000-\u001f\u007f]/u.test(url)) return false;
  if (url.startsWith("ssh://")) {
    const rest = url.slice("ssh://".length);
    const slash = rest.indexOf("/");
    if (slash <= 0) return false;
    const authority = rest.slice(0, slash);
    const path = rest.slice(slash + 1);
    if (path === "" || authority.startsWith("-")) return false;
    const at = authority.lastIndexOf("@");
    const hostPort = at === -1 ? authority : authority.slice(at + 1);
    const colon = hostPort.lastIndexOf(":");
    const host = colon === -1 ? hostPort : hostPort.slice(0, colon);
    if (!validSshHost(host)) return false;
    if (colon !== -1) {
      const port = hostPort.slice(colon + 1);
      if (!/^[1-9][0-9]{0,4}$/u.test(port) || Number(port) > 65535) return false;
    }
    return true;
  }
  // scp-like: `<host>:<path>`, with no `/` before the colon.
  if (url.includes("://")) return false;
  const colon = url.indexOf(":");
  if (colon <= 0) return false;
  const hostPart = url.slice(0, colon);
  const path = url.slice(colon + 1);
  if (path === "" || path.startsWith(":") || hostPart.startsWith("-")) return false;
  if (hostPart.includes("/") || hostPart.includes("\\")) return false;
  const at = hostPart.lastIndexOf("@");
  const host = at === -1 ? hostPart : hostPart.slice(at + 1);
  return validSshHost(host);
}

function validSshHost(host: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u.test(host);
}

/**
 * The SSH agent socket status for one call: what the resolver named, and
 * whether it is a socket a child may be pointed at.
 */
export interface SshAgentChoice {
  /** The socket path forwarded to the child, when one is. */
  readonly socket?: string;
  /** What the resolver named, when it named something. */
  readonly configured?: string;
}

export type AgentSocketConnect = (
  path: string,
  signal: AbortSignal,
) => Promise<{ close(): void }>;

/** A socket inode can outlive its listener. Probe without sending agent data. */
export async function checkSshAgent(
  value: string | undefined,
  connect: AgentSocketConnect | undefined,
): Promise<SshAgentChoice> {
  if (value === undefined || value === "") return {};
  const unavailable = { configured: value };
  try {
    if (!statSync(value).isSocket() || !connect) return unavailable;
    const connection = await connect(value, AbortSignal.timeout(500));
    connection.close();
    return { configured: value, socket: value };
  } catch {
    return unavailable;
  }
}

/** Name the setting without echoing the configured path. */
export function configuredAgentRefusal(
  agent: SshAgentChoice,
): string | undefined {
  if (agent.configured === undefined || agent.socket !== undefined) {
    return undefined;
  }
  return "remote_git is configured with an SSH agent socket " +
    "([remote_git] ssh_auth_sock / DYFJ_REMOTE_GIT_SSH_AUTH_SOCK) that is not " +
    "a live Unix socket right now; start the agent or point the setting at a " +
    "live socket, then retry. No ambient SSH_AUTH_SOCK is used instead";
}

/** What an ssh agent socket for a child is resolved through. */
export type SshAuthSockResolver = (env: Env) => SshAgentChoice | undefined;

/**
 * The whole environment a remote-git child runs with: the shared git child
 * base (no runtime credentials), the pinned config block, the ssh-only
 * transport lock, and the validated SSH agent socket when there is one.
 */
export function remoteGitChildEnv(
  source: Env | undefined,
  agent: SshAgentChoice,
): Record<string, string> {
  const env: Record<string, string> = {
    ...gitChildEnvBase(source),
    ...remoteGitConfigEnv(),
    // A second, independent lock on the transport: only ssh may be used.
    GIT_ALLOW_PROTOCOL: "ssh",
  };
  if (agent.socket !== undefined) env.SSH_AUTH_SOCK = agent.socket;
  return env;
}

/** The ssh failure shapes that a credential diagnostic explains. */
const SSH_AUTH_FAILURE = /Permission denied \(publickey/u;

export function sshFailureNote(
  stderr: string,
  agent: SshAgentChoice,
): string | undefined {
  if (!SSH_AUTH_FAILURE.test(stderr)) return undefined;
  if (agent.socket !== undefined) {
    return "the host Git child received the configured SSH agent socket; " +
      "check that the forwarded socket still has a listening agent, the " +
      "agent holds a key the remote accepts, and the SSH host key is known";
  }
  if (agent.configured !== undefined) {
    return "no SSH agent socket was forwarded: the configured remote_git " +
      "socket ([remote_git] ssh_auth_sock / DYFJ_REMOTE_GIT_SSH_AUTH_SOCK) is " +
      "not a live Unix socket (it may be stale or point at a file or " +
      "directory)";
  }
  return "no SSH agent socket was forwarded to this git child " +
    "(DYFJ_REMOTE_GIT_SSH_AUTH_SOCK is unset and no ambient SSH_AUTH_SOCK is " +
    "read). The host-side git process uses the non-agent authentication allowed by " +
    "the host ssh configuration";
}

/** The runner remote-git children use; injectable so unit tests spawn nothing. */
export type RemoteGitRunner = (
  args: readonly string[],
  cwd: string,
  timeoutMs: number,
) => Promise<BoundedResult>;

/** What the tool and its executor need, resolved once per turn. */
export interface RemoteGitDeps {
  /** The turn's resolved workspace root, verified against the anchors. */
  workspaceRoot: string;
  rootAnchors: RootAnchors;
  env?: Env;
  /** The runner every git call uses; injectable so tests need no git. */
  run?: RemoteGitRunner;
  /** The trusted-layout reader; injectable so tests need no checkout. */
  readLayout?: (root: string) => Promise<GitLayout>;
  /**
   * The operator's configured socket, resolved from config:
   * `[remote_git] ssh_auth_sock` or `DYFJ_REMOTE_GIT_SSH_AUTH_SOCK`. The
   * turn boundary supplies it only for loopback calls.
   */
  sshAuthSock?: string;
  connectSshAgent?: AgentSocketConnect;
  /** Injectable socket resolver for controlled tests. */
  resolveSshAuthSock?: SshAuthSockResolver;
}

/** A resolved target: the anchored root, a layout-pinned runner and the endpoint. */
interface ResolvedTarget {
  root: string;
  run: RemoteGitRunner;
  url: string;
  layout: GitLayout;
}

/** The real runner: host `git` under the pinned config and child env. */
function realRunner(
  env: Record<string, string>,
  extra: Record<string, string> = {},
): RemoteGitRunner {
  return (argv, cwd, timeoutMs) =>
    runBounded({
      command: "git",
      args: [...remoteGitConfigArgs(), "-C", cwd, ...argv],
      cwd,
      env: { ...env, ...extra },
      timeoutMs,
    });
}

async function readOutput(
  run: RemoteGitRunner,
  root: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<BoundedResult | { refusal: string }> {
  try {
    const result = await run(args, root, Math.min(10_000, timeoutMs));
    const step = args[0] === "config" ? "reading remote config" : "resolving the remote URL";
    if (result.timedOut || result.code === null) {
      return { refusal: `${step} timed out` };
    }
    if (result.code !== 0 && !(args[0] === "config" && result.code === 1)) {
      return { refusal: `${step} failed (git exit ${result.code})` };
    }
    return result;
  } catch (error) {
    return { refusal: `cannot run git: ${pathFreeReason(error)}` };
  }
}

/**
 * Resolve what one call will act on, or say why it cannot. Shared by the
 * precheck (before the approval prompt) and the executor (again, after it):
 * the layout, the remote's URL and the effective endpoint can all change while
 * a prompt is open.
 */
async function resolveRemoteTarget(
  deps: RemoteGitDeps,
  request: RemoteGitRequest,
  agent: SshAgentChoice,
  timeoutMs = REMOTE_GIT_TIMEOUT_MS,
): Promise<ResolvedTarget | { refusal: string }> {
  let root: string;
  try {
    root = await deps.rootAnchors.verify(deps.workspaceRoot);
  } catch (error) {
    return {
      refusal: `the session workspace root could not be verified: ${
        pathFreeReason(error)
      }`,
    };
  }
  const childEnv = remoteGitChildEnv(deps.env, agent);
  const layoutRun = deps.run ?? realRunner(childEnv);
  const readLayout = deps.readLayout ??
    ((at: string) => readPublishGitLayout(at, { run: layoutRun }));
  let layout: GitLayout;
  try {
    layout = await readLayout(root);
  } catch (error) {
    return {
      refusal: "the session workspace cannot be resolved as a trusted git " +
        `checkout: ${pathFreeReason(error)}`,
    };
  }
  const run = deps.run ?? realRunner(childEnv, {
    GIT_DIR: layout.gitDir,
    GIT_WORK_TREE: layout.topLevel,
    GIT_CEILING_DIRECTORIES: dirname(layout.topLevel),
    ...(request.operation === "push" ? { GIT_NO_REPLACE_OBJECTS: "1" } : {}),
  });
  // The remote's URL is read from the shared config FILE only: an include is
  // refused by the layout check above, and no global or system config names
  // this repository's remote.
  const listed = await readOutput(run, root, [
    "config",
    "--file",
    join(layout.commonDir, "config"),
    "--get-all",
    `remote.${request.remote}.url`,
  ], timeoutMs);
  if ("refusal" in listed) return listed;
  const urls = listed.code === 0
    ? listed.stdout.split("\n").map((line) => line.trim()).filter((line) =>
      line !== ""
    )
    : [];
  if (urls.length === 0) {
    return {
      refusal: `this repository's config names no url for remote "${request.remote}"`,
    };
  }
  if (urls.length > 1) {
    return {
      refusal: `remote "${request.remote}" names more than one url; this tool ` +
        "acts on exactly one endpoint and will not choose between them",
    };
  }
  const url = urls[0]!;
  if (!isSshRemoteUrl(url)) {
    return {
      refusal: `remote "${request.remote}" is not an ssh endpoint; this tool ` +
        "reaches only ssh remotes",
    };
  }
  // The trusted layout protects shared config from sandbox writes. Check
  // the effective URL at resolution time, including host-configured rewrites.
  const effective = await readOutput(run, root, [
    "ls-remote",
    "--get-url",
    "--",
    url,
  ], timeoutMs);
  if ("refusal" in effective) return effective;
  if (effective.stdout.trim() !== url) {
    return {
      refusal: `remote "${request.remote}"'s url is rewritten by git ` +
        "configuration (url.*.insteadOf), so the endpoint git would contact is " +
        "not the one the repository names; refusing to use a rewritten endpoint",
    };
  }
  if (request.operation === "push") {
    if (layout.branchRef !== "refs/heads/" + request.branch || layout.head !== request.head) {
      return { refusal: "the checked-out branch or HEAD differs from the push arguments" };
    }
    if (url !== request.endpoint) {
      return { refusal: "the configured SSH endpoint differs from the push arguments" };
    }
    // A literal URL bypasses the named remote's mirror, fetch and push
    // mappings. Git can still treat that literal as a remote name or apply
    // a push-only rewrite. Inspect all active config scopes, including global.
    const config = await readOutput(run, root, [
      "config", "--null", "--get-regexp", "^(url\\..*\\.pushinsteadof|remote\\..*)$",
    ], timeoutMs);
    if ("refusal" in config) return config;
    for (const entry of config.stdout.split("\0")) {
      if (!entry) continue;
      const newline = entry.indexOf("\n");
      const key = newline < 0 ? entry : entry.slice(0, newline);
      const value = newline < 0 ? "" : entry.slice(newline + 1);
      if (key.startsWith("remote." + url + ".") ||
          key === `remote.${request.remote}.pushurl` ||
          (key.startsWith("url.") && url.startsWith(value))) {
        return { refusal: "push refuses pushurl, pushInsteadOf and URL-named remotes" };
      }
    }
  }
  return { root, run, url, layout };
}

interface PushPin {
  request: PushRequest;
  layout: GitLayout;
}

// This lookup needs SSH, so it belongs after approval. Local tracking HEAD
// may be absent or stale. Require one unambiguous live symbolic HEAD and oid.
async function checkRemoteHead(
  target: ResolvedTarget,
  branch: string,
  timeoutMs: number,
  agent: SshAgentChoice,
): Promise<string | undefined> {
  const result = await target.run([
    "ls-remote", "--symref", "--upload-pack=git-upload-pack", "--", target.url, "HEAD",
  ], target.root, timeoutMs);
  // Git matches HEAD at any path boundary. Ignore only other refs ending in /HEAD.
  const liveHead = result.stdout.split("\n")
    .filter(line => !/^(?:[a-f0-9]{40}|ref: refs\/\S+)\trefs\/\S+\/HEAD$/u.test(line))
    .join("\n");
  const match = /^ref: refs\/heads\/([^\s]+)\tHEAD\n([a-f0-9]{40})\tHEAD\n?$/u.exec(liveHead);
  if (result.code !== 0 || result.timedOut || !match ||
      !BRANCH.test(match[1]!) || !HEAD.test(match[2]!)) {
    const note = sshFailureNote(result.stderr, agent);
    return "cannot verify the remote default branch from live HEAD" +
      (note === undefined ? "" : "\n" + note);
  }
  if (match[1]!.toLowerCase() === branch.toLowerCase()) {
    return "push to the remote default branch is refused";
  }
  return undefined;
}

/** Resolve the agent choice once per call from the injected seam. */
async function resolveAgent(
  deps: RemoteGitDeps,
): Promise<SshAgentChoice> {
  if (deps.resolveSshAuthSock !== undefined) {
    return deps.resolveSshAuthSock(deps.env ?? { get: () => undefined }) ?? {};
  }
  if (deps.sshAuthSock !== undefined) {
    return checkSshAgent(deps.sshAuthSock, deps.connectSshAgent);
  }
  return {};
}

/**
 * Run one typed remote git operation host-side and return a single string
 * carrying the exit status and combined stdout/stderr. Never throws on git
 * failure: a non-zero exit, an unreachable host or a refusal is a normal tool
 * result the model reads and recovers from.
 */
export async function executeRemoteGit(
  args: Record<string, unknown>,
  deps: RemoteGitDeps,
  options: { maxBytes?: number; timeoutMs?: number; pushPin?: PushPin } = {},
): Promise<string> {
  const planned = parseRemoteGitArguments(args);
  if (planned.error !== undefined) return planned.error;
  const request = planned.request;

  const agent = await resolveAgent(deps);
  const refusal = configuredAgentRefusal(agent);
  if (refusal !== undefined) return `error: ${refusal}`;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? REMOTE_GIT_TIMEOUT_MS;

  let target = await resolveRemoteTarget(deps, request, agent, timeoutMs);
  if ("refusal" in target) return `error: ${target.refusal}`;

  let res: BoundedResult;
  try {
    if (request.operation === "push") {
      const pin = options.pushPin;
      if (!pin || pin.request.remote !== request.remote || pin.request.endpoint !== request.endpoint ||
          pin.layout.topLevel !== target.layout.topLevel || !layoutsMatch(pin.layout, target.layout)) {
        return "error: missing or changed push approval pins";
      }
      const refused = await checkRemoteHead(target, request.branch, timeoutMs, agent);
      if (refused) return `error: ${refused}`;

      // The SSH lookup can outlast a local checkout or remote configuration change.
      target = await resolveRemoteTarget(deps, request, agent, timeoutMs);
      if ("refusal" in target) return `error: ${target.refusal}`;
      if (pin.layout.topLevel !== target.layout.topLevel || !layoutsMatch(pin.layout, target.layout)) {
        return "error: checkout changed during remote HEAD lookup";
      }
    }
    res = await target.run(buildRemoteGitArgv(request, target.url), target.root, timeoutMs);
  } catch (error) {
    return `error: cannot run git: ${pathFreeReason(error)}`;
  }
  const text = formatBoundedResult(res, maxBytes, timeoutMs);
  const note = sshFailureNote(res.stderr, agent);
  return note === undefined ? text : `${text}\nnote: ${note}`;
}

/** The approval prompt's title for one validated call. */
export function remoteGitApprovalTitle(request: RemoteGitRequest): string {
  if (request.operation === "push") {
    return `Remote git push ${request.head} to ${request.remote}/${request.branch} ` +
      `(${request.endpoint}, host-side SSH, includes a live HEAD check)`;
  }
  const prune = request.prune ? " --prune" : "";
  return `Remote git ${request.operation} ${request.remote}${prune} ` +
    "(runs host-side git and reaches the network over ssh)";
}

const DESCRIPTION =
  "Host Git over SSH with operator credentials and per-call approval. " +
  "ls-remote lists refs. fetch syncs only remote-tracking refs. " +
  "push requires remote, endpoint, branch and head for a same-name push. " +
  "No force, main, master or remote default branch.";

/** The `remote_git` tool, bound to one turn's workspace and anchors. */
export function defineRemoteGit(
  root: string,
  opts: {
    rootAnchors: RootAnchors;
    env?: Env;
    run?: RemoteGitRunner;
    readLayout?: (root: string) => Promise<GitLayout>;
    sshAuthSock?: string;
    connectSshAgent?: AgentSocketConnect;
    resolveSshAuthSock?: SshAuthSockResolver;
  },
): CommandDefinition<string> {
  const deps: RemoteGitDeps = {
    workspaceRoot: root,
    rootAnchors: opts.rootAnchors,
    ...(opts.env === undefined ? {} : { env: opts.env }),
    ...(opts.run === undefined ? {} : { run: opts.run }),
    ...(opts.readLayout === undefined ? {} : { readLayout: opts.readLayout }),
    connectSshAgent: opts.connectSshAgent,
    ...(opts.sshAuthSock === undefined ? {} : { sshAuthSock: opts.sshAuthSock }),
    ...(opts.resolveSshAuthSock === undefined
      ? {}
      : { resolveSshAuthSock: opts.resolveSshAuthSock }),
  };
  // Bind the verified layout to this invocation, including concurrent calls
  // with identical arguments. Denied calls need no retained session state.
  const pins = new WeakMap<CommandCall, PushPin>();
  return {
    id: "remote_git",
    title: "Run Remote Git Operation (host-side, over ssh)",
    description: DESCRIPTION,
    inputSchema: {
      type: "object",
      required: ["operation"],
      properties: {
        operation: {
          type: "string",
          enum: [...REMOTE_GIT_OPERATIONS],
        },
        remote: {
          type: "string",
          pattern: REMOTE_NAME.source,
          description: "Configured name. Defaults to origin except for push.",
        },
        endpoint: {
          type: "string", redact: true,
          description: "Push only. Exact configured SSH URL.",
        },
        branch: {
          type: "string", pattern: BRANCH.source,
          description: "Push only. Current short branch name (max 256).",
        },
        head: {
          type: "string", pattern: HEAD.source,
          description: "Push only. Full HEAD commit SHA.",
        },
        patterns: {
          type: "array",
          items: { type: "string", pattern: REF_PATTERN.source },
          maxItems: MAX_PATTERNS,
          description: "ls-remote only. Ref patterns such as HEAD or refs/heads/*.",
        },
        prune: {
          type: "boolean",
          description: "fetch only. Prune stale tracking refs (default false).",
        },
      },
      additionalProperties: false,
    },
    permission: {
      // run.process is exec-class, so no posture auto-approves a call to this
      // tool; network is "external" because the child reaches the remote over
      // ssh. No containment: this is host git, outside the sandbox, like the
      // publish tools.
      effects: [
        "run.process",
        "read.filesystem",
        "write.filesystem",
        "emit.event",
      ],
      defaultDecision: "ask",
      resources: ["process:run", "git:remote"],
      network: "external",
      filesystem: "write",
      cost: "none",
    },
    // The result is not only git's own output: ssh and the operator's config
    // run inside this process tree and can print anything they can read, so
    // the raw result stays out of the durable event log.
    redactResult: true,
    approvalTitle: (call: CommandCall) => {
      const planned = parseRemoteGitArguments(call.arguments);
      return planned.request === undefined
        ? "Run Remote Git Operation (host-side, over ssh)"
        : remoteGitApprovalTitle(planned.request);
    },
    executor: (call, context) => {
      const pushPin = pins.get(call);
      pins.delete(call);
      if (call.arguments["operation"] === "push" &&
          (!pushPin || context.authzBasis !== "policy:allow:operator-approved")) {
        return Promise.resolve("error: push requires explicit per-call approval");
      }
      return executeRemoteGit(call.arguments, deps, { pushPin });
    },
    // Refuse before the approval prompt when the call cannot run: the same
    // resolution the executor does, so an unknown remote, a non-ssh URL, a
    // rewritten endpoint or an untrusted layout raises no prompt.
    precheck: async (call) => {
      const planned = parseRemoteGitArguments(call.arguments);
      if (planned.error !== undefined) return planned.error;
      const agent = await resolveAgent(deps);
      const refusal = configuredAgentRefusal(agent);
      if (refusal !== undefined) return `this remote git call cannot run: ${refusal}`;
      const target = await resolveRemoteTarget(deps, planned.request, agent);
      if ("refusal" in target) return `this remote git call cannot run: ${target.refusal}`;
      if (planned.request.operation === "push") {
        pins.set(call, { request: planned.request, layout: { ...target.layout } });
      }
      return null;
    },
  };
}
