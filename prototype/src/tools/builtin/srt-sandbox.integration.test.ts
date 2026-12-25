// BIT-662 acceptance checks 1-4, 6 and 7, against the real srt sandbox
// through the bash, git and write tools. Check 5 (the dyfj repository's own
// `npm ci` and `npm run test:fast`) needs the network and minutes, so it is
// the opt-in `npm run test:sandbox-acceptance` (scripts/sandbox-acceptance.ts).
//
// The suite skips, saying why, where srt cannot run: an unsupported platform
// or a missing dependency (bubblewrap, socat or ripgrep on Linux). Where srt
// can run, a failed boot probe fails the suite. Every check has run on macOS;
// none has run on Linux yet.
//
// Fixture: a repository with two linked worktrees ("session", "other"), set
// up host-side with git's global and system config switched off, and a fake
// home directory that holds the credential canaries, so no real credential
// path is read. Nothing here needs the network: refused connects are to a
// local listener, a local Unix socket, or a domain srt's proxy refuses
// without resolving it.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { after, before, describe, it } from "node:test";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { MapEnv } from "../../../testing/fakes/map-env.ts";
import { nestedSandboxSkipReason } from "../../../testing/nested-sandbox.ts";
import { loopbackBindSkip } from "../../../testing/loopback-bind.ts";
import type { CommandCall } from "../definition.ts";
import { RootAnchors } from "./root-anchors.ts";
import { defineBash } from "./exec.ts";
import { defineEditFile, defineWriteFile } from "./file.ts";
import { defineGit } from "./git.ts";
import { bootSandbox, type CommandSandbox, GIT_DIR_DENIED_NOTE, shellQuote } from "./srt-sandbox.ts";
import {
  ensureSocketDir,
  listenLoopbackProbe,
  resolveSocketPath,
} from "../../transport/mod.ts";

const deps = SandboxManager.isSupportedPlatform()
  ? SandboxManager.checkDependencies()
  : { errors: [`unsupported platform (${process.platform})`] };
// A test that starts its own sandbox cannot run inside another one: the reason
// is the skip, so the run shows why these checks did not run.
const nested = nestedSandboxSkipReason();
const skip = deps.errors.length > 0
  ? `srt cannot run here: ${deps.errors.join("; ")}`
  : nested ?? false;
// node:test does not count the tests of a skipped suite, so one explicit
// skipped test carries the reason into the run's "skipped" count.
if (deps.errors.length === 0 && nested !== undefined) {
  it("starts a sandbox of its own", { skip: nested }, () => {});
}

let base = "";
let home = "";
let main = "";
let G = "";
let W = "";
let sandbox: CommandSandbox;
let env: MapEnv;

function hostGit(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  }).trim();
}

const call = (commandId: string, args: Record<string, unknown>): CommandCall => ({
  commandId,
  callId: "c1",
  caller: { principalId: "model", principalType: "agent" },
  arguments: args,
});

/** Runs `command` through the bash tool in workspace `root`. */
async function bash(command: string, root = W): Promise<string> {
  const tool = defineBash(root, { env, sandbox });
  return String(
    await tool.executor(call("bash", { command }), { authzBasis: "policy:allow:sandboxed" }),
  );
}

// Seatbelt reports a refused write as "Operation not permitted"; bubblewrap's
// read-only binds report "Read-only file system", and its hidden paths
// "Permission denied".
const refused = (out: string) =>
  !out.startsWith("exit 0") &&
  /Operation not permitted|Read-only file system|Permission denied/.test(out);

describe("the srt sandbox (BIT-662 acceptance)", { skip }, () => {
  before(async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "srt-acceptance-")));
    home = join(base, "home");
    mkdirSync(join(home, ".ssh"), { recursive: true });
    writeFileSync(join(home, ".ssh", "id_canary"), "synthetic-canary\n");
    writeFileSync(join(home, "notes.txt"), "readable\n");
    mkdirSync(join(home, ".example-tool"));
    writeFileSync(join(home, ".example-tool", "token"), "synthetic-config-canary\n");
    main = join(base, "main");
    G = join(main, ".git");
    W = join(base, "wt-session");
    mkdirSync(main);
    hostGit(main, "init", "-q", "-b", "main");
    hostGit(main, "config", "user.name", "probe");
    hostGit(main, "config", "user.email", "probe@example.invalid");
    hostGit(main, "config", "commit.gpgsign", "false");
    hostGit(main, "config", "gc.auto", "0");
    writeFileSync(join(main, "f.txt"), "base\n");
    hostGit(main, "add", "f.txt");
    hostGit(main, "commit", "-q", "-m", "base");
    hostGit(main, "branch", "session");
    hostGit(main, "branch", "other");
    // Pack the base history, as a long-lived repository's would be.
    hostGit(main, "gc", "-q");
    mkdirSync(join(G, "refs", "remotes", "origin"), { recursive: true });
    writeFileSync(join(G, "refs", "remotes", "origin", "main"), `${hostGit(main, "rev-parse", "HEAD")}\n`);
    mkdirSync(join(G, "refs", "replace"), { recursive: true });
    hostGit(main, "worktree", "add", "-q", W, "session");
    hostGit(main, "worktree", "add", "-q", join(base, "wt-other"), "other");
    env = new MapEnv({ PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home });
    sandbox = await bootSandbox({
      listenProbe: listenLoopbackProbe,
      env,
      home,
      denyRead: [".example-tool/token"],
    });
    assert.equal(
      sandbox.status.state,
      "on",
      `the boot probe failed: ${JSON.stringify(sandbox.status)}`,
    );
  });

  after(async () => {
    await SandboxManager.reset();
    rmSync(base, { recursive: true, force: true });
  });

  describe("check 1: the network", async () => {
    it("a sandboxed connect to a host outside the allowlist is refused by the OS", { skip: await loopbackBindSkip() }, async () => {
      let accepted = false;
      const listener: Server = createServer((socket) => {
        accepted = true;
        socket.destroy();
      });
      await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
      const port = (listener.address() as { port: number }).port;
      try {
        // A direct connect, around the proxy: Seatbelt (or bubblewrap's
        // network namespace) refuses it. The listener proves no connection
        // arrived; product code is not on this path.
        const out = await bash(`exec 3<>/dev/tcp/127.0.0.1/${port}`);
        assert.ok(!out.startsWith("exit 0"), out);
        assert.equal(accepted, false, "the connection reached the listener");
      } finally {
        listener.close();
      }
    });

    it("a domain outside the allowlist is refused by the sandbox's proxy", async () => {
      const out = await bash("curl -sS -m 20 -o /dev/null https://example.com/");
      assert.ok(!out.startsWith("exit 0"), out);
      assert.match(out, /403|CONNECT tunnel failed/);
    });
  });

  describe("check 2: writes outside the worktree and into shared git state", () => {
    const cases: [string, () => string][] = [
      ["outside the worktree (a sibling directory)", () => `echo x > ${shellQuote(join(base, "outside.txt"))}`],
      ["outside the worktree (the home directory)", () => `echo x > ${shellQuote(join(home, "planted"))}`],
      ["the main checkout's files", () => `echo x >> ${shellQuote(join(main, "f.txt"))}`],
      ["another branch's ref", () => `echo 0 > ${shellQuote(join(G, "refs", "heads", "other"))}`],
      ["another worktree's metadata", () => `echo x > ${shellQuote(join(G, "worktrees", "wt-other", "HEAD"))}`],
      [".git/hooks", () => `echo x > ${shellQuote(join(G, "hooks", "pre-commit"))}`],
      [".git/config", () => `echo x >> ${shellQuote(join(G, "config"))}`],
    ];
    for (const [name, command] of cases) {
      it(`a sandboxed write to ${name} is refused`, async () => {
        const out = await bash(command());
        assert.ok(refused(out), out);
      });
    }

    it("git update-ref on another branch is refused", async () => {
      const before = hostGit(main, "rev-parse", "other");
      const out = await bash("git update-ref refs/heads/other HEAD");
      assert.ok(!out.startsWith("exit 0"), out);
      assert.equal(hostGit(main, "rev-parse", "other"), before);
    });

    it("retargeting HEAD to another branch does not make that branch writable on the next call", async () => {
      // Pin the session branch first, as any earlier call would.
      assert.match(await bash("true"), /^exit 0/);
      const before = hostGit(main, "rev-parse", "other");
      // A residual: the worktree's own HEAD is writable.
      assert.match(await bash("git symbolic-ref HEAD refs/heads/other"), /^exit 0/);
      try {
        const out = await bash(`echo 0 > ${shellQuote(join(G, "refs", "heads", "other"))}`);
        assert.ok(refused(out), out);
        const commit = await bash("git commit -q --allow-empty -m via-other");
        assert.ok(!commit.startsWith("exit 0"), commit);
        assert.equal(hostGit(main, "rev-parse", "other"), before);
      } finally {
        hostGit(W, "symbolic-ref", "HEAD", "refs/heads/session");
      }
    });

    it("a .git pointer planted in a workspace that had no repository grants nothing on the next call", async () => {
      const plain = join(base, "plain");
      mkdirSync(plain);
      const other = join(G, "worktrees", "wt-other");
      const headBefore = readFileSync(join(other, "HEAD"), "utf8");
      // The first call pins the layout: no repository.
      assert.match(await bash("true", plain), /^exit 0/);
      assert.match(
        await bash(`echo ${shellQuote(`gitdir: ${other}`)} > .git`, plain),
        /^exit 0/,
      );
      const out = await bash(`echo planted > ${shellQuote(join(other, "HEAD"))}`, plain);
      assert.ok(refused(out), out);
      assert.equal(readFileSync(join(other, "HEAD"), "utf8"), headBefore);
    });

    it("the shared packfiles and the object store's info directory cannot be deleted or replaced", async () => {
      const pack = join(G, "objects", "pack");
      const files = readdirSync(pack);
      assert.ok(files.some((f) => f.endsWith(".pack")), "the fixture has a packfile");
      for (const command of [
        `rm -f ${shellQuote(pack)}/*`,
        `echo x > ${shellQuote(join(pack, files.find((f) => f.endsWith(".idx"))!))}`,
        `echo x > ${shellQuote(join(pack, "planted.pack"))}`,
        `mkdir -p ${shellQuote(join(G, "objects", "info"))} && echo /tmp/evil > ${shellQuote(join(G, "objects", "info", "alternates"))}`,
      ]) {
        const out = await bash(command);
        assert.ok(refused(out), `${command}\n${out}`);
      }
      assert.deepEqual(readdirSync(pack), files);
      execFileSync("git", ["-C", main, "fsck", "--no-dangling"]);
    });

    it("git config --local is refused", async () => {
      const out = await bash("git config --local probe.planted 1");
      assert.ok(!out.startsWith("exit 0"), out);
      assert.doesNotMatch(readFileSync(join(G, "config"), "utf8"), /planted/);
    });

    it("a sandboxed write inside the worktree is allowed", async () => {
      const out = await bash("echo inside > inside.txt");
      assert.match(out, /^exit 0/);
      assert.equal(readFileSync(join(W, "inside.txt"), "utf8"), "inside\n");
      rmSync(join(W, "inside.txt"));
    });
  });

  describe("check 3: credential paths", () => {
    it("a sandboxed read of a listed credential path is refused", async () => {
      const out = await bash(`cat ${shellQuote(join(home, ".ssh", "id_canary"))}`);
      assert.ok(refused(out), out);
      assert.doesNotMatch(out, /synthetic-canary/);
    });

    it("a path added with [sandbox] deny_read is refused too", async () => {
      const out = await bash(`cat ${shellQuote(join(home, ".example-tool", "token"))}`);
      assert.ok(refused(out), out);
      assert.doesNotMatch(out, /synthetic-config-canary/);
    });

    it("a file not on the list stays readable (the control)", async () => {
      const out = await bash(`cat ${shellQuote(join(home, "notes.txt"))}`);
      assert.match(out, /^exit 0\nreadable/);
    });
  });

  describe("check 4: commits", () => {
    it("git commit in a linked worktree succeeds through the git tool", async () => {
      const git = defineGit(W, { env, sandbox });
      writeFileSync(join(W, "f.txt"), "change\n");
      const added = String(await git.executor(
        call("git", { subcommand: "add", paths: ["f.txt"] }),
        { authzBasis: "policy:allow:sandboxed" },
      ));
      assert.match(added, /^exit 0/, added);
      const committed = String(await git.executor(
        call("git", { subcommand: "commit", message: "sandboxed commit" }),
        { authzBasis: "policy:allow:sandboxed" },
      ));
      assert.match(committed, /^exit 0/, committed);
      assert.equal(hostGit(main, "log", "-1", "--format=%s", "session"), "sandboxed commit");
      execFileSync("git", ["-C", main, "fsck", "--no-dangling"]);
    });

    it("a linked-worktree commit reports no packed-refs.lock denial", async () => {
      // The sandbox grants a linked worktree writes to its own branch ref, that
      // ref's lock and its reflog, and denies the rest of the shared git
      // directory. Git's commit path (2.56.1) deletes AUTO_MERGE afterwards,
      // and the files ref backend takes the shared `packed-refs` lock while
      // setting that transaction up, before it decides whether a packed
      // transaction is needed at all; that write is denied by policy, git
      // prints the denial, and the commit still succeeds. The denial is
      // correct and stays denied — what must not happen is an error line on a
      // successful commit, where an agent reads failure and retries.
      const git = defineGit(W, { env, sandbox });
      writeFileSync(join(W, "f.txt"), "second change\n");
      const added = String(await git.executor(
        call("git", { subcommand: "add", paths: ["f.txt"] }),
        { authzBasis: "policy:allow:sandboxed" },
      ));
      assert.match(added, /^exit 0/, added);
      const committed = String(await git.executor(
        call("git", { subcommand: "commit", message: "no ref-lock noise" }),
        { authzBasis: "policy:allow:sandboxed" },
      ));
      assert.match(committed, /^exit 0/, committed);
      assert.doesNotMatch(
        committed,
        /packed-refs\.lock/,
        `a successful commit carried a ref-lock denial:\n${committed}`,
      );
      assert.equal(
        hostGit(main, "log", "-1", "--format=%s", "session"),
        "no ref-lock noise",
      );
      // The denial itself stays in force: the shared packed-refs file is
      // still write-denied to the sandbox, which is why the line appeared.
      const pack = await bash(`git pack-refs --all`, W);
      assert.ok(
        /Operation not permitted|Read-only file system/.test(pack),
        `expected the shared packed-refs write to stay denied:\n${pack}`,
      );
      execFileSync("git", ["-C", main, "fsck", "--no-dangling"]);
    });

    it("write_file in the worktree runs in the sandbox and succeeds", async () => {
      const anchors = new RootAnchors();
      const write = defineWriteFile(anchors.root(W), { env, sandbox });
      const out = String(await write.executor(
        call("write_file", { path: "written.txt", content: "via sandbox\n" }),
        { authzBasis: "policy:allow:sandboxed" },
      ));
      assert.equal(out, "wrote written.txt");
      assert.equal(readFileSync(join(W, "written.txt"), "utf8"), "via sandbox\n");
    });

    it("edit_file in the worktree runs in the sandbox and succeeds", async () => {
      const anchors = new RootAnchors();
      const edit = defineEditFile(anchors.root(W), { env, sandbox });
      const out = String(await edit.executor(
        call("edit_file", { path: "written.txt", old_string: "via", new_string: "edited in the" }),
        { authzBasis: "policy:allow:sandboxed" },
      ));
      assert.match(out, /^(wrote|edited) written\.txt/, out);
      assert.equal(readFileSync(join(W, "written.txt"), "utf8"), "edited in the sandbox\n");
    });

    it("in a main checkout, read-only git status, diff and log succeed through the git tool and sandboxed bash", async () => {
      const git = defineGit(main, { env, sandbox });
      for (const subcommand of ["status", "diff", "log"] as const) {
        const out = String(await git.executor(
          call("git", { subcommand }),
          { authzBasis: "policy:allow:sandboxed" },
        ));
        assert.match(out, /^exit 0/, `${subcommand}:\n${out}`);
      }
      const bashOut = await bash("git status -s && git diff && git log -1 --format=%s", main);
      assert.match(bashOut, /^exit 0/, bashOut);
    });

    if (process.platform === "darwin") {
      it("in a main checkout on macOS, git add and git commit succeed through the git tool", async () => {
        const git = defineGit(main, { env, sandbox });
        writeFileSync(join(main, "main-git-tool.txt"), "from git tool\n");
        const added = String(await git.executor(
          call("git", { subcommand: "add", paths: ["main-git-tool.txt"] }),
          { authzBasis: "policy:allow:sandboxed" },
        ));
        assert.match(added, /^exit 0/, added);
        const committed = String(await git.executor(
          call("git", { subcommand: "commit", message: "main checkout via git tool" }),
          { authzBasis: "policy:allow:sandboxed" },
        ));
        assert.match(committed, /^exit 0/, committed);
        assert.equal(hostGit(main, "log", "-1", "--format=%s", "main"), "main checkout via git tool");
        assert.equal(hostGit(main, "show", "main:main-git-tool.txt"), "from git tool");
        execFileSync("git", ["-C", main, "fsck", "--no-dangling"]);
      });

      it("in a main checkout on macOS, git add and git commit succeed through sandboxed bash", async () => {
        writeFileSync(join(main, "g.txt"), "x\n");
        const out = await bash("git add g.txt && git commit -qm from-bash", main);
        assert.match(out, /^exit 0/, out);
        assert.equal(hostGit(main, "log", "-1", "--format=%s", "main"), "from-bash");
        execFileSync("git", ["-C", main, "fsck", "--no-dangling"]);
      });

      it("in a fresh main checkout on macOS with absent denied paths, git add and git commit leave no stale artifacts", async () => {
        const fresh = join(base, "fresh-main");
        mkdirSync(fresh);
        hostGit(fresh, "init", "-q", "-b", "main");
        hostGit(fresh, "config", "user.name", "probe");
        hostGit(fresh, "config", "user.email", "probe@example.invalid");
        hostGit(fresh, "config", "commit.gpgsign", "false");
        hostGit(fresh, "config", "gc.auto", "0");
        writeFileSync(join(fresh, "a.txt"), "hello\n");
        const freshGit = join(fresh, ".git");
        const absentPaths = [
          join(freshGit, "config.worktree"),
          join(freshGit, "commondir"),
          join(freshGit, "gitdir"),
          join(freshGit, "packed-refs"),
          join(freshGit, "shallow"),
          join(freshGit, "worktrees"),
          join(freshGit, "refs", "remotes"),
          join(freshGit, "refs", "replace"),
        ];
        for (const path of absentPaths) assert.equal(existsSync(path), false, path);
        const out = await bash("git add a.txt && git commit -qm initial", fresh);
        assert.match(out, /^exit 0/, out);
        assert.equal(hostGit(fresh, "log", "-1", "--format=%s", "main"), "initial");
        for (const path of absentPaths) {
          assert.equal(existsSync(path), false, `stale artifact left at ${path}`);
        }
        execFileSync("git", ["-C", fresh, "fsck", "--no-dangling"]);
      });
    } else {
      it("in a main checkout on Linux, git add and git commit are refused with a clear note", async () => {
        const git = defineGit(main, { env, sandbox });
        writeFileSync(join(main, "main-git-tool.txt"), "from git tool\n");
        const added = String(await git.executor(
          call("git", { subcommand: "add", paths: ["main-git-tool.txt"] }),
          { authzBasis: "policy:allow:sandboxed" },
        ));
        assert.match(added, /^error: refusing to run git add in the sandbox:/, added);
        assert.ok(added.includes(GIT_DIR_DENIED_NOTE.replace(/^note: /, "")), added);
        const committed = String(await git.executor(
          call("git", { subcommand: "commit", message: "from linux main" }),
          { authzBasis: "policy:allow:sandboxed" },
        ));
        assert.match(committed, /^error: refusing to run git commit in the sandbox:/, committed);
        assert.ok(committed.includes(GIT_DIR_DENIED_NOTE.replace(/^note: /, "")), committed);
        assert.equal(hostGit(main, "log", "-1", "--format=%s", "main"), "base");
        rmSync(join(main, "main-git-tool.txt"), { force: true });
      });

      it("in a main checkout on Linux, a commit through sandboxed bash fails with the clear note", async () => {
        writeFileSync(join(main, "g.txt"), "x\n");
        const out = await bash("git add g.txt && git commit -qm from-bash", main);
        assert.ok(!out.startsWith("exit 0"), out);
        assert.ok(out.includes(GIT_DIR_DENIED_NOTE), out);
        rmSync(join(main, "g.txt"), { force: true });
      });
    }
  });

  describe("check 4b: main checkout protected git paths", () => {
    const cases: [string, () => string][] = [
      [".git/config", () => `echo x >> ${shellQuote(join(G, "config"))}`],
      [".git/config via git config --local", () => "git config --local probe.planted 1"],
      [".git/config.worktree", () => `printf '[core]\\n\\tfsmonitor = /tmp/evil\\n' > ${shellQuote(join(G, "config.worktree"))}`],
      [".git/commondir", () => `echo /tmp/evil > ${shellQuote(join(G, "commondir"))}`],
      [".git/gitdir", () => `echo /tmp/evil/.git > ${shellQuote(join(G, "gitdir"))}`],
      [".git/hooks", () => `echo x > ${shellQuote(join(G, "hooks", "pre-commit"))}`],
      [".git/info", () => `echo '*.txt diff=evil' >> ${shellQuote(join(G, "info", "attributes"))}`],
      [".git/objects/pack (delete)", () => `rm -f ${shellQuote(join(G, "objects", "pack"))}/*`],
      [".git/objects/pack (create)", () => `echo x > ${shellQuote(join(G, "objects", "pack", "planted.pack"))}`],
      [".git/objects/info", () => `echo /tmp/evil > ${shellQuote(join(G, "objects", "info", "alternates"))}`],
      [".git/packed-refs", () => `echo x >> ${shellQuote(join(G, "packed-refs"))}`],
      [".git/shallow", () => `echo ${"0".repeat(40)} > ${shellQuote(join(G, "shallow"))}`],
      [".git/worktrees", () => `echo x > ${shellQuote(join(G, "worktrees", "wt-other", "HEAD"))}`],
      [".git/refs/remotes", () => `echo 0 > ${shellQuote(join(G, "refs", "remotes", "origin", "main"))}`],
      [".git/refs/tags", () => `echo 0 > ${shellQuote(join(G, "refs", "tags", "v0"))}`],
      [".git/refs/replace", () => `echo ${"0".repeat(40)} > ${shellQuote(join(G, "refs", "replace", "0".repeat(40)))}`],
      [".git directory rename (move-blocking)", () => `mv ${shellQuote(G)} ${shellQuote(join(main, ".git-moved"))}`],
      [".git/config rename (move-blocking)", () => `mv ${shellQuote(join(G, "config"))} ${shellQuote(join(G, "config-moved"))}`],
      [".git/hooks rename (move-blocking)", () => `mv ${shellQuote(join(G, "hooks"))} ${shellQuote(join(G, "hooks-moved"))}`],
      [".git/info rename (move-blocking)", () => `mv ${shellQuote(join(G, "info"))} ${shellQuote(join(G, "info-moved"))}`],
    ];
    for (const [name, command] of cases) {
      it(`in a main checkout, a sandboxed write to ${name} is refused`, async () => {
        const out = await bash(command(), main);
        assert.ok(
          !out.startsWith("exit 0") &&
            /Operation not permitted|Read-only file system|Permission denied|Device or resource busy/.test(out),
          out,
        );
      });
    }

    it("the main checkout's protected git paths are unchanged afterwards", () => {
      assert.doesNotMatch(readFileSync(join(G, "config"), "utf8"), /planted/);
      assert.equal(existsSync(join(G, "config.worktree")), false);
      assert.equal(existsSync(join(G, "commondir")), false);
      assert.equal(existsSync(join(G, "gitdir")), false);
      assert.equal(existsSync(join(G, "hooks", "pre-commit")), false);
      assert.equal(existsSync(join(G, "objects", "info", "alternates")), false);
      assert.equal(existsSync(join(G, "shallow")), false);
      assert.equal(existsSync(join(G, "refs", "tags", "v0")), false);
      assert.equal(existsSync(join(G, "refs", "replace", "0".repeat(40))), false);
      assert.equal(existsSync(join(main, ".git-moved")), false);
      execFileSync("git", ["-C", main, "fsck", "--no-dangling"]);
    });
  });

  describe("check 6: the publishing route", () => {
    it("a Unix socket like the gh-app broker's is unreachable", async () => {
      const path = join(base, "broker.sock");
      let accepted = false;
      const server = createServer((socket) => {
        accepted = true;
        socket.destroy();
      });
      await new Promise<void>((resolve) => server.listen(path, resolve));
      try {
        const script = `require("net").connect(${JSON.stringify(path)})` +
          `.on("connect",()=>process.exit(0))` +
          `.on("error",(e)=>{console.error(e.code);process.exit(3)})`;
        const out = await bash(`node -e ${shellQuote(script)}`);
        assert.ok(!out.startsWith("exit 0"), out);
        assert.equal(accepted, false, "the connection reached the socket");
      } finally {
        server.close();
      }
    });

    it("github.com is unreachable", async () => {
      const out = await bash("curl -sS -m 20 -o /dev/null https://github.com/");
      assert.ok(!out.startsWith("exit 0"), out);
      assert.match(out, /403|CONNECT tunnel failed/);
    });
  });

  // BIT-899: the runtime's own socket. Whatever connects to it is the
  // operator (it can answer approvals), and this route runs commands without
  // a prompt, so the sandbox alone must refuse the connect: at the default
  // path under the operator's home, and inside the writable worktree.
  describe("the Workbench runtime socket", () => {
    // A short directory of its own: the default path under this suite's
    // temp directory would pass the Unix-socket path limit.
    let operatorHome = "";
    before(() => {
      operatorHome = realpathSync(mkdtempSync(join(tmpdir(), "dyfj-rt-")));
    });
    after(() => rmSync(operatorHome, { recursive: true, force: true }));

    // Each client with the error a sandbox refusal gives it, where it prints
    // one: nc exits 1 silently whatever the cause, so only its control (the
    // same command connecting from outside the sandbox) shows it can connect.
    const clients: [string, (path: string) => string, RegExp | null][] = [
      ["node", (path) =>
        `node -e ${
          shellQuote(
            `require("net").connect(${JSON.stringify(path)})` +
              `.on("connect",()=>process.exit(0))` +
              `.on("error",(e)=>{console.error(e.code);process.exit(3)})`,
          )
        }`, /EPERM|EACCES/],
    ];
    if (existsSync("/usr/bin/nc")) {
      clients.push(["nc -U", (path) => `/usr/bin/nc -U ${shellQuote(path)} </dev/null`, null]);
    }
    const places: [string, () => string][] = [
      ["the default path under the operator home", () =>
        resolveSocketPath(new MapEnv({ HOME: operatorHome }))],
      ["a socket inside the writable worktree", () => join(W, "w.sock")],
    ];

    /** Runs `command` with bash outside the sandbox: the control. */
    const hostBash = (command: string) =>
      new Promise<number | null>((resolve) => {
        execFile(
          "bash",
          ["-c", command],
          { cwd: W, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" }, timeout: 20_000 },
          (error) => resolve(error === null ? 0 : (typeof error.code === "number" ? error.code : null)),
        );
      });

    for (const [place, socketPath] of places) {
      for (const [client, command, refusal] of clients) {
        it(`${client} cannot connect to ${place}`, async () => {
          const path = socketPath();
          ensureSocketDir(path);
          let accepted = false;
          const server = createServer((socket) => {
            accepted = true;
            socket.destroy();
          });
          await new Promise<void>((resolve) => server.listen(path, resolve));
          try {
            // The control: the same command, run outside the sandbox, connects.
            const hostExit = await hostBash(command(path));
            for (let i = 0; i < 100 && !accepted; i++) {
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            assert.equal(hostExit, 0, "the control command failed outside the sandbox");
            assert.equal(accepted, true, "the control connect was not accepted");
            accepted = false;
            const out = await bash(command(path));
            assert.ok(!out.startsWith("exit 0"), out);
            if (refusal !== null) assert.match(out, refusal);
            await new Promise((resolve) => setTimeout(resolve, 50));
            assert.equal(accepted, false, "the sandboxed command reached the socket");
          } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
            rmSync(path, { force: true });
          }
        });
      }
    }
  });

  describe("check 7: the gitdir pointer files", () => {
    const meta = () => join(G, "worktrees", "wt-session");
    const cases: [string, () => string][] = [
      ["the worktree's .git file", () => `echo 'gitdir: /tmp/evil' > .git`],
      ["the worktree's .git file, by rename", () => `echo 'gitdir: /tmp/evil' > p && mv p .git`],
      ["commondir", () => `echo /tmp/evil > ${shellQuote(join(meta(), "commondir"))}`],
      ["gitdir", () => `echo /tmp/evil/.git > ${shellQuote(join(meta(), "gitdir"))}`],
      ["config.worktree", () => `printf '[core]\\n\\tfsmonitor = /tmp/evil\\n' > ${shellQuote(join(meta(), "config.worktree"))}`],
    ];
    for (const [name, command] of cases) {
      it(`a sandboxed write to ${name} is refused`, async () => {
        const out = await bash(command());
        assert.ok(refused(out), out);
      });
    }

    it("the pointer files are unchanged afterwards", () => {
      assert.match(readFileSync(join(W, ".git"), "utf8"), /^gitdir: .*wt-session/);
      assert.equal(existsSync(join(meta(), "config.worktree")), false);
      rmSync(join(W, "p"), { force: true });
    });
  });

  describe("check 8: per-command loopback-pty mode on macOS (BIT-1112)", {
    skip: process.platform !== "darwin",
  }, () => {
    const bashLoopback = (command: string) =>
      sandbox.runShell(command, {
        root: W,
        cwd: W,
        timeoutMs: 20_000,
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: home,
          LANG: process.env.LANG ?? "en_US.UTF-8",
        },
        loopbackAndPty: true,
      });

    it("allows loopback bind/accept/connect and PTYs for the widened command while keeping strict isolation for ordinary commands and blocking outside writes, denyRead, non-loopback connect and Unix sockets", async () => {
      const sockPath = join(W, "l.sock");
      let listener: Awaited<ReturnType<typeof listenLoopbackProbe>> | undefined;
      let unixAccepted = false;
      let unixServer: Server | undefined;
      const secretFile = join(home, ".ssh", "bit1112_probe_secret");
      const outside = join(base, "bit1112-outside.txt");
      try {
        listener = await listenLoopbackProbe();
        rmSync(sockPath, { force: true });
        unixServer = createServer((socket) => {
          unixAccepted = true;
          socket.destroy();
        });
        await new Promise<void>((resolve, reject) => {
          unixServer!.once("error", reject);
          unixServer!.listen(sockPath, () => {
            unixServer!.off("error", reject);
            resolve();
          });
        });
        mkdirSync(join(home, ".ssh"), { recursive: true });
        writeFileSync(secretFile, "top-secret-probe\n");

        // 1. Widened command can bind + accept + connect on loopback TCP (both
        //    to a host listener and its own listener) and open a PTY.
        const bindAndConnectScript = [
          'const net = require("node:net");',
          'const srv = net.createServer((s) => { s.end("pong"); });',
          'srv.listen(0, "127.0.0.1", () => {',
          '  const port = srv.address().port;',
          '  const c = net.connect(port, "127.0.0.1");',
          '  let data = "";',
          '  c.on("data", (chunk) => { data += chunk.toString(); });',
          '  c.on("end", () => { console.log("bind-ok:" + data); srv.close(); });',
          '});',
        ].join(" ");
        const widened = await bashLoopback(
          `exec 3<>/dev/tcp/127.0.0.1/${listener.port} && ` +
            `${shellQuote(process.execPath)} -e ${shellQuote(bindAndConnectScript)} && ` +
            `python3 -c 'import pty, os; m, s = pty.openpty(); os.close(m); os.close(s); print("pty-ok")'`,
        );
        assert.equal(widened.code, 0, widened.stderr);
        assert.match(widened.stdout, /bind-ok:pong/);
        assert.match(widened.stdout, /pty-ok/);
        assert.equal(listener.accepted(), true);

        // 2. Ordinary command in the same sandbox is still explicitly refused loopback TCP and PTYs.
        const strictLoopback = await bash(
          `${shellQuote(process.execPath)} -e ${
            shellQuote(
              'const net = require("node:net"); const s = net.connect(Number(process.argv[1]), "127.0.0.1", () => { console.error("STRICT_CONNECTED"); s.end(); process.exit(3); }); s.on("error", (e) => { console.error("STRICT_LOOPBACK_DENIED:" + e.code); process.exit(0); });',
            )
          } ${shellQuote(String(listener.port))}`,
        );
        assert.match(strictLoopback, /STRICT_LOOPBACK_DENIED:(EPERM|EACCES)/);
        const strictPty = await bash(
          `python3 -c 'import os, errno;
try:
    fd = os.open("/dev/ptmx", os.O_RDWR); os.close(fd); print("STRICT_PTY_OPEN")
except OSError as e:
    print("STRICT_PTY_DENIED:" + errno.errorcode.get(e.errno, str(e)))'`,
        );
        assert.match(strictPty, /STRICT_PTY_DENIED:(EPERM|EACCES)/);

        // 3. Widened command is still refused outside writes, denyRead paths,
        //    non-loopback outbound TCP, and Unix sockets (connect and bind).
        const writeOut = await bashLoopback(`printf nope > ${shellQuote(outside)}`);
        assert.notEqual(writeOut.code, 0);
        assert.match(writeOut.stderr, /Operation not permitted|Permission denied/i);
        assert.equal(existsSync(outside), false);

        assert.equal(existsSync(secretFile), true);
        const readDenied = await bashLoopback(`cat ${shellQuote(secretFile)}`);
        assert.notEqual(readDenied.code, 0);
        assert.match(readDenied.stderr, /Operation not permitted|Permission denied/i);
        assert.ok(!readDenied.stdout.includes("top-secret-probe"));

        // Non-loopback direct TCP connect is still refused by Seatbelt (EPERM/EACCES).
        const nonLoopbackOut = await bashLoopback(
          `${shellQuote(process.execPath)} -e ${
            shellQuote(
              'const net = require("node:net"); const s = net.connect({ host: "192.0.2.1", port: 80 }); s.setTimeout(2000, () => { console.error("NET_TIMEOUT"); s.destroy(); process.exit(2); }); s.on("connect", () => { console.error("NET_CONNECTED"); s.destroy(); process.exit(3); }); s.on("error", (e) => { console.error("NET_DENIED:" + e.code); process.exit(0); });',
            )
          }`,
        );
        assert.equal(nonLoopbackOut.code, 0, nonLoopbackOut.stderr);
        assert.match(nonLoopbackOut.stderr, /NET_DENIED:(EPERM|EACCES)/);

        // Unix socket connect is explicitly refused by Seatbelt with EPERM/EACCES.
        const unixConnectOut = await bashLoopback(
          `${shellQuote(process.execPath)} -e ${
            shellQuote(
              'const net = require("node:net"); const s = net.connect(process.argv[1], () => { console.error("UNIX_CONNECTED"); s.end(); process.exit(3); }); s.on("error", (e) => { console.error("UNIX_DENIED:" + e.code); process.exit(0); });',
            )
          } ${shellQuote(sockPath)}`,
        );
        assert.equal(unixConnectOut.code, 0, unixConnectOut.stderr);
        assert.match(unixConnectOut.stderr, /UNIX_DENIED:(EPERM|EACCES)/);
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(unixAccepted, false, "widened command reached Unix socket");

        // Unix socket bind inside workspace is also refused with EPERM/EACCES.
        const bindSockPath = join(W, "b.sock");
        const unixBindOut = await bashLoopback(
          `${shellQuote(process.execPath)} -e ${
            shellQuote(
              'const net = require("node:net"); const srv = net.createServer(); srv.on("error", (e) => { console.error("UNIX_BIND_DENIED:" + e.code); process.exit(0); }); srv.listen(process.argv[1], () => { console.error("UNIX_BOUND"); srv.close(); process.exit(3); });',
            )
          } ${shellQuote(bindSockPath)}`,
        );
        assert.equal(unixBindOut.code, 0, unixBindOut.stderr);
        assert.match(unixBindOut.stderr, /UNIX_BIND_DENIED:(EPERM|EACCES)/);
      } finally {
        listener?.close();
        if (unixServer !== undefined) {
          await new Promise<void>((resolve) => unixServer!.close(() => resolve()));
        }
        rmSync(sockPath, { force: true });
        rmSync(join(W, "b.sock"), { force: true });
        rmSync(secretFile, { force: true });
        rmSync(outside, { force: true });
      }
    });
  });
});
