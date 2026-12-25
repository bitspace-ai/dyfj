import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { MapEnv } from "../../../testing/fakes/map-env.ts";
import type { ApprovalEnvelope } from "../../config/approval-envelope.ts";
import type { CommandCall, ContainmentVerdict } from "../definition.ts";
import { buildToolCatalog } from "../catalog.ts";
import { createCommandRegistry } from "../registry.ts";
import { invokeCommand } from "../invoke.ts";
import { SessionGrantStore } from "../../engine/session-grants.ts";
import { RootAnchors } from "./root-anchors.ts";
import { evaluateCommandPolicy } from "../policy.ts";
import { redactToolCall } from "../redaction.ts";
import type { CommandSandbox } from "./srt-sandbox.ts";
import {
  type BashResult,
  type BashRunner,
  bashApproval,
  buildSafeBashEnv,
  defineBash,
  executeBash,
  resolveBashTimeoutMs,
} from "./exec.ts";

// A canned runner so these tests never spawn a real process.
const cannedRunner = (
  stdout: string,
  stderr = "",
  code = 0,
  extra: { signal?: string | null; timedOut?: boolean } = {},
): BashRunner =>
() =>
  Promise.resolve({
    code,
    signal: extra.signal ?? null,
    stdout,
    stderr,
    timedOut: extra.timedOut ?? false,
  });

describe("executeBash", () => {
  it("returns exit status and stdout on success", async () => {
    const out = await executeBash("/work", "echo hi", {
      runner: cannedRunner("hi\n"),
    });
    assert.strictEqual(out, "exit 0\nhi");
  });

  it("captures a non-zero exit and stderr", async () => {
    const out = await executeBash("/work", "false", {
      runner: cannedRunner("", "boom\n", 1),
    });
    assert.ok(
      out.includes("exit 1"),
      `expected ${JSON.stringify(out)} to include "exit 1"`,
    );
    assert.ok(
      out.includes("boom"),
      `expected ${JSON.stringify(out)} to include "boom"`,
    );
  });

  it("combines stdout and stderr", async () => {
    const out = await executeBash("/work", "x", {
      runner: cannedRunner("out\n", "err\n"),
    });
    assert.ok(
      out.includes("out"),
      `expected ${JSON.stringify(out)} to include "out"`,
    );
    assert.ok(
      out.includes("err"),
      `expected ${JSON.stringify(out)} to include "err"`,
    );
  });

  it("rejects an empty command without invoking the runner", async () => {
    let ran = false;
    const runner: BashRunner = () => {
      ran = true;
      return Promise.resolve({
        code: 0,
        signal: null,
        stdout: "",
        stderr: "",
        timedOut: false,
      });
    };
    assert.strictEqual(
      await executeBash("/work", "   ", { runner }),
      "error: empty command",
    );
    assert.strictEqual(ran, false);
  });

  it("reports a timeout", async () => {
    const out = await executeBash("/work", "sleep 999", {
      timeoutMs: 50,
      runner: cannedRunner("", "", 137, { timedOut: true }),
    });
    assert.match(out, /timed out after 50ms/);
  });

  describe("timeout status line", () => {
    const timedOut =
      (termination: BashResult["termination"]): BashRunner => () =>
        Promise.resolve({
          code: 143,
          signal: null,
          stdout: "partial\n",
          stderr: "",
          timedOut: true,
          termination,
        });
    const run = (termination: BashResult["termination"]) =>
      executeBash("/work", "x", {
        timeoutMs: 50,
        runner: timedOut(termination),
      });

    it("a stopped group reads as a clean kill with output up to the deadline", async () => {
      assert.strictEqual(
        await run({ group: "stopped", exited: true, outputClosed: true }),
        "timed out after 50ms (killed; output shown up to the deadline)\npartial",
      );
    });

    it("a group member that outlived SIGKILL is reported", async () => {
      assert.ok(
        (await run({ group: "survived", exited: true, outputClosed: true }))
          .includes("a process in its group was still running after SIGKILL"),
        `expected await run({ group: "survived", exited: true, outputClosed: true }) to include "a process in its group was still running after SIGKILL"`,
      );
    });

    it("a group that could not be signalled says descendants may survive", async () => {
      assert.ok(
        (await run({ group: "unavailable", exited: true, outputClosed: true }))
          .includes(
            "its process group could not be signalled, so descendants may survive",
          ),
        `expected await run({ group: "unavailable", exited: true, outputClosed: true }) to include "its process group could not be signalled, so descendants may survive"`,
      );
    });

    it("a command still present after SIGKILL is reported with its exit status unavailable", async () => {
      assert.ok(
        (await run({ group: "survived", exited: false, outputClosed: false }))
          .includes(
            "the command itself had not exited after SIGKILL, so its exit status is unavailable",
          ),
        `expected await run({ group: "survived", exited: false, outputClosed: false }) to include "the command itself had not exited after SIGKILL, so its exit status is unavailable"`,
      );
    });

    it("output held open after an emptied group points outside the group", async () => {
      assert.ok(
        (await run({ group: "stopped", exited: true, outputClosed: false }))
          .includes(
            "a process outside its group held the output open and may still be running",
          ),
        `expected await run({ group: "stopped", exited: true, outputClosed: false }) to include "a process outside its group held the output open and may still be running"`,
      );
    });

    it("output held open after a survivor or an unsignallable group does not infer where the holder is", async () => {
      for (const group of ["survived", "unavailable"] as const) {
        const out = await run({ group, exited: true, outputClosed: false });
        assert.ok(
          out.includes(
            "the output was still held open after the stop, so a process may still be running",
          ),
          `expected ${
            JSON.stringify(out)
          } to include "the output was still held open after the stop, so a process may still be running"`,
        );
        assert.ok(!out.includes("outside its group"));
      }
    });
  });

  it("truncates output past the byte cap", async () => {
    const out = await executeBash("/work", "yes", {
      maxBytes: 10,
      runner: cannedRunner("0123456789ABCDEF"),
    });
    assert.ok(
      out.includes("[truncated at 10 characters]"),
      `expected ${
        JSON.stringify(out)
      } to include "[truncated at 10 characters]"`,
    );
  });

  it("surfaces a runner failure as an error result (never throws)", async () => {
    const runner: BashRunner = () => Promise.reject(new Error("spawn EACCES"));
    assert.match(
      await executeBash("/work", "x", { runner }),
      /^error: cannot run command: spawn EACCES/,
    );
  });
});

describe("buildSafeBashEnv", () => {
  const SAFE = new Set([
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TERM",
    "TZ",
    "TMPDIR",
  ]);

  it("forwards only non-secret keys and never the projected secrets", () => {
    // Secrets present in the parent env must NOT be forwarded to bash
    // (CWE-532). The env is injected, so the test never touches the process env.
    const env = buildSafeBashEnv(
      new MapEnv({
        PATH: "/usr/bin:/bin",
        TERM: "dumb",
        ANTHROPIC_API_KEY: "fixture-should-not-leak",
        DOLT_PASSWORD: "test-should-not-leak",
        DYFJ_MEMORY_MCP_TOKEN: "bearer-should-not-leak",
      }),
    );
    for (const key of Object.keys(env)) {
      assert.strictEqual(SAFE.has(key), true);
    }
    assert.ok(!Object.hasOwn(env, "ANTHROPIC_API_KEY"));
    assert.ok(!Object.hasOwn(env, "DOLT_PASSWORD"));
    assert.ok(!Object.hasOwn(env, "DYFJ_MEMORY_MCP_TOKEN"));
    // PATH must be forwarded so commands still resolve.
    assert.notStrictEqual(env.PATH, undefined);
    assert.deepStrictEqual(env, { PATH: "/usr/bin:/bin", TERM: "dumb" });
  });
});

function call(
  args: Record<string, unknown>,
  overrides: Partial<CommandCall> = {},
): CommandCall {
  return {
    commandId: "bash",
    callId: "call-123",
    caller: { principalId: "operator", principalType: "human" },
    arguments: args,
    ...overrides,
  };
}

describe("operator permission profile", () => {
  it("the real bash command always asks under the operator profile", () => {
    const bash = defineBash("/work");
    const policy = evaluateCommandPolicy(
      bash,
      call({ command: "ls" }, { commandId: "bash" }),
      { permissionLevel: "operator", loopback: true },
    );
    assert.strictEqual(policy.decision, "ask");
  });
});

describe("buildCommandToolCallEventPayload", () => {
  it("the real bash command marks its result for redaction", () => {
    const registry = buildToolCatalog({ rootAnchors: new RootAnchors() }, {
      workspaceRoot: "/work",
    });
    assert.strictEqual(registry.lookup("bash")!.redactResult, true);
  });
});

// The per-call timeout (`timeoutSec`): resolution, the ceiling, where an
// out-of-range value is refused, what the operator is shown, and what the
// durable event records.
describe("bash timeoutSec", () => {
  const context = { authzBasis: "policy:allow:operator-approved" };
  const operator = { permissionLevel: "operator", loopback: true } as const;

  it("an absent timeout keeps the 120 s default", () => {
    assert.deepStrictEqual(resolveBashTimeoutMs(undefined), {
      timeoutMs: 120_000,
    });
  });

  it("a requested timeout is taken in whole seconds, up to the ceiling", () => {
    assert.deepStrictEqual(resolveBashTimeoutMs(300), { timeoutMs: 300_000 });
    assert.deepStrictEqual(resolveBashTimeoutMs(600), { timeoutMs: 600_000 });
    assert.deepStrictEqual(resolveBashTimeoutMs(1), { timeoutMs: 1_000 });
  });

  it("a value above the ceiling is refused with a message naming 600 s, not clamped", () => {
    const resolved = resolveBashTimeoutMs(601);
    assert.ok("error" in resolved, "601 must not resolve to a timeout");
    assert.ok(
      resolved.error.includes("600 s"),
      `expected resolved.error to include "600 s"`,
    );
  });

  it("zero, negative and fractional values are refused", () => {
    for (const value of [0, -1, 1.5, Number.NaN, "300", null]) {
      assert.ok(
        "error" in resolveBashTimeoutMs(value),
        `${String(value)} must be refused`,
      );
    }
  });

  it("the executor hands the resolved timeout to the runner", async () => {
    const seen: number[] = [];
    const runner: BashRunner = (_command, _cwd, timeoutMs) => {
      seen.push(timeoutMs);
      return Promise.resolve({
        code: 0,
        signal: null,
        stdout: "ok\n",
        stderr: "",
        timedOut: false,
      });
    };
    const bash = defineBash("/work", { runner });
    assert.strictEqual(
      await bash.executor(
        call({ command: "echo ok", timeoutSec: 300 }),
        context,
      ),
      "exit 0\nok",
    );
    await bash.executor(call({ command: "echo ok" }), context);
    assert.deepStrictEqual(seen, [300_000, 120_000]);
  });

  it("policy refuses a timeout above the ceiling before any approval, naming the ceiling", () => {
    const policy = evaluateCommandPolicy(
      defineBash("/work"),
      call({ command: "npm test", timeoutSec: 601 }),
      operator,
    );
    assert.strictEqual(policy.decision, "deny");
    assert.strictEqual(policy.authzBasis, "policy:deny:invalid-arguments");
    assert.ok(
      (policy.reason ?? "").includes("timeoutSec must be at most 600"),
      `expected policy.reason ?? "" to include "timeoutSec must be at most 600"`,
    );
    // The corrective feedback shows the model the accepted range.
    assert.ok(
      (policy.reason ?? "").includes(
        '"timeoutSec": integer (optional, 1 to 600)',
      ),
      `expected policy.reason ?? "" to include '"timeoutSec": integer (optional, 1 to 600)'`,
    );
  });

  it("policy refuses zero, negative and fractional timeouts", () => {
    for (const timeoutSec of [0, -5, 1.5, "300"]) {
      const policy = evaluateCommandPolicy(
        defineBash("/work"),
        call({ command: "ls", timeoutSec }),
        operator,
      );
      assert.strictEqual(
        policy.decision,
        "deny",
        `${String(timeoutSec)} must be denied`,
      );
      assert.strictEqual(policy.authzBasis, "policy:deny:invalid-arguments");
    }
  });

  it("the executor refuses a timeout above the ceiling without running anything", async () => {
    let ran = false;
    const runner: BashRunner = () => {
      ran = true;
      return Promise.resolve({
        code: 0,
        signal: null,
        stdout: "",
        stderr: "",
        timedOut: false,
      });
    };
    const out = await defineBash("/work", { runner }).executor(
      call({ command: "echo", timeoutSec: 601 }),
      context,
    );
    assert.match(out, /^error: /);
    assert.ok(
      out.includes("600 s"),
      `expected ${JSON.stringify(out)} to include "600 s"`,
    );
    assert.strictEqual(ran, false);
  });

  it("the approval title shows the effective timeout", () => {
    const bash = defineBash("/work");
    assert.strictEqual(
      bash.approvalTitle!(call({ command: "npm test", timeoutSec: 300 })),
      "Run Bash Command (timeout 300 s)",
    );
    assert.strictEqual(
      bash.approvalTitle!(call({ command: "ls" })),
      "Run Bash Command (timeout 120 s)",
    );
    // The listed title stays stable; only the approval prompt varies.
    assert.strictEqual(bash.title, "Run Bash Command");
  });

  it("the description states the default and the ceiling", () => {
    const bash = defineBash("/work");
    assert.ok(
      bash.description.includes("120 s"),
      `expected bash.description to include "120 s"`,
    );
    assert.ok(
      bash.description.includes("600 s"),
      `expected bash.description to include "600 s"`,
    );
    const property = bash.inputSchema.properties!.timeoutSec;
    assert.deepStrictEqual(
      {
        type: property.type,
        minimum: property.minimum,
        maximum: property.maximum,
      },
      { type: "integer", minimum: 1, maximum: 600 },
    );
    assert.ok(
      (property.description ?? "").includes("600"),
      `expected property.description ?? "" to include "600"`,
    );
  });

  it("the timeout is recorded on the durable tool_call event like any other argument", () => {
    const bash = defineBash("/work");
    const redacted = redactToolCall(
      bash,
      call({ command: "npm test", timeoutSec: 300 }),
      {
        decision: "allow",
        authzBasis: "policy:allow:operator-approved",
        isError: false,
        result: "exit 0",
      },
    );
    assert.deepStrictEqual(redacted.arguments, {
      command: "npm test",
      timeoutSec: 300,
    });
    assert.strictEqual(redacted.result, "[redacted]");
  });
});

// BIT-796: on the executor route the schema caps timeoutSec at the 120 s
// default; a lower envelope limit is the policy's to enforce.
describe("contained bash deadline", () => {
  const env = new MapEnv({ DYFJ_EXECUTOR_SOCKET: "/run/dyfj-exec/exec.sock" });
  const contained = defineBash("/work", { env });
  const native = defineBash("/work");
  const schemaMax = (bash: typeof contained) =>
    (bash.inputSchema.properties?.timeoutSec as { maximum?: number }).maximum;

  it("caps timeoutSec at the 120 s default in the schema, natively at 600 s", () => {
    assert.strictEqual(schemaMax(contained), 120);
    assert.strictEqual(schemaMax(native), 600);
  });

  it("refuses a longer timeoutSec as an invalid argument, not an ask", () => {
    const policy = evaluateCommandPolicy(
      contained,
      call({ command: "npm test", timeoutSec: 600 }, { commandId: "bash" }),
      { permissionLevel: "strict", loopback: true },
    );
    assert.strictEqual(policy.decision, "deny");
    assert.strictEqual(policy.authzBasis, "policy:deny:invalid-arguments");
  });

  it("the executor refuses it too, naming the 120 s ceiling", async () => {
    const result = await contained.executor(
      call({ command: "true", timeoutSec: 121 }, { commandId: "bash" }),
      { authzBasis: "policy:allow:operator-approved" },
    );
    assert.match(result, /^error: timeoutSec must be at most 120 s/);
  });

  it("the contained description does not invite a longer deadline for a test run", () => {
    assert.ok(!contained.description.includes("a command needs longer"));
    assert.match(contained.description, /omit timeoutSec unless you want a command stopped sooner/);
    assert.match(native.description, /a command needs longer \(a full test run, for example\)/);
  });
});


// The approval clause the tool's description states (`bashApproval`) must
// match what `tools/policy.ts` actually decides, per route. Every exemption is
// loopback-only, so off the local socket each route asks: no clause may state
// its exemption unconditionally, and the read-only clause may not claim the
// exemption under a posture that does not grant it.
describe("bashApproval states the policy's qualifications per route", () => {
  let base = "";
  before(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "exec-approval-")));
  });
  after(() => rmSync(base, { recursive: true }));

  const sandbox = (): CommandSandbox => ({
    status: { state: "on", backend: "srt 0.0.83" },
    policy: () => Promise.reject(new Error("not used")),
    runShell: () => Promise.reject(new Error("not used")),
    runArgv: () => Promise.reject(new Error("not used")),
  });
  const ENVELOPE: ApprovalEnvelope = {
    route: "linux-isolated",
    policyDigest: `sha256:${"a".repeat(64)}`,
    run: "run-01",
    instance: "cd".repeat(16),
    writable: ["workspace", "scratch"],
    commandTimeoutMs: 120_000,
    expiresAt: "2026-12-31T23:59:59.000Z",
  };
  const GRANTED: ContainmentVerdict = {
    status: "attested",
    envelope: ENVELOPE,
    granted: true,
  };
  const routeFor = (route: "native" | "sandboxed" | "contained") =>
    route === "native"
      ? defineBash(base, { env: new MapEnv({}) })
      : route === "sandboxed"
      ? defineBash(base, { env: new MapEnv({}), sandbox: sandbox() })
      : defineBash(base, {
        env: new MapEnv({ DYFJ_EXECUTOR_SOCKET: "/run/dyfj-exec/exec.sock" }),
        dialExecutor: () => Promise.reject(new Error("not used")),
      });

  it("the native clause qualifies the read-only exemption as operator posture on the local socket", () => {
    assert.match(
      bashApproval("native"),
      /read-only commands \(.*\) under the operator posture on the local socket/,
    );
    // Native: the allowlist allows under the operator posture on loopback only;
    // strict posture, or a headless turn, asks even for `ls`.
    for (
      const [posture, expected] of [
        [{ permissionLevel: "operator", loopback: true }, "allow"],
        [{ permissionLevel: "strict", loopback: true }, "ask"],
        [{ permissionLevel: "operator", loopback: false }, "ask"],
      ] as const
    ) {
      const decision = evaluateCommandPolicy(
        routeFor("native"),
        call({ command: "ls" }),
        posture,
      );
      assert.strictEqual(
        decision.decision,
        expected,
        `native ls must be ${expected} for ${JSON.stringify(posture)}`,
      );
    }
  });

  it("the sandboxed clause qualifies the exemption as operator posture on the local socket", () => {
    assert.match(
      bashApproval("sandboxed"),
      /without a prompt under the operator posture on the local socket/,
    );
    for (
      const [posture, expected] of [
        [{ permissionLevel: "operator", loopback: true }, "allow"],
        [{ permissionLevel: "strict", loopback: true }, "ask"],
        [{ permissionLevel: "operator", loopback: false }, "ask"],
      ] as const
    ) {
      const decision = evaluateCommandPolicy(
        routeFor("sandboxed"),
        call({ command: "npm test" }),
        { ...posture, containment: { status: "sandboxed", backend: "srt 0.0.83" } },
      );
      assert.strictEqual(
        decision.decision,
        expected,
        `sandboxed must be ${expected} for ${JSON.stringify(posture)}`,
      );
    }
  });

  it("the contained clause qualifies the attested-envelope exemption as on the local socket", () => {
    assert.match(
      bashApproval("contained"),
      /unless on the local socket the operator granted the isolated executor's attested envelope/,
    );
    // Contained: a granted, attested envelope allows on the local socket
    // whatever the posture, and off the local socket it asks anyway.
    for (
      const [posture, expected] of [
        [{ permissionLevel: "operator", loopback: true }, "allow"],
        [{ permissionLevel: "strict", loopback: true }, "allow"],
        [{ permissionLevel: "operator", loopback: false }, "ask"],
      ] as const
    ) {
      const decision = evaluateCommandPolicy(
        routeFor("contained"),
        call({ command: "true" }),
        { ...posture, containment: GRANTED },
      );
      assert.strictEqual(
        decision.decision,
        expected,
        `contained must be ${expected} for ${JSON.stringify(posture)}`,
      );
    }
  });

  it("no clause claims a prompt the route does not require", () => {
    for (const route of ["native", "sandboxed", "contained"] as const) {
      assert.ok(
        !/always (?:asks|prompts)/i.test(bashApproval(route)),
        `expected bashApproval("${route}") not to claim a prompt is always asked`,
      );
    }
  });
});

describe("bash sandbox: loopback-pty session capability grant (BIT-1112)", () => {
  const mkSandbox = (supportsLoopbackPty = true) => {
    const runs: Array<{ command: string; loopbackAndPty?: boolean }> = [];
    const sandbox: CommandSandbox = {
      status: { state: "on", backend: "srt 0.0.83" },
      supportsLoopbackPty,
      policy: () => Promise.reject(new Error("unused")),
      runShell: (command, run) => {
        runs.push({ command, loopbackAndPty: run.loopbackAndPty });
        return Promise.resolve({
          code: 0,
          signal: null,
          stdout: `ran:${command}`,
          stderr: "",
          timedOut: false,
        });
      },
      runArgv: () => Promise.reject(new Error("unused")),
    };
    return { sandbox, runs };
  };

  it("asks once with grantable session capability, covers different commands after session approval, isolates sessions, and keeps unsandboxed prompting every time", async () => {
    const root = mkdtempSync(join(tmpdir(), "dyfj-bit1112-exec-"));
    try {
      const { sandbox, runs } = mkSandbox();
      const registry = createCommandRegistry();
      registry.register(defineBash(root, { sandbox, env: new MapEnv({ PATH: "/usr/bin:/bin" }) }));
      const grants = new SessionGrantStore();
      const sessionA = grants.for("session-a");
      const sessionB = grants.for("session-b");

      const prompts: Array<{ title: string; grantable?: boolean; grantDescription?: string }> = [];
      const first = await invokeCommand<string>(
        registry,
        call({
          command: "cargo test t23_",
          sandbox: "loopback-pty",
          reason: "needs loopback TCP and PTY",
        }),
        (req) => {
          prompts.push({
            title: req.title,
            grantable: req.grantable,
            grantDescription: req.grantDescription,
          });
          return Promise.resolve({
            decision: "approve",
            scope: "session",
            grantDescriptionDisplayed: true,
          });
        },
        { permissionLevel: "operator", loopback: true, sessionGrants: sessionA },
      );
      assert.equal(first.isError, false);
      assert.equal(first.authzBasis, "policy:allow:operator-approved-session-grant");
      assert.equal(prompts.length, 1);
      assert.match(prompts[0].title, /IN SANDBOX WITH LOOPBACK \+ PTY/);
      assert.equal(prompts[0].grantable, true);
      assert.match(prompts[0].grantDescription ?? "", /sandboxed loopback \+ PTY/);
      assert.deepEqual(runs, [{ command: "cargo test t23_", loopbackAndPty: true }]);

      // Different command, timeoutSec, and no reason: covered by the session grant.
      const second = await invokeCommand<string>(
        registry,
        call({
          command: "tmux new-session -d -s ws",
          sandbox: "loopback-pty",
          timeoutSec: 300,
        }),
        () => Promise.reject(new Error("should not prompt again in session A")),
        { permissionLevel: "operator", loopback: true, sessionGrants: sessionA },
      );
      assert.equal(second.isError, false);
      assert.equal(second.authzBasis, "policy:allow:session-grant");
      assert.deepEqual(runs[1], {
        command: "tmux new-session -d -s ws",
        loopbackAndPty: true,
      });

      // Ordinary sandboxed bash still runs without loopbackAndPty.
      const ordinary = await invokeCommand<string>(
        registry,
        call({ command: "cargo build" }),
        () => Promise.reject(new Error("ordinary sandboxed bash should auto-allow")),
        { permissionLevel: "operator", loopback: true, sessionGrants: sessionA },
      );
      assert.equal(ordinary.isError, false);
      assert.equal(ordinary.authzBasis, "policy:allow:sandboxed");
      assert.deepEqual(runs[2], { command: "cargo build", loopbackAndPty: undefined });

      // Unsandboxed bash still prompts each time and is NOT grantable even after
      // loopback-pty grant or after a prior unsandboxed approval.
      let unsandboxedPrompts = 0;
      for (const attempt of [1, 2]) {
        const unsandboxedResult = await invokeCommand<string>(
          registry,
          call({ command: "echo hi", unsandboxed: true, reason: "escape test" }),
          (req) => {
            unsandboxedPrompts += 1;
            assert.equal(req.grantable, undefined);
            return Promise.resolve(
              attempt === 1
                ? { decision: "approve", scope: "session" }
                : { decision: "deny", reason: "nope" },
            );
          },
          { permissionLevel: "operator", loopback: true, sessionGrants: sessionA },
        );
        assert.equal(unsandboxedResult.decision, attempt === 1 ? "allow" : "deny");
      }
      assert.equal(unsandboxedPrompts, 2);

      // A fresh session starts without the grant and asks again.
      let sessionBPrompted = false;
      const otherSession = await invokeCommand<string>(
        registry,
        call({ command: "cargo test", sandbox: "loopback-pty" }),
        () => {
          sessionBPrompted = true;
          return Promise.resolve({ decision: "deny", reason: "declined" });
        },
        { permissionLevel: "operator", loopback: true, sessionGrants: sessionB },
      );
      assert.equal(sessionBPrompted, true);
      assert.equal(otherSession.decision, "deny");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("denies sandbox: loopback-pty when combined with unsandboxed, headless, or with sandbox unattested", () => {
    const root = mkdtempSync(join(tmpdir(), "dyfj-bit1112-policy-"));
    try {
      const { sandbox } = mkSandbox();
      const cmd = defineBash(root, { sandbox, env: new MapEnv({ PATH: "/usr/bin:/bin" }) });
      const attested: ContainmentVerdict = { status: "sandboxed", backend: "srt 0.0.83" };

      const conflict = evaluateCommandPolicy(
        cmd,
        call({ command: "cargo test", sandbox: "loopback-pty", unsandboxed: true, reason: "both" }),
        { permissionLevel: "operator", loopback: true, containment: attested },
      );
      assert.equal(conflict.decision, "deny");
      assert.equal(conflict.authzBasis, "policy:deny:sandbox-conflict");

      const headless = evaluateCommandPolicy(
        cmd,
        call({ command: "cargo test", sandbox: "loopback-pty" }),
        { permissionLevel: "operator", loopback: false, containment: attested },
      );
      assert.equal(headless.decision, "deny");
      assert.equal(headless.authzBasis, "policy:deny:sandbox-capability-headless");

      const unattested = evaluateCommandPolicy(
        cmd,
        call({ command: "cargo test", sandbox: "loopback-pty" }),
        {
          permissionLevel: "operator",
          loopback: true,
          containment: { status: "unattested", reason: "sandbox off" },
        },
      );
      assert.equal(unattested.decision, "deny");
      assert.equal(unattested.authzBasis, "policy:deny:sandbox-capability-unavailable");

      // Non-macOS / unsupported backend omits sandbox from schema/description and
      // refuses sandbox: loopback-pty at argument validation before prompting.
      const { sandbox: unsupportedSandbox } = mkSandbox(false);
      const unsupportedCmd = defineBash(root, {
        sandbox: unsupportedSandbox,
        env: new MapEnv({ PATH: "/usr/bin:/bin" }),
      });
      assert.equal(unsupportedCmd.inputSchema.properties?.sandbox, undefined);
      assert.ok(!unsupportedCmd.description.includes("loopback-pty"));
      const unsupported = evaluateCommandPolicy(
        unsupportedCmd,
        call({ command: "cargo test", sandbox: "loopback-pty" }),
        { permissionLevel: "operator", loopback: true, containment: attested },
      );
      assert.equal(unsupported.decision, "deny");
      assert.equal(unsupported.authzBasis, "policy:deny:invalid-arguments");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps strict posture exact-command scoped (reuses exact match, prompts on different command)", async () => {
    const root = mkdtempSync(join(tmpdir(), "dyfj-bit1112-strict-"));
    try {
      const { sandbox, runs } = mkSandbox();
      const registry = createCommandRegistry();
      registry.register(defineBash(root, { sandbox, env: new MapEnv({ PATH: "/usr/bin:/bin" }) }));
      const grants = new SessionGrantStore();
      const session = grants.for("strict-session");

      const prompts: Array<{ grantable?: boolean; grantDescription?: string }> = [];
      const first = await invokeCommand<string>(
        registry,
        call({ command: "cargo test t1", sandbox: "loopback-pty" }),
        (req) => {
          prompts.push({ grantable: req.grantable, grantDescription: req.grantDescription });
          return Promise.resolve({ decision: "approve", scope: "session" });
        },
        { permissionLevel: "strict", loopback: true, sessionGrants: session },
      );
      assert.equal(first.decision, "allow");
      assert.equal(prompts.length, 1);
      assert.equal(prompts[0].grantable, true);
      assert.equal(prompts[0].grantDescription, undefined);

      // Re-running the exact same command reuses the strict session grant.
      const repeat = await invokeCommand<string>(
        registry,
        call({ command: "cargo test t1", sandbox: "loopback-pty" }),
        () => {
          prompts.push({});
          return Promise.resolve({ decision: "deny", reason: "unexpected prompt" });
        },
        { permissionLevel: "strict", loopback: true, sessionGrants: session },
      );
      assert.equal(repeat.decision, "allow");
      assert.equal(prompts.length, 1);

      // A different command under strict posture must still prompt.
      const second = await invokeCommand<string>(
        registry,
        call({ command: "cargo test t2", sandbox: "loopback-pty" }),
        (req) => {
          prompts.push({ grantable: req.grantable, grantDescription: req.grantDescription });
          return Promise.resolve({ decision: "deny", reason: "must prompt under strict" });
        },
        { permissionLevel: "strict", loopback: true, sessionGrants: session },
      );
      assert.equal(second.decision, "deny");
      assert.equal(prompts.length, 2);
      assert.equal(runs.length, 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses to store a capability-wide grant from a legacy client response without grantDescriptionDisplayed", async () => {
    const root = mkdtempSync(join(tmpdir(), "dyfj-bit1112-legacy-"));
    try {
      const { sandbox, runs } = mkSandbox();
      const registry = createCommandRegistry();
      registry.register(defineBash(root, { sandbox, env: new MapEnv({ PATH: "/usr/bin:/bin" }) }));
      const grants = new SessionGrantStore();
      const session = grants.for("legacy-session");

      let promptCount = 0;
      const first = await invokeCommand<string>(
        registry,
        call({ command: "cargo test legacy_1", sandbox: "loopback-pty" }),
        (req) => {
          promptCount += 1;
          assert.equal(req.grantable, true);
          assert.match(req.grantDescription ?? "", /sandboxed loopback \+ PTY/);
          // Simulate an older REPL that ignored grantDescription and sent only scope: "session".
          return Promise.resolve({ decision: "approve", scope: "session" });
        },
        { permissionLevel: "operator", loopback: true, sessionGrants: session },
      );
      assert.equal(first.decision, "allow");
      assert.equal(first.authzBasis, "policy:allow:operator-approved");
      assert.equal(promptCount, 1);

      // A different command must still prompt because the legacy client did not
      // confirm displaying the broader capability-wide grant scope.
      const second = await invokeCommand<string>(
        registry,
        call({ command: "cargo test legacy_2", sandbox: "loopback-pty" }),
        () => {
          promptCount += 1;
          return Promise.resolve({ decision: "deny", reason: "must prompt for legacy client" });
        },
        { permissionLevel: "operator", loopback: true, sessionGrants: session },
      );
      assert.equal(second.decision, "deny");
      assert.equal(promptCount, 2);
      assert.equal(runs.length, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
