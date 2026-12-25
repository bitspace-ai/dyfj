import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fakeIo } from "../../testing/fakes/fake-io.ts";
import { BudgetCeilingDeclinedError } from "../budget/mod.ts";
import { promptMidTurnApproval } from "./approval.ts";
import { LIMIT_REASON_FLAGS } from "./budget.ts";
import type { Io } from "./io.ts";

describe("promptMidTurnApproval", () => {
  it("shows terminal controls in a dispatch/start task preview as visible escapes", async () => {
    const { io, stderr } = fakeIo(["n"]);
    await promptMidTurnApproval(io, {
      commandId: "dispatch/start",
      callId: "c1",
      title: "Start child session impl",
      arguments: {
        label: "impl",
        task: "\u001b[2J\u001b[Hlooks safe\rapproved\u009b2K\nline two",
      },
    }, true);
    const out = stderr.join("\n");
    for (const control of ["\u001b", "\r", "\u009b"]) {
      assert.ok(!out.includes(control), JSON.stringify(control));
    }
    assert.ok(out.includes("\\x1b[2J\\x1b[Hlooks safe\\x0dapproved\\x9b2K"));
    assert.ok(out.includes("\n     line two"));
  });

  const acpPermissionRequest = {
    kind: "external_agent_permission",
    title: "Run shell command?",
    arguments: { "ACP tool": "terminal" },
    options: [
      {
        optionId: "allow-once-id",
        name: "Allow Once",
        kind: "allow_once",
      },
      {
        optionId: "allow-session-id",
        name: "Allow for Session",
        kind: "allow_always",
      },
      {
        optionId: "reject-id",
        name: "Reject",
        kind: "reject_once",
      },
    ],
  };
  const emptyAllowOnlyRequest = {
    kind: "external_agent_permission",
    title: "Run shell command?",
    options: [{
      optionId: "",
      name: "Allow Once",
      kind: "allow_once",
    }],
  };

  for (
    const [answer, optionId] of [
      ["1", "allow-once-id"],
      ["2", "allow-session-id"],
      ["3", "reject-id"],
    ]
  ) {
    it(`returns the exact ACP option id selected by number (${answer})`, async () => {
      const { io } = fakeIo([answer]);
      assert.deepStrictEqual(
        await promptMidTurnApproval(io, acpPermissionRequest, true),
        { decision: "select", optionId },
      );
    });
  }

  it("renders every ACP label once, including a dynamic remembered-command option", async () => {
    const dynamic = {
      ...acpPermissionRequest,
      options: [
        ...acpPermissionRequest.options,
        {
          optionId: "remember-command-id",
          name: "Always allow `git status`",
          kind: "allow_always",
        },
      ],
    };
    const { io, stderr } = fakeIo(["4"]);
    assert.deepStrictEqual(await promptMidTurnApproval(io, dynamic, true), {
      decision: "select",
      optionId: "remember-command-id",
    });
    const rendered = stderr.join("\n");
    for (const option of dynamic.options) {
      assert.deepStrictEqual(
        rendered.match(
          new RegExp(option.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"),
        )?.length,
        1,
      );
    }
  });

  it("an explicit empty ACP input selects the advertised default rejection", async () => {
    const { io } = fakeIo([""]);
    assert.deepStrictEqual(
      await promptMidTurnApproval(io, acpPermissionRequest, true),
      {
        decision: "select",
        optionId: "reject-id",
      },
    );
  });

  it("closed ACP input defaults to policy rejection", async () => {
    const { io } = fakeIo([]);
    assert.deepStrictEqual(
      await promptMidTurnApproval(io, acpPermissionRequest, true),
      {
        decision: "deny",
        reason: "ACP permission selection unavailable",
      },
    );
  });

  it("invalid ACP input corrects and re-prompts without duplicating the request", async () => {
    const { io, stderr, prompts } = fakeIo(["later", "2"]);
    assert.deepStrictEqual(
      await promptMidTurnApproval(io, acpPermissionRequest, true),
      {
        decision: "select",
        optionId: "allow-session-id",
      },
    );
    assert.deepStrictEqual(prompts.length, 2);
    assert.deepStrictEqual(
      (stderr.filter((line) => line.includes("Run shell command?"))).length,
      1,
    );
    assert.deepStrictEqual(
      (stderr.filter((line) => line.includes("Allow Once"))).length,
      1,
    );
    assert.ok(
      stderr.join("\n").includes("Enter a number from 1 to 3."),
      `expected stderr.join("\\n") to include "Enter a number from 1 to 3."`,
    );
  });

  it("an oversized ACP selection is rejected before parsing", async () => {
    const { io, prompts } = fakeIo([` 2${" ".repeat(63)}`, "1"]);
    assert.deepStrictEqual(
      await promptMidTurnApproval(io, acpPermissionRequest, true),
      {
        decision: "select",
        optionId: "allow-once-id",
      },
    );
    assert.deepStrictEqual(prompts.length, 2);
  });

  it("three invalid ACP selections exhaust the bounded prompt and reject", async () => {
    const { io, stderr, prompts } = fakeIo(["later", "0", "4", "1"]);
    assert.deepStrictEqual(
      await promptMidTurnApproval(io, acpPermissionRequest, true),
      {
        decision: "deny",
        reason: "ACP permission selection unavailable",
      },
    );
    assert.deepStrictEqual(prompts.length, 3);
    assert.deepStrictEqual(
      (stderr.filter((line) => line === "   Enter a number from 1 to 3."))
        .length,
      3,
    );
  });

  for (
    const [label, interactive, lines] of [
      ["non-interactive", false, ["1"]],
      ["closed input", true, []],
    ] as [string, boolean, string[]][]
  ) {
    it(`an empty allow id with no rejection fails closed on ${label}`, async () => {
      const { io, stderr } = fakeIo(lines);
      assert.deepStrictEqual(
        await promptMidTurnApproval(io, emptyAllowOnlyRequest, interactive),
        {
          decision: "deny",
          reason: "ACP rejection option unavailable",
        },
      );
      if (interactive) {
        assert.deepStrictEqual(
          (stderr.filter((line) =>
            line === "   ACP permission options were invalid; request rejected."
          )).length,
          1,
        );
      }
    });
  }

  it("an all-or-nothing ACP option parse failure reports one fixed diagnostic", async () => {
    const { io, stderr, prompts } = fakeIo(["1"]);
    const duplicate = {
      ...acpPermissionRequest,
      options: acpPermissionRequest.options.map((option) => ({
        ...option,
        optionId: "duplicate",
      })),
    };
    assert.deepStrictEqual(await promptMidTurnApproval(io, duplicate, true), {
      decision: "deny",
      reason: "ACP rejection option unavailable",
    });
    assert.deepStrictEqual(prompts.length, 0);
    assert.deepStrictEqual(
      (stderr.filter((line) =>
        line === "   ACP permission options were invalid; request rejected."
      )).length,
      1,
    );
  });

  it("cancellation aborts a pending ACP selection without choosing an option", async () => {
    const controller = new AbortController();
    const io: Io = {
      out: () => {},
      err: () => {},
      readLine: (_prompt, signal) =>
        new Promise((resolve) => {
          signal?.addEventListener("abort", () => resolve(null), {
            once: true,
          });
          controller.abort();
        }),
      close: () => {},
    };
    assert.deepStrictEqual(
      await promptMidTurnApproval(
        io,
        acpPermissionRequest,
        true,
        controller.signal,
      ),
      { decision: "abort" },
    );
  });

  it("a non-interactive ACP request defaults to policy rejection without prompting", async () => {
    const { io, prompts } = fakeIo(["1"]);
    assert.deepStrictEqual(
      await promptMidTurnApproval(io, acpPermissionRequest, false),
      {
        decision: "deny",
        reason: "ACP permission selection unavailable",
      },
    );
    assert.deepStrictEqual(prompts.length, 0);
  });

  it("approves on y", async () => {
    const { io } = fakeIo(["y"]);
    assert.deepStrictEqual(
      await promptMidTurnApproval(io, {
        title: "Write File",
        arguments: { path: "a" },
      }, true),
      { decision: "approve" },
    );
  });
  it("shows the timeout the runtime put in a bash request's title", async () => {
    const { io, stderr } = fakeIo(["y"]);
    await promptMidTurnApproval(io, {
      commandId: "bash",
      callId: "call-1",
      title: "Run Bash Command (timeout 300 s)",
      arguments: { command: "npm test", timeoutSec: 300 },
    }, true);
    const rendered = stderr.join("\n");
    assert.ok(
      rendered.includes("approve Run Bash Command (timeout 300 s)?"),
      `expected ${
        JSON.stringify(rendered)
      } to include "approve Run Bash Command (timeout 300 s)?"`,
    );
    assert.ok(
      rendered.includes("timeoutSec: 300"),
      `expected ${JSON.stringify(rendered)} to include "timeoutSec: 300"`,
    );
  });

  it("denies on anything else", async () => {
    const { io } = fakeIo(["n"]);
    assert.strictEqual(
      (await promptMidTurnApproval(io, {}, true)).decision,
      "deny",
    );
  });
  it("reports an interrupted approval separately from a denial", async () => {
    const abortController = new AbortController();
    const io: Io = {
      out: () => {},
      err: () => {},
      readLine: (_prompt, signal) => {
        abortController.abort();
        assert.strictEqual(signal?.aborted, true);
        return Promise.resolve(null);
      },
      close: () => {},
    };
    assert.deepStrictEqual(
      await promptMidTurnApproval(
        io,
        {},
        true,
        abortController.signal,
      ),
      { decision: "abort" },
    );
  });
  it("denies without prompting when non-interactive", async () => {
    let asked = false;
    const io: Io = {
      out: () => {},
      err: () => {},
      readLine: () => {
        asked = true;
        return Promise.resolve("y");
      },
      close: () => {},
    };
    const verdict = await promptMidTurnApproval(io, {}, false);
    assert.strictEqual(verdict.decision, "deny");
    assert.strictEqual(asked, false);
  });

  it("a non-interactive spend approval names the flag that raises the crossed limit", async () => {
    const { io } = fakeIo([]);
    const verdict = await promptMidTurnApproval(io, {
      kind: "budget_ceiling",
      message: "Projected spend crosses the turn limit",
      crossedScopes: ["turn_limit", "daily_limit", "not-a-scope"],
    }, false);
    // Both limits block the retry, so both flags are needed, not either one;
    // a limit this client does not know is said to exist, not dropped.
    assert.deepStrictEqual(verdict, {
      decision: "deny",
      reason: "approval needs an interactive terminal; run the turn from " +
        "one, or raise each crossed limit: --budget-turn, --budget-day; 1 " +
        "more is unknown",
    });
    assert.deepStrictEqual(
      await promptMidTurnApproval(io, {
        kind: "budget_ceiling",
        crossedScopes: ["turn_limit"],
      }, false),
      {
        decision: "deny",
        reason: "approval needs an interactive terminal; run the turn from " +
          "one to answer it, or raise the limit with --budget-turn <usd>",
      },
    );
    // A long list of repeats still names one flag, once.
    assert.deepStrictEqual(
      await promptMidTurnApproval(io, {
        kind: "budget_ceiling",
        crossedScopes: new Array(100_000).fill("turn_limit"),
      }, false),
      {
        decision: "deny",
        reason: "approval needs an interactive terminal; run the turn from " +
          "one to answer it, or raise the limit with --budget-turn <usd>",
      },
    );
    // A tool approval keeps its reason: it is what the model is told.
    assert.deepStrictEqual(
      await promptMidTurnApproval(io, { kind: "tool" }, false),
      { decision: "deny", reason: "approval needs an interactive terminal" },
    );
  });

  it("a pre-BIT-785 runaway_anomaly request is still asked as a spend approval", async () => {
    const { io, stderr } = fakeIo(["y"]);
    const verdict = await promptMidTurnApproval(io, {
      kind: "runaway_anomaly",
      message: "Runaway spend anomaly — hard stop",
    }, true);
    assert.deepStrictEqual(verdict, { decision: "approve" });
    const shown = stderr.join("\n");
    assert.ok(shown.includes("Runaway spend anomaly — hard stop"), shown);
  });

  it("a pre-BIT-785 runaway_anomaly request denies on anything but yes", async () => {
    const { io } = fakeIo([""]);
    const verdict = await promptMidTurnApproval(io, {
      kind: "runaway_anomaly",
    }, true);
    assert.strictEqual(verdict.decision, "deny");
  });
});

describe("promptMidTurnApproval: allow for the rest of the session", () => {
  const grantable = {
    commandId: "bash",
    title: "Run Bash Command (timeout 120 s)",
    arguments: { command: "npm test" },
    grantable: true,
  };

  for (const answer of ["s", "S", " session "]) {
    it(`"${answer}" approves and asks for a session grant`, async () => {
      const { io } = fakeIo([answer]);
      assert.deepStrictEqual(await promptMidTurnApproval(io, grantable, true), {
        decision: "approve",
        scope: "session",
      });
    });
  }

  it("offers the answer on a grantable request", async () => {
    const fake = fakeIo(["n"]);
    await promptMidTurnApproval(fake.io, grantable, true);
    assert.deepStrictEqual(fake.prompts, ["   approve? [y/N/s] "]);
    assert.ok(
      fake.stderr.some((line) => line.includes("s = yes, and allow this exact command for the rest of this session")),
      fake.stderr.join("\n"),
    );
  });

  it("y still approves once", async () => {
    const { io } = fakeIo(["y"]);
    assert.deepStrictEqual(await promptMidTurnApproval(io, grantable, true), { decision: "approve" });
  });

  it("a request that is not grantable neither offers nor accepts it", async () => {
    const fake = fakeIo(["s"]);
    const verdict = await promptMidTurnApproval(fake.io, { ...grantable, grantable: undefined }, true);
    assert.deepStrictEqual(verdict, { decision: "deny", reason: "operator declined" });
    assert.deepStrictEqual(fake.prompts, ["   approve? [y/N] "]);
  });

  it("renders custom grantDescription, returns grantDescriptionDisplayed, shows full loopback-pty command, and keeps reason bounded (BIT-1112)", async () => {
    const longCommand = `${"a".repeat(120)}_MIDDLE_MARKER_${"b".repeat(140)} && echo TAIL_MARKER_END`;
    const longReason = `${"r".repeat(260)}_HIDDEN_REASON_TAIL`;
    const fake = fakeIo(["s"]);
    const verdict = await promptMidTurnApproval(
      fake.io,
      {
        commandId: "bash",
        title: "Run Bash Command IN SANDBOX WITH LOOPBACK + PTY",
        arguments: { command: longCommand, sandbox: "loopback-pty", reason: longReason },
        grantable: true,
        grantDescription: "allow sandboxed loopback + PTY commands for the rest of this session",
      },
      true,
    );
    assert.deepStrictEqual(verdict, {
      decision: "approve",
      scope: "session",
      grantDescriptionDisplayed: true,
    });
    const rendered = fake.stderr.join("\n");
    assert.ok(
      rendered.includes("s = yes, and allow sandboxed loopback + PTY commands for the rest of this session"),
      rendered,
    );
    assert.ok(rendered.includes(longCommand), rendered);
    assert.ok(!rendered.includes("_HIDDEN_REASON_TAIL"), rendered);
  });
});

describe("a non-interactive spend approval's reason as the operator sees it", () => {
  it("keeps every crossed flag and the unknown count through the declined error's reason cap", async () => {
    // Each subset of the known limits (the empty one included), beside zero,
    // one or two limits this client does not know, reaches the operator
    // through BudgetCeilingDeclinedError, which caps the reason; no flag and
    // no unknown count may be cut off.
    const known = LIMIT_REASON_FLAGS.map(([reason]) => reason);
    const unknownSets = [[], ["future_a"], ["future_a", "future_b"]];
    for (let mask = 0; mask < 1 << known.length; mask++) {
      const crossed = known.filter((_, i) => (mask & (1 << i)) !== 0);
      for (const unknowns of unknownSets) {
        if (crossed.length === 0 && unknowns.length === 0) continue;
        const scopes = [...crossed, ...unknowns];
        const verdict = await promptMidTurnApproval(fakeIo([]).io, {
          kind: "budget_ceiling",
          crossedScopes: scopes,
        }, false);
        assert.strictEqual(verdict.decision, "deny");
        const reason = (verdict as { reason: string }).reason;
        const shown = new BudgetCeilingDeclinedError(reason).message;
        assert.ok(shown.endsWith(reason), `${scopes.join(",")}: ${shown}`);
        for (const [scope, flag] of LIMIT_REASON_FLAGS) {
          if (scopes.includes(scope)) assert.ok(shown.includes(flag), shown);
        }
        if (unknowns.length === 1) assert.match(shown, /\b1 (more )?is unknown/, shown);
        if (unknowns.length === 2) assert.match(shown, /\b2 (more )?are unknown/, shown);
        if (unknowns.length === 0) assert.doesNotMatch(shown, /unknown/, shown);
      }
    }
  });

  it("counts more than nine unknown limits as 9+, still within the cap", async () => {
    const scopes = [
      ...LIMIT_REASON_FLAGS.map(([reason]) => reason),
      ...Array.from({ length: 12 }, (_, i) => `future_${i}`),
    ];
    const verdict = await promptMidTurnApproval(fakeIo([]).io, {
      kind: "budget_ceiling",
      crossedScopes: scopes,
    }, false);
    const reason = (verdict as { reason: string }).reason;
    const shown = new BudgetCeilingDeclinedError(reason).message;
    assert.ok(shown.endsWith("; 9+ more are unknown"), shown);
    for (const [, flag] of LIMIT_REASON_FLAGS) assert.ok(shown.includes(flag), shown);
  });
});
