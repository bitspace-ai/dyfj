// Host-side bounded remote git over SSH.
//
// Two tiers. The argv, argument, environment and resolution cases run against
// a stub runner, so no git starts. The fixture cases start real git against a
// throwaway repository over a fake `ssh` script on PATH: no network, no real
// remote, and the child environment is the module's own allowlist.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync } from "node:fs";
import { mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { createServer } from "node:net";
import { describe, it } from "node:test";
import { unixSocketBindSkip } from "../../../testing/unix-socket-bind.ts";
import { nodeSocketHost } from "../../transport/mod.ts";
import { MapEnv } from "../../../testing/fakes/map-env.ts";
import type { BoundedResult } from "./bounded-process.ts";
import { buildSafeBashEnv } from "./exec.ts";
import { PUBLISH_GIT_CONFIG, type GitLayout } from "./publish-git.ts";
import { RootAnchors } from "./root-anchors.ts";
import { evaluateCommandPolicy } from "../policy.ts";
import { invokeCommand, invokeCommandWithEvent } from "../invoke.ts";
import { createCommandRegistry } from "../registry.ts";
import {
  buildRemoteGitArgv,
  checkSshAgent,
  configuredAgentRefusal,
  defineRemoteGit,
  executeRemoteGit,
  isSshRemoteUrl,
  parseRemoteGitArguments,
  REMOTE_GIT_CONFIG,
  remoteGitChildEnv,
  remoteGitConfigArgs,
  remoteGitConfigEnv,
  SSH_COMMAND,
  sshFailureNote,
} from "./remote-git.ts";

const posix = process.platform !== "win32";
const socketSkip = await unixSocketBindSkip();

/** Git against a fixture with a fixed identity and no operator config. */
function git(args: readonly string[], cwd?: string): string {
  return execFileSync("git", [...args], {
    ...(cwd === undefined ? {} : { cwd }),
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function result(stdout: string, code = 0, stderr = ""): BoundedResult {
  return { code, signal: null, stdout, stderr, timedOut: false };
}

/** A remote whose `origin` URL points at a fake host, and a local clone. */
async function fixture(): Promise<{
  dir: string;
  remote: string;
  local: string;
  bin: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), "dyfj-remote-git-"));
  const src = join(dir, "src");
  const remote = join(dir, "remote.git");
  const local = join(dir, "local");
  const bin = join(dir, "bin");
  mkdirSync(src, { recursive: true });
  mkdirSync(bin, { recursive: true });
  git(["init", "-q", "-b", "main", src]);
  git(["-C", src, "commit", "-q", "--allow-empty", "-m", "c1"]);
  git(["-C", src, "branch", "feature/x"]);
  git(["-C", src, "tag", "v1"]);
  git(["clone", "-q", "--bare", src, remote]);
  git(["init", "-q", "-b", "main", local]);
  git(["-C", local, "commit", "-q", "--allow-empty", "-m", "l1"]);
  git(["-C", local, "remote", "add", "origin", "ssh://fixturehost/remote.git"]);
  // The fake ssh bridge: the only thing that would reach a network is the
  // real `ssh`, and this directory is first on the child's PATH.
  const shim = join(bin, "ssh");
  await writeFile(
    shim,
    `#!/bin/sh
if [ "\${SSH_AUTH_SOCK+x}" ] || [ "\${DYFJ_REMOTE_GIT_SSH_AUTH_SOCK+x}" ]; then exit 91; fi
unset GIT_DIR GIT_WORK_TREE GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS
export GIT_CONFIG_GLOBAL=/dev/null
case "$*" in
  *git-receive-pack*) exec git-receive-pack '${remote}' ;;
  *) exec git-upload-pack '${remote}' ;;
esac\n`,
  );
  chmodSync(shim, 0o755);
  return {
    dir,
    remote,
    local,
    bin,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

/**
 * The child PATH for a fixture: the fake `ssh` first, then the real git
 * exec-path (so the shim's `git-upload-pack` resolves) and the host PATH.
 */
function childPath(bin: string): string {
  const execPath = execFileSync("git", ["--exec-path"], { encoding: "utf8" })
    .trim();
  return [bin, execPath, process.env.PATH ?? ""].join(":");
}

function fixtureEnv(bin: string, extra: Record<string, string> = {}): MapEnv {
  return new MapEnv({
    ...extra,
    PATH: childPath(bin),
    HOME: dirname(bin),
    USER: process.env.USER ?? "fixture",
  });
}

describe("remote git: request parsing and argv", () => {
  it("defaults the remote to origin and takes no patterns", () => {
    const parsed = parseRemoteGitArguments({ operation: "ls-remote" });
    assert.ok(!("error" in parsed));
    assert.deepStrictEqual(parsed.request, {
      operation: "ls-remote",
      remote: "origin",
      patterns: [],
      prune: false,
    });
  });

  it("builds an ls-remote argv with the separator before the url and patterns after it", () => {
    const argv = buildRemoteGitArgv({
      operation: "ls-remote",
      remote: "origin",
      patterns: ["refs/heads/*", "HEAD"],
      prune: false,
    }, "ssh://host/repo.git");
    assert.deepStrictEqual(argv, [
      "ls-remote",
      "--upload-pack=git-upload-pack",
      "--",
      "ssh://host/repo.git",
      "refs/heads/*",
      "HEAD",
    ]);
  });

  it("builds a fetch argv that pins the remote-tracking namespace and fetches nothing else", () => {
    const argv = buildRemoteGitArgv({
      operation: "fetch",
      remote: "origin",
      patterns: [],
      prune: false,
    }, "ssh://host/repo.git");
    assert.deepStrictEqual(argv, [
      "fetch",
      "--refmap=",
      "--no-tags",
      "--no-prune-tags",
      "--no-recurse-submodules",
      "--no-prune",
      "--no-write-fetch-head",
      "--no-auto-maintenance",
      "--no-auto-gc",
      "--upload-pack=git-upload-pack",
      "--",
      "ssh://host/repo.git",
      "+refs/heads/*:refs/remotes/origin/*",
    ]);
  });

  it("asks for prune, and prunes only the selected remote-tracking namespace", () => {
    const argv = buildRemoteGitArgv({
      operation: "fetch",
      remote: "upstream",
      patterns: [],
      prune: true,
    }, "ssh://host/repo.git");
    assert.ok(argv.includes("--prune"));
    assert.ok(!argv.includes("--no-prune"));
    assert.strictEqual(argv[argv.length - 1], "+refs/heads/*:refs/remotes/upstream/*");
  });

  function parseError(args: Record<string, unknown>): string {
    const parsed = parseRemoteGitArguments(args);
    if (parsed.error === undefined) {
      assert.fail(`expected a refusal for ${JSON.stringify(args)}`);
    }
    return parsed.error;
  }

  it("refuses unsupported operations by name", () => {
    for (const operation of ["pull", "clone", "remote"]) {
      assert.match(parseError({ operation }), /^error: unsupported remote git operation\./u);
    }
  });

  it("refuses an unknown operation", () => {
    assert.match(parseError({ operation: "status" }), /unsupported/u);
  });

  it("refuses a remote name that could steer git or the refspec", () => {
    for (
      const remote of [
        "-x",
        "origin/../evil",
        "a b",
        "a..b",
        "a:b",
        "",
        "r".repeat(65),
        "origin\n",
      ]
    ) {
      const parsed = parseRemoteGitArguments({
        operation: "fetch",
        remote,
      });
      assert.ok("error" in parsed, JSON.stringify(remote));
    }
  });

  it("refuses ls-remote patterns that are options, empty, or oversized, and caps the count", () => {
    for (
      const patterns of [
        ["-x"],
        ["--all"],
        [""],
        ["a b"],
        ["r".repeat(257)],
        ["refs/heads/*", "/abs"],
        Array.from({ length: 21 }, () => "refs/heads/*"),
      ]
    ) {
      const parsed = parseRemoteGitArguments({
        operation: "ls-remote",
        patterns,
      });
      assert.ok("error" in parsed, JSON.stringify(patterns));
    }
  });

  it("refuses patterns on fetch and prune on ls-remote", () => {
    const withPatterns = parseRemoteGitArguments({
      operation: "fetch",
      patterns: ["refs/heads/*"],
    });
    assert.ok("error" in withPatterns);
    const withPrune = parseRemoteGitArguments({
      operation: "ls-remote",
      prune: true,
    });
    assert.ok("error" in withPrune);
  });
});

describe("remote git: ssh url validation", () => {
  it("accepts ssh:// and scp-like forms", () => {
    for (
      const url of [
        "ssh://host/repo.git",
        "ssh://git@example.com/owner/repo.git",
        "ssh://git@host:2222/owner/repo.git",
        "git@example.com:owner/repo.git",
        "host:repo.git",
      ]
    ) {
      assert.strictEqual(isSshRemoteUrl(url), true, url);
    }
  });

  it("refuses every other transport and malformed form", () => {
    for (
      const url of [
        "https://host/repo.git",
        "http://host/repo.git",
        "git://host/repo.git",
        "file:///repo.git",
        "/abs/repo.git",
        "ext::sh -c evil",
        "ext::foo",
        "fd::3",
        "-oProxyCommand=x:repo",
        "git@-host:repo",
        "ssh://-oProxyCommand=x/repo.git",
        "ssh://user@-host/repo.git",
        "ssh://host:22:22/repo.git",
        "ssh://host",
        "ssh:///repo.git",
        "ssh://host:99999/repo.git",
        "ssh://host/re po.git",
        "host:",
        "",
        "ssh://host/repo.git\n",
      ]
    ) {
      assert.strictEqual(isSshRemoteUrl(url), false, JSON.stringify(url));
    }
  });
});

describe("remote git: child environment", () => {
  const source = new MapEnv({
    PATH: "/usr/bin:/bin",
    HOME: "/fixture-home",
    ANTHROPIC_API_KEY: "sk-ant-secret",
    OPENAI_API_KEY: "sk-openai-secret",
    DOLT_PASSWORD: "dolt-secret",
    DYFJ_MEMORY_MCP_TOKEN: "mcp-secret",
    DYFJ_EXECUTOR_SOCKET: "/run/executor.sock",
    SSH_AUTH_SOCK: "/tmp/agent.sock",
  });

  it("forwards the operator's configured ssh agent socket when it is a live socket", () => {
    const env = remoteGitChildEnv(source, { socket: "/tmp/agent.sock", configured: "/tmp/agent.sock" });
    assert.strictEqual(env["SSH_AUTH_SOCK"], "/tmp/agent.sock");
  });

  it("omits the socket when none is configured, and never reads ambient SSH_AUTH_SOCK", () => {
    const env = remoteGitChildEnv(source, {});
    assert.ok(!("SSH_AUTH_SOCK" in env));
  });

  it("refuses an unset, missing or file-valued agent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dyfj-remote-git-agent-"));
    try {
      const stale = join(dir, "stale.sock");
      assert.deepStrictEqual(await checkSshAgent(undefined, nodeSocketHost.connect), {});
      assert.deepStrictEqual(await checkSshAgent("", nodeSocketHost.connect), {});
      assert.deepStrictEqual(await checkSshAgent(stale, nodeSocketHost.connect), { configured: stale });
      await writeFile(stale, "");
      assert.deepStrictEqual(await checkSshAgent(stale, nodeSocketHost.connect), { configured: stale });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses a configured agent that is not a live socket, naming the setting and not the path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dyfj-remote-git-bad-agent-"));
    try {
      const stale = join(dir, "stale.sock");
      const plain = join(dir, "not-a-socket");
      await writeFile(plain, "");
      for (const path of [stale, plain, dir]) {
        const env = remoteGitChildEnv(source, await checkSshAgent(path, nodeSocketHost.connect));
        assert.ok(!("SSH_AUTH_SOCK" in env), "no socket is forwarded");
        const refusal = configuredAgentRefusal({
          configured: path,
        });
        assert.ok(refusal !== undefined);
        assert.match(refusal, /DYFJ_REMOTE_GIT_SSH_AUTH_SOCK/u);
        assert.match(refusal, /remote_git/u);
        assert.ok(!refusal.includes(path), "the path is not echoed");
        assert.ok(!refusal.includes(dir), "the directory is not echoed");
      }
      assert.strictEqual(
        configuredAgentRefusal({ socket: plain, configured: plain }),
        undefined,
      );
      assert.strictEqual(configuredAgentRefusal({}), undefined);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("forwards a listening socket and refuses its stale inode after close", {
    skip: socketSkip,
  }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "dyfj-remote-git-agent-"));
    try {
      const live = join(dir, "live.sock");
      const stale = join(dir, "stale.sock");
      const server = createServer();
      await new Promise<void>((resolve) => server.listen(live, resolve));
      try {
        assert.deepStrictEqual(await checkSshAgent(live, nodeSocketHost.connect), { socket: live, configured: live });
        // Node unlinks the original name on close. Keep the inode under another name.
        await rename(live, stale);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      assert.ok((await stat(stale)).isSocket());
      const choice = await checkSshAgent(stale, nodeSocketHost.connect);
      assert.deepEqual(choice, { configured: stale });
      assert.match(configuredAgentRefusal(choice) ?? "", /DYFJ_REMOTE_GIT_SSH_AUTH_SOCK/u);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps both socket settings out of bash and forwards only the chosen socket to remote git", () => {
    // A runtime that holds the explicit setting and an ambient pane socket:
    // bash children get neither, and the remote-git child gets the socket
    // only through SSH_AUTH_SOCK, never the DYFJ_* setting.
    const runtime = new MapEnv({
      PATH: "/usr/bin:/bin",
      HOME: "/fixture-home",
      DYFJ_REMOTE_GIT_SSH_AUTH_SOCK: "/run/stable.sock",
      SSH_AUTH_SOCK: "/tmp/ambient-pane.sock",
    });
    const remoteGit = remoteGitChildEnv(runtime, {
      socket: "/run/stable.sock",
      configured: "/run/stable.sock",
    });
    assert.strictEqual(remoteGit["SSH_AUTH_SOCK"], "/run/stable.sock");
    assert.ok(!("DYFJ_REMOTE_GIT_SSH_AUTH_SOCK" in remoteGit));
    const bash = buildSafeBashEnv(runtime);
    assert.ok(!("SSH_AUTH_SOCK" in bash));
    assert.ok(!("DYFJ_REMOTE_GIT_SSH_AUTH_SOCK" in bash));
    const plainGit = remoteGitChildEnv(runtime, {});
    assert.ok(!("SSH_AUTH_SOCK" in plainGit));
    assert.ok(!("DYFJ_REMOTE_GIT_SSH_AUTH_SOCK" in plainGit));
  });

  it("excludes every runtime credential from the child", () => {
    const env = remoteGitChildEnv(source, { socket: "/tmp/agent.sock" });
    for (
      const name of [
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "DOLT_PASSWORD",
        "DYFJ_MEMORY_MCP_TOKEN",
        "DYFJ_EXECUTOR_SOCKET",
      ]
    ) {
      assert.ok(!(name in env), `${name} must not travel`);
    }
    assert.strictEqual(env["HOME"], "/fixture-home");
    assert.strictEqual(env["PATH"], "/usr/bin:/bin");
  });

  it("pins core.sshCommand to a non-interactive ssh, not to /bin/false", () => {
    const env = remoteGitChildEnv(source, {});
    const keys = REMOTE_GIT_CONFIG.map(([key]) => key);
    const sshIndex = keys.indexOf("core.sshCommand");
    assert.ok(sshIndex >= 0);
    assert.strictEqual(REMOTE_GIT_CONFIG[sshIndex]?.[1], SSH_COMMAND);
    assert.strictEqual(env[`GIT_CONFIG_VALUE_${sshIndex}`], SSH_COMMAND);
    assert.match(SSH_COMMAND, /^ssh -o BatchMode=yes /u);
    assert.match(SSH_COMMAND, / -o IdentityAgent=SSH_AUTH_SOCK(?: |$)/u);
    assert.match(SSH_COMMAND, / -o ForwardAgent=no(?: |$)/u);
    assert.match(SSH_COMMAND, / -o ControlPath=none(?: |$)/u);
    assert.ok(
      !PUBLISH_GIT_CONFIG.some(([key, value]) =>
        key === "core.sshCommand" && value === SSH_COMMAND
      ),
      "the publish block keeps its own /bin/false pin",
    );
  });

  it("pins the ssh transport and disables tag, submodule and prune follow-ons", () => {
    const keys = REMOTE_GIT_CONFIG.map(([key]) => key);
    for (
      const required of [
        "protocol.allow",
        "protocol.ssh.allow",
        "protocol.ext.allow",
        "fetch.followTags",
        "fetch.pruneTags",
        "fetch.prune",
        "submodule.recurse",
        "core.hooksPath",
        "core.fsmonitor",
        "core.pager",
        "core.editor",
        "core.attributesFile",
        "safe.bareRepository",
        "credential.helper",
      ]
    ) {
      assert.ok(keys.includes(required), `missing ${required}`);
    }
    const value = (key: string): string | undefined =>
      REMOTE_GIT_CONFIG.find(([name]) => name === key)?.[1];
    assert.strictEqual(value("protocol.allow"), "never");
    assert.strictEqual(value("protocol.ssh.allow"), "always");
    assert.strictEqual(value("protocol.ext.allow"), "never");
    assert.strictEqual(value("fetch.followTags"), "false");
    assert.strictEqual(value("fetch.pruneTags"), "false");
    assert.strictEqual(value("submodule.recurse"), "false");
    assert.strictEqual(remoteGitChildEnv(source, {})["GIT_ALLOW_PROTOCOL"], "ssh");
  });

  it("keeps the config count and pairs consistent in both forms", () => {
    for (
      const [args, env] of [
        [remoteGitConfigArgs(), remoteGitConfigEnv()],
      ] as const
    ) {
      assert.strictEqual(args.length, REMOTE_GIT_CONFIG.length * 2);
      const count = Number(env["GIT_CONFIG_COUNT"]);
      assert.strictEqual(count, REMOTE_GIT_CONFIG.length);
      for (let index = 0; index < count; index++) {
        assert.strictEqual(
          env[`GIT_CONFIG_KEY_${index}`],
          REMOTE_GIT_CONFIG[index]?.[0],
        );
        assert.strictEqual(
          env[`GIT_CONFIG_VALUE_${index}`],
          REMOTE_GIT_CONFIG[index]?.[1],
        );
      }
      assert.ok(!(`GIT_CONFIG_KEY_${count}` in env));
    }
    for (const [, , why] of REMOTE_GIT_CONFIG) {
      assert.ok(why.length > 20, "every key states why it is pinned");
    }
  });

  it("does not diagnose repository or connection errors as authentication failures", () => {
    for (const reason of ["ERROR: Repository not found", "Connection refused", "Could not resolve hostname"]) {
      assert.equal(sshFailureNote(reason + "\nfatal: Could not read from remote repository.", {}), undefined);
    }
  });

  it("explains an ssh authentication failure in terms of the credential source", () => {
    const failed = "Permission denied (publickey).\nfatal: Could not read from remote repository.\n";
    const withoutAgent = sshFailureNote(failed, {});
    assert.match(withoutAgent ?? "", /DYFJ_REMOTE_GIT_SSH_AUTH_SOCK/u);
    assert.match(withoutAgent ?? "", /host-side git/u);
    const stale = sshFailureNote(failed, { configured: "/nonexistent/agent.sock" });
    assert.match(stale ?? "", /not a Unix socket|stale/u);
    const forwarded = sshFailureNote(failed, { socket: "/live.sock" });
    assert.match(forwarded ?? "", /forwarded/u);
    assert.strictEqual(sshFailureNote("fatal: something else", {}), undefined);
  });
});

describe("remote git: target resolution and executor (stub runner)", () => {
  const LAYOUT: GitLayout = {
    gitDir: "/repo/.git",
    commonDir: "/repo/.git",
    topLevel: "/repo",
    branchRef: "refs/heads/main",
    head: "0123456789abcdef0123456789abcdef01234567",
  };

  for (const step of ["config", "ls-remote"]) {
    it(`reports ${step} failures and bounds local resolution in both call paths`, async () => {
      const dir = await mkdtemp(join(tmpdir(), "remote-resolution-"));
      try {
        const call = {
          commandId: "remote_git",
          callId: "c1",
          caller: { principalId: "model", principalType: "agent" as const },
          arguments: { operation: "fetch" },
        };
        const cases = [
          [result("", 3), /failed/u],
          [result("", 128), /failed/u],
          [{ ...result(""), code: null, timedOut: true }, /timed out/u],
          [new Error("spawn failed"), /cannot run git/u],
        ] as const;
        for (const [failure, expected] of cases) {
          const limits: number[] = [];
          const deps = {
            workspaceRoot: dir,
            rootAnchors: new RootAnchors(),
            readLayout: async () => LAYOUT,
            run: async (args: readonly string[], _cwd: string, timeout: number) => {
              limits.push(timeout);
              if (args[0] !== step) return result("ssh://host/repo.git");
              if (failure instanceof Error) throw failure;
              return failure;
            },
          };
          assert.match(await executeRemoteGit(call.arguments, deps, { timeoutMs: 250 }), expected);
          const tool = defineRemoteGit(dir, deps);
          assert.match(await tool.precheck?.(call) ?? "", expected);
          assert.deepEqual(limits, step === "config" ? [250, 10_000] : [250, 250, 10_000, 10_000]);
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  }

  function stub(answers: {
    url?: string;
    urls?: string[];
    effective?: string;
  }) {
    const calls: string[][] = [];
    const run = async (
      args: readonly string[],
      _cwd: string,
      _timeoutMs: number,
    ): Promise<BoundedResult> => {
      calls.push([...args]);
      const joined = args.join(" ");
      if (joined.includes("--get-all")) {
        const urls = answers.urls ??
          (answers.url === undefined ? undefined : [answers.url]);
        return urls === undefined
          ? result("", 1)
          : result(`${urls.join("\n")}\n`);
      }
      if (joined.includes("--get-url")) {
        return answers.effective === undefined
          ? result("", 128)
          : result(`${answers.effective}\n`);
      }
      return result("", 1);
    };
    return { run, calls };
  }

  async function resolve(
    answers: Parameters<typeof stub>[0],
    args: Record<string, unknown> = { operation: "ls-remote" },
  ): Promise<{ text: string; calls: string[][] }> {
    const dir = await mkdtemp(join(tmpdir(), "dyfj-remote-git-deps-"));
    try {
      const { run, calls } = stub(answers);
      const text = await executeRemoteGit(args, {
        workspaceRoot: dir,
        rootAnchors: new RootAnchors(),
        env: new MapEnv({}),
        run,
        readLayout: () => Promise.resolve({ ...LAYOUT, topLevel: dir, gitDir: join(dir, ".git"), commonDir: join(dir, ".git") }),
        resolveSshAuthSock: () => undefined,
      });
      return { text, calls };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  it("refuses a workspace that is not a git checkout before any remote call", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dyfj-remote-git-plain-"));
    try {
      const { run, calls } = stub({ url: "ssh://host/repo.git" });
      const text = await executeRemoteGit({ operation: "fetch" }, {
        workspaceRoot: dir,
        rootAnchors: new RootAnchors(),
        env: new MapEnv({}),
        run,
        resolveSshAuthSock: () => undefined,
      });
      assert.match(text, /^error: /u);
      assert.match(text, /git checkout|top level/u);
      assert.ok(
        !calls.some((args) => args.includes("fetch") || args.includes("ls-remote")),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses an unknown remote", async () => {
    const { text } = await resolve({ urls: [] }, { operation: "fetch", remote: "upstream" });
    assert.match(text, /^error: /u);
    assert.match(text, /upstream/u);
  });

  it("refuses a remote with more than one url", async () => {
    const { text } = await resolve({
      urls: ["ssh://a/x.git", "ssh://b/y.git"],
    });
    assert.match(text, /^error: /u);
    assert.match(text, /more than one url/u);
  });

  it("refuses a remote whose url is not ssh", async () => {
    const { text } = await resolve({ url: "https://host/repo.git" });
    assert.match(text, /^error: /u);
    assert.match(text, /ssh/u);
  });

  it("refuses a url that configuration rewrites to another endpoint", async () => {
    const { text } = await resolve({
      url: "ssh://host/repo.git",
      effective: "ssh://elsewhere/repo.git",
    });
    assert.match(text, /^error: /u);
    assert.match(text, /rewrit/u);
  });

  it("runs ls-remote against the resolved url and reports its result", async () => {
    const { text, calls } = await resolve({
      url: "ssh://host/repo.git",
      effective: "ssh://host/repo.git",
    });
    const op = calls.find((args) => args.includes("ls-remote"));
    assert.ok(op, "ls-remote ran");
    assert.deepStrictEqual(op.slice(op.indexOf("--")), [
      "--",
      "ssh://host/repo.git",
    ]);
    assert.match(text, /^exit 1\b/u);
  });

  it("adds the credential diagnostic to a failed ssh attempt with no agent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dyfj-remote-git-diag-"));
    try {
      const calls: string[][] = [];
      const run = async (args: readonly string[]): Promise<BoundedResult> => {
        calls.push([...args]);
        if (args.join(" ").includes("--get-all")) {
          return result("ssh://host/repo.git\n");
        }
        if (args.join(" ").includes("--get-url")) {
          return result("ssh://host/repo.git\n");
        }
        return result("", 128, "Permission denied (publickey).\n");
      };
      const text = await executeRemoteGit({ operation: "ls-remote" }, {
        workspaceRoot: dir,
        rootAnchors: new RootAnchors(),
        env: new MapEnv({}),
        run,
        readLayout: () => Promise.resolve({ ...LAYOUT, topLevel: dir, gitDir: join(dir, ".git"), commonDir: join(dir, ".git") }),
        resolveSshAuthSock: () => undefined,
      });
      assert.match(text, /exit 128/u);
      assert.match(text, /SSH_AUTH_SOCK/u);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("remote git: a controlled fixture over a fake ssh bridge", () => {
  it("ls-remotes the fixture remote and nothing else", { skip: !posix }, async () => {
    const f = await fixture();
    try {
      const text = await executeRemoteGit({ operation: "ls-remote" }, {
        workspaceRoot: f.local,
        rootAnchors: new RootAnchors(),
        env: fixtureEnv(f.bin, {
          SSH_AUTH_SOCK: join(f.local, "unused-pane.sock"),
          DYFJ_REMOTE_GIT_SSH_AUTH_SOCK: join(f.local, "ungranted-agent.sock"),
        }),
      });
      assert.match(text, /^exit 0\b/u, text);
      const refs = text.trim().split("\n").slice(1).map(line => line.split("\t")[1]);
      assert.deepEqual(refs.sort(), ["HEAD", "refs/heads/feature/x", "refs/heads/main", "refs/tags/v1"]);
    } finally {
      await f.cleanup();
    }
  });

  it("checks rewrites against the verified git directory even if discovery would find another", { skip: !posix }, async () => {
    const f = await fixture();
    try {
      git(["-C", f.local, "config", "url.ssh://elsewhere/.insteadOf", "ssh://fixturehost/"]);
      const gitDir = join(f.local, ".git");
      const root = join(f.dir, "src");
      const text = await executeRemoteGit({ operation: "ls-remote" }, {
        workspaceRoot: root,
        rootAnchors: new RootAnchors(),
        env: fixtureEnv(f.bin),
        readLayout: async () => ({
          gitDir, commonDir: gitDir, topLevel: root, branchRef: "refs/heads/main",
          head: git(["-C", f.local, "rev-parse", "HEAD"]).trim(),
        }),
      });
      assert.match(text, /rewritten/u);
    } finally {
      await f.cleanup();
    }
  });

  it("fetches only into the selected remote-tracking namespace, with no tags or local branches", { skip: !posix }, async () => {
    const f = await fixture();
    try {
      // Hostile repository configuration a sandboxed command could try.
      git(["-C", f.local, "config", "remote.ssh://fixturehost/remote.git.fetch", "+refs/heads/*:refs/heads/hostile/*"]);
      git(["-C", f.local, "config", "remote.origin.fetch", "+refs/heads/*:refs/heads/hostile/*"]);
      git(["-C", f.local, "config", "remote.origin.tagOpt", "--tags"]);
      git(["-C", f.local, "config", "remote.origin.mirror", "true"]);
      git(["-C", f.local, "config", "core.sshCommand", "/bin/false"]);
      git(["-C", f.local, "config", "fetch.followTags", "true"]);
      git(["-C", f.local, "config", "fetch.pruneTags", "true"]);
      git(["-C", f.local, "config", "protocol.file.allow", "always"]);
      git(["-C", f.local, "config", "url.ssh://evil.example/.insteadOf", "ssh://fixturehost/"]);
      const text = await executeRemoteGit({ operation: "fetch" }, {
        workspaceRoot: f.local,
        rootAnchors: new RootAnchors(),
        env: fixtureEnv(f.bin),
        resolveSshAuthSock: () => undefined,
      });
      // The rewrite is refused rather than followed.
      assert.match(text, /^error: /u, text);
      assert.match(text, /rewrit/u);
      git(["-C", f.local, "config", "--unset", "url.ssh://evil.example/.insteadOf"]);
      const ok = await executeRemoteGit({ operation: "fetch" }, {
        workspaceRoot: f.local,
        rootAnchors: new RootAnchors(),
        env: fixtureEnv(f.bin),
        resolveSshAuthSock: () => undefined,
      });
      assert.match(ok, /^exit 0\b/u, ok);
      const refs = git(["-C", f.local, "for-each-ref", "--format=%(refname)"])
        .trim().split("\n").sort();
      assert.deepStrictEqual(refs, [
        "refs/heads/main",
        "refs/remotes/origin/feature/x",
        "refs/remotes/origin/main",
      ]);
      assert.strictEqual(git(["-C", f.local, "tag"]).trim(), "");
    } finally {
      await f.cleanup();
    }
  });

  it("prunes a stale remote-tracking ref only when asked, and only in that namespace", { skip: !posix }, async () => {
    const f = await fixture();
    try {
      const first = await executeRemoteGit({ operation: "fetch" }, {
        workspaceRoot: f.local,
        rootAnchors: new RootAnchors(),
        env: fixtureEnv(f.bin),
        resolveSshAuthSock: () => undefined,
      });
      assert.match(first, /^exit 0\b/u, first);
      const head = git(["-C", f.local, "rev-parse", "HEAD"]).trim();
      git(["-C", f.local, "update-ref", "refs/remotes/origin/gone", head]);
      git(["-C", f.local, "update-ref", "refs/remotes/other/keep", head]);
      git(["-C", f.remote, "branch", "-D", "feature/x"]);
      const noPrune = await executeRemoteGit({ operation: "fetch" }, {
        workspaceRoot: f.local,
        rootAnchors: new RootAnchors(),
        env: fixtureEnv(f.bin),
        resolveSshAuthSock: () => undefined,
      });
      assert.match(noPrune, /^exit 0\b/u, noPrune);
      let refs = git(["-C", f.local, "for-each-ref", "--format=%(refname)"])
        .trim().split("\n").sort();
      assert.ok(refs.includes("refs/remotes/origin/gone"));
      assert.ok(refs.includes("refs/remotes/origin/feature/x"));
      const pruned = await executeRemoteGit({ operation: "fetch", prune: true }, {
        workspaceRoot: f.local,
        rootAnchors: new RootAnchors(),
        env: fixtureEnv(f.bin),
        resolveSshAuthSock: () => undefined,
      });
      assert.match(pruned, /^exit 0\b/u, pruned);
      refs = git(["-C", f.local, "for-each-ref", "--format=%(refname)"])
        .trim().split("\n").sort();
      assert.ok(!refs.includes("refs/remotes/origin/gone"));
      assert.ok(!refs.includes("refs/remotes/origin/feature/x"));
      assert.ok(refs.includes("refs/remotes/origin/main"));
      assert.ok(refs.includes("refs/remotes/other/keep"), "other namespaces untouched");
    } finally {
      await f.cleanup();
    }
  });

  it("refuses a workspace whose shared git config turns on per-worktree config", { skip: !posix }, async () => {
    const f = await fixture();
    try {
      git(["-C", f.local, "config", "extensions.worktreeConfig", "true"]);
      const text = await executeRemoteGit({ operation: "ls-remote" }, {
        workspaceRoot: f.local,
        rootAnchors: new RootAnchors(),
        env: fixtureEnv(f.bin),
        resolveSshAuthSock: () => undefined,
      });
      assert.match(text, /^error: /u, text);
      assert.match(text, /worktreeConfig/u);
    } finally {
      await f.cleanup();
    }
  });

  it("is offered as a tool that always asks, and refuses before prompting when it cannot run", { skip: !posix }, async () => {
    const f = await fixture();
    try {
      const tool = defineRemoteGit(f.local, {
        rootAnchors: new RootAnchors(),
        env: fixtureEnv(f.bin),
        resolveSshAuthSock: () => undefined,
      });
      assert.strictEqual(tool.id, "remote_git");
      assert.strictEqual(tool.permission.defaultDecision, "ask");
      assert.strictEqual(tool.permission.network, "external");
      assert.ok(tool.permission.effects.includes("run.process"));
      assert.ok(tool.permission.effects.includes("write.filesystem"));
      assert.strictEqual(tool.redactResult, true);
      assert.strictEqual(tool.grantable, undefined);
      const call = {
        commandId: "remote_git",
        callId: "c1",
        caller: { principalId: "model", principalType: "agent" as const },
        arguments: { operation: "ls-remote" },
      };
      for (
        const permissionLevel of ["strict", "operator"] as const
      ) {
        assert.strictEqual(
          evaluateCommandPolicy(tool, call, { permissionLevel, loopback: true })
            .decision,
          "ask",
        );
      }
      assert.match(tool.approvalTitle?.(call) ?? "", /ls-remote/u);
      assert.match(tool.approvalTitle?.(call) ?? "", /origin/u);
      assert.strictEqual(await tool.precheck?.(call), null);
      const unknown = await tool.precheck?.({
        ...call,
        arguments: { operation: "fetch", remote: "upstream" },
      });
      assert.match(unknown ?? "", /upstream/u);
      const text = await tool.executor(call, {
        authzBasis: "policy:ask:default",
      }) as string;
      assert.match(text, /^exit 0\b/u, text);
    } finally {
      await f.cleanup();
    }
  });
});

describe("remote git: pinned push", { skip: !posix }, () => {
  const args = {
    operation: "push", remote: "origin", endpoint: "ssh://fixturehost/remote.git",
    branch: "topic/work", head: "a".repeat(40),
  };
  const call = {
    commandId: "remote_git", callId: "push",
    caller: { principalId: "model", principalType: "agent" as const },
    arguments: args,
  };

  it("requires all pins and refuses force, refspecs, protected names and mixed operations", () => {
    assert.ok(parseRemoteGitArguments(args).request);
    for (const change of [
      { remote: undefined }, { endpoint: undefined }, { head: undefined }, { branch: undefined },
      { force: true }, { refspec: "+src:dst" }, { patterns: [] }, { prune: false },
      { operation: "fetch" }, { operation: "ls-remote" }, { endpoint: "file:///repo" },
      { head: "a".repeat(39) }, { head: "+" + args.head }, { head: "0".repeat(40) },
      ...["main", "MaIn", "master", "MASTER", "+x", "a:b", "-f", "a/../b", "a.lock/b", "x//y",
        "x/", "a b", "a/.b", "x.", "x\n"].map(branch => ({ branch })),
    ]) assert.ok(parseRemoteGitArguments({ ...args, ...change }).error, JSON.stringify(change));
  });

  it("asks on every call, verifies live HEAD only after approval and redacts the receipt", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "remote-push-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const layout = { topLevel: root, commonDir: root, gitDir: root,
      branchRef: "refs/heads/" + args.branch, head: args.head };
    const network: string[][] = [];
    let evidence = result("ref: refs/heads/trunk\tHEAD\n" + "b".repeat(40) + "\tHEAD\n");
    const tool = defineRemoteGit(root, {
      rootAnchors: new RootAnchors(), readLayout: async () => ({ ...layout }),
      run: async argv => {
        if (argv.includes("--get-regexp")) return result("", 1);
        if (argv.includes("--get-url") || argv.includes("--get-all") || argv.includes("get-url")) {
          return result(args.endpoint + "\n");
        }
        network.push([...argv]);
        return argv.includes("--symref") ? evidence : result("private output");
      },
    });
    const registry = createCommandRegistry([tool]);
    const grants = new Set<string>();
    for (const permissionLevel of ["strict", "operator"] as const) {
      for (const decision of ["deny", "approve", "approve"] as const) {
        network.length = 0;
        const events: string[] = [];
        let asked = false;
        const outcome = await invokeCommandWithEvent(registry, { ...call }, {
          sessionId: "01TESTSESSION00000000000000", traceId: "0123456789abcdef0123456789abcdef",
          writeEvent: event => { events.push(JSON.stringify(event)); },
        }, async prompt => {
          asked = true;
          assert.equal(network.length, 0);
          assert.equal(prompt.grantable, undefined);
          assert.deepEqual(prompt.arguments, args);
          for (const pin of Object.values(args)) assert.ok(prompt.title.includes(pin));
          return { decision, scope: "session" };
        }, { permissionLevel, loopback: true, sessionGrants: grants });
        assert.ok(asked);
        assert.equal(grants.size, 0);
        assert.deepEqual(events.map(e => JSON.parse(e).event_type), ["policy_decision", "tool_call"]);
        assert.doesNotMatch(events.join(""), /private output|fixturehost/u);
        assert.equal(outcome.decision, decision === "deny" ? "deny" : "allow");
        if (decision === "deny") assert.equal(network.length, 0);
        else {
          assert.equal(network.length, 2);
          assert.ok(network[0]!.includes("--symref"));
          const push = network[1]!;
          assert.equal(push[0], "push");
          assert.deepEqual(push.slice(push.indexOf("--")), ["--", args.endpoint, args.head + "^{commit}:refs/heads/" + args.branch]);
          assert.ok(push.includes("--no-force"));
        }
      }
    }
    network.length = 0;
    const moved = await invokeCommand(registry, { ...call }, async () => {
      layout.gitDir = join(root, "another");
      return { decision: "approve" };
    });
    assert.match(moved.isError ? moved.reason : String(moved.result), /missing or changed push approval pins/u);
    assert.equal(network.length, 0);
    layout.gitDir = root;

    const unknown = /cannot verify the remote default branch from live HEAD/u;
    const protectedBranch = /push to the remote default branch is refused/u;
    for (const [bad, reason] of [
      [result(""), unknown],
      [result(args.head + "\tHEAD\n"), unknown],
      [result(evidence.stdout, 128), unknown],
      [result(evidence.stdout.repeat(2)), unknown],
      [result(evidence.stdout.replace("trunk", args.branch)), protectedBranch],
      [result(evidence.stdout.replace("trunk", args.branch.toUpperCase())), protectedBranch],
      [result(evidence.stdout + "invalid\tHEAD\n"), unknown],
      [{ ...evidence, timedOut: true }, unknown],
    ] as const) {
      evidence = bad;
      network.length = 0;
      const outcome = await invokeCommand(registry, { ...call }, async () => ({ decision: "approve" }));
      assert.match(outcome.isError ? outcome.reason : String(outcome.result), reason);
      assert.equal(network.length, 1);
      assert.ok(network[0]!.includes("--symref"));
    }
  });

  it("refuses checkout or destination changes during the live HEAD lookup", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "remote-push-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    for (const drift of ["head", "endpoint", "layout"]) {
      const layout = { topLevel: root, commonDir: root, gitDir: root,
        branchRef: "refs/heads/" + args.branch, head: args.head };
      let url = args.endpoint;
      const network: string[] = [];
      const tool = defineRemoteGit(root, {
        rootAnchors: new RootAnchors(), readLayout: async () => ({ ...layout }),
        run: async argv => {
          if (argv.includes("--get-regexp")) return result("", 1);
          if (argv.includes("--get-url") || argv.includes("--get-all")) return result(url + "\n");
          network.push(argv[0]!);
          if (drift === "head") layout.head = "b".repeat(40);
          if (drift === "endpoint") url = "ssh://changed/repo.git";
          if (drift === "layout") layout.gitDir = join(root, "another");
          return result("ref: refs/heads/trunk\tHEAD\n" + "c".repeat(40) + "\tHEAD\n");
        },
      });
      const outcome = await invokeCommand(createCommandRegistry([tool]), { ...call },
        async () => ({ decision: "approve" }));
      assert.deepEqual(network, ["ls-remote"], drift);
      const reason = drift === "head" ? /checked-out branch or HEAD differs/u
        : drift === "endpoint" ? /configured SSH endpoint differs/u : /checkout changed during remote HEAD lookup/u;
      assert.match(outcome.isError ? outcome.reason : String(outcome.result), reason);
    }
  });

  it("pushes just the approved branch and refuses a live default despite stale tracking HEAD", async (t) => {
    const f = await fixture();
    t.after(f.cleanup);
    const local = (...argv: string[]) => git(["-C", f.local, ...argv]).trim();
    const remote = (...argv: string[]) => git(["-C", f.remote, ...argv]).trim();
    local("switch", "-c", args.branch);
    local("config", "push.followTags", "true");
    local("config", "push.pushOption", "unexpected");
    local("config", "remote.origin.mirror", "true");
    local("tag", "-a", "local-only", "-m", "local");
    const pinned = { ...call, arguments: { ...args, head: local("rev-parse", "HEAD") } };
    const tool = defineRemoteGit(f.local, { rootAnchors: new RootAnchors(), env: fixtureEnv(f.bin) });
    const registry = createCommandRegistry([tool]);
    const push = () => invokeCommand(registry, { ...pinned }, async () => ({ decision: "approve" }));
    const pushed = await push();
    assert.match(pushed.isError ? pushed.reason : String(pushed.result), /^exit 0\b/u);
    const ref = "refs/heads/" + args.branch;
    const original = remote("rev-parse", ref);
    assert.equal(original, pinned.arguments.head);
    assert.equal(remote("tag"), "v1");
    local("commit", "--allow-empty", "-m", "advance");
    pinned.arguments.head = local("rev-parse", "HEAD");
    local("branch", pinned.arguments.head, original);
    const advanced = await push();
    assert.match(advanced.isError ? advanced.reason : String(advanced.result), /^exit 0\b/u);
    const approved = pinned.arguments.head;
    assert.equal(remote("rev-parse", ref), approved);
    assert.deepEqual(remote("for-each-ref", "--format=%(refname)", "refs/heads").split("\n"),
      ["refs/heads/feature/x", "refs/heads/main", ref]);
    remote("symbolic-ref", "HEAD", ref);
    local("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    local("commit", "--allow-empty", "-m", "next");
    pinned.arguments.head = local("rev-parse", "HEAD");
    const refused = await push();
    assert.match(refused.isError ? refused.reason : String(refused.result), /default branch/u);
    assert.equal(remote("rev-parse", ref), approved);
  });

  it("refuses changed approval pins, push rewrites and untrusted layouts", async (t) => {
    const f = await fixture();
    t.after(f.cleanup);
    const local = (...argv: string[]) => git(["-C", f.local, ...argv]).trim();
    local("switch", "-c", args.branch);
    const pinned = { ...call, arguments: { ...args, head: local("rev-parse", "HEAD") } };
    const tool = defineRemoteGit(f.local, { rootAnchors: new RootAnchors(), env: fixtureEnv(f.bin) });
    const registry = createCommandRegistry([tool]);
    for (const [key, value, reason] of [
      ["remote.origin.url", "ssh://changed/repo", /configured SSH endpoint differs/u],
      ["remote.origin.pushurl", "ssh://changed/repo", /push refuses pushurl/u],
      ["url.ssh://changed/.pushInsteadOf", "ssh://fixturehost/", /push refuses pushurl/u],
      ["remote." + args.endpoint + ".mirror", "true", /push refuses pushurl/u],
      ["extensions.worktreeConfig", "true", /extensions\.worktreeConfig/u],
    ] as const) {
      assert.equal(await tool.precheck?.(pinned), null);
      const outcome = await invokeCommand(registry, { ...pinned }, async () => {
        local("config", key, value);
        return { decision: "approve" };
      });
      assert.match(outcome.isError ? outcome.reason : String(outcome.result), reason, key);
      assert.ok(await tool.precheck?.(pinned));
      if (key === "remote.origin.url") local("config", key, args.endpoint);
      else local("config", "--unset", key);
    }
    for (const change of [["switch", "-c", "other"], ["commit", "--allow-empty", "-m", "moved"]]) {
      local("switch", args.branch);
      assert.equal(await tool.precheck?.(pinned), null);
      const outcome = await invokeCommand(registry, { ...pinned }, async () => {
        local(...change);
        return { decision: "approve" };
      });
      assert.match(outcome.isError ? outcome.reason : String(outcome.result), /checked-out branch or HEAD differs/u);
    }
    assert.equal(git(["-C", f.remote, "branch", "--list", args.branch]), "");
  });
});

describe("remote git: the tool refuses a workspace that is not a checkout", () => {
  it("precheck refuses before any prompt", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dyfj-remote-git-notrepo-"));
    try {
      const run = async (): Promise<BoundedResult> => result("", 1);
      const tool = defineRemoteGit(dir, {
        rootAnchors: new RootAnchors(),
        env: new MapEnv({}),
        run,
        resolveSshAuthSock: () => undefined,
      });
      const refusal = await tool.precheck?.({
        commandId: "remote_git",
        callId: "c1",
        caller: { principalId: "model", principalType: "agent" },
        arguments: { operation: "fetch" },
      });
      assert.match(refusal ?? "", /git checkout|top level/u);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
