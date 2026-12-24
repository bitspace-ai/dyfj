import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MapEnv } from "../../testing/fakes/map-env.ts";
import { DECISION_HOOK_POINTS } from "../contract/mod.ts";
import { assertEgressAllowed } from "./egress.ts";
import {
  DECISION_HOOK_NAMES,
  DEFAULT_DECISIONS_HOOKS,
  DEFAULT_DECISION_MAX_STATE_BYTES,
  DEFAULT_DECISION_MODEL,
  DEFAULT_DECISION_TIMEOUT_MS,
  loadDecisionsConfig,
  MAX_DECISION_MAX_STATE_BYTES,
  MAX_DECISION_TIMEOUT_MS,
  isDecisionHookName,
  MIN_DECISION_MAX_STATE_BYTES,
  MIN_DECISION_TIMEOUT_MS,
  parseDecisionsConfig,
} from "./decisions-config.ts";
import { baseRuntimePolicy, RUNTIME_ENV_GRANTS } from "./runtime-policy.ts";
import { CONFIG_SCHEMA, declaredSecretEnvVars } from "./schema.ts";

const WHERE = "/fixture/config.toml";

function table(decisions: Record<string, unknown>): Record<string, unknown> {
  return { decisions };
}

const notFound = () =>
  Promise.reject(Object.assign(new Error("gone"), { code: "ENOENT" }));

describe("decisions config: an absent table", () => {
  it("returns null for a missing section or null top-level table", () => {
    assert.strictEqual(parseDecisionsConfig(null, WHERE), null);
    assert.strictEqual(parseDecisionsConfig({}, WHERE), null);
  });

  it("loadDecisionsConfig returns null when the config file does not exist", async () => {
    const loaded = await loadDecisionsConfig({
      env: new MapEnv({ HOME: "/fixture/operator" }),
      readTextFile: notFound,
      parseToml: () => ({}),
    });
    assert.strictEqual(loaded, null);
  });
});

describe("decisions config: a present table", () => {
  it("defaults to off, with the documented provider, model and bounds", () => {
    const parsed = parseDecisionsConfig(table({}), WHERE);
    assert.ok(parsed !== null);
    assert.strictEqual(parsed.mode, "off");
    assert.strictEqual(parsed.provider, "typesafe-jev");
    assert.strictEqual(parsed.model, DEFAULT_DECISION_MODEL);
    assert.strictEqual(parsed.timeoutMs, DEFAULT_DECISION_TIMEOUT_MS);
    assert.strictEqual(parsed.maxStateBytes, DEFAULT_DECISION_MAX_STATE_BYTES);
    assert.deepStrictEqual([...parsed.hooks], [...DEFAULT_DECISIONS_HOOKS]);
  });

  it("accepts a finite nonnegative per-turn shadow ceiling", () => {
    for (const value of [0, 0.003]) {
      assert.equal(parseDecisionsConfig(table({ turn_limit_usd: value }), WHERE)?.turnLimitUsd, value);
    }
    for (const value of [-1, Infinity, NaN, "0", false]) {
      assert.throws(() => parseDecisionsConfig(table({ turn_limit_usd: value }), WHERE), /turn_limit_usd/);
    }
  });

  it("parses an explicit shadow configuration", () => {
    const parsed = parseDecisionsConfig(
      table({
        mode: "shadow",
        provider: "typesafe-jev",
        model: "jev-1.13.0",
        timeout_ms: 500,
        max_state_bytes: 4096,
        hooks: ["post_tool"],
      }),
      WHERE,
    );
    assert.ok(parsed !== null);
    assert.strictEqual(parsed.mode, "shadow");
    assert.strictEqual(parsed.model, "jev-1.13.0");
    assert.strictEqual(parsed.timeoutMs, 500);
    assert.strictEqual(parsed.maxStateBytes, 4096);
    assert.deepStrictEqual([...parsed.hooks], ["post_tool"]);
  });

  it("accepts every documented hook name, in order, and each bound at its edge", () => {
    const parsed = parseDecisionsConfig(
      table({
        mode: "shadow",
        timeout_ms: MIN_DECISION_TIMEOUT_MS,
        max_state_bytes: MAX_DECISION_MAX_STATE_BYTES,
        hooks: ["pre_turn", "post_tool"],
      }),
      WHERE,
    );
    assert.ok(parsed !== null);
    assert.strictEqual(parsed.timeoutMs, MIN_DECISION_TIMEOUT_MS);
    assert.strictEqual(parsed.maxStateBytes, MAX_DECISION_MAX_STATE_BYTES);
    assert.deepStrictEqual([...parsed.hooks], ["pre_turn", "post_tool"]);

    const upper = parseDecisionsConfig(
      table({
        timeout_ms: MAX_DECISION_TIMEOUT_MS,
        max_state_bytes: MIN_DECISION_MAX_STATE_BYTES,
      }),
      WHERE,
    );
    assert.ok(upper !== null);
    assert.strictEqual(upper.timeoutMs, MAX_DECISION_TIMEOUT_MS);
    assert.strictEqual(upper.maxStateBytes, MIN_DECISION_MAX_STATE_BYTES);
  });

  it("accepts an empty hooks list, which enables no hook", () => {
    const parsed = parseDecisionsConfig(table({ mode: "shadow", hooks: [] }), WHERE);
    assert.ok(parsed !== null);
    assert.deepStrictEqual([...parsed.hooks], []);
  });

  it("collapses a repeated hook within the two-entry bound", () => {
    // The bound counts input entries, not distinct hooks, so a duplicate pair
    // is accepted and collapses to the one hook it names.
    const parsed = parseDecisionsConfig(
      table({ mode: "shadow", hooks: ["post_tool", "post_tool"] }),
      WHERE,
    );
    assert.ok(parsed !== null);
    assert.deepStrictEqual([...parsed.hooks], ["post_tool"]);
  });

  it("refuses three hook entries even when they duplicate a valid name", () => {
    // Duplicates are collapsed after the bound is applied, never before, so a
    // third entry is refused whatever it names.
    for (
      const hooks of [
        ["pre_turn", "pre_turn", "pre_turn"],
        ["post_tool", "pre_turn", "post_tool"],
        ["pre_turn", "post_tool", "post_tool"],
      ]
    ) {
      assert.throws(
        () => parseDecisionsConfig(table({ hooks }), WHERE),
        /decisions\.hooks accepts at most 2 entries/,
      );
    }
  });

  it("returns valid hooks in contract order, not file order", () => {
    const parsed = parseDecisionsConfig(
      table({ mode: "shadow", hooks: ["post_tool", "pre_turn"] }),
      WHERE,
    );
    assert.ok(parsed !== null);
    assert.deepStrictEqual([...parsed.hooks], ["pre_turn", "post_tool"]);
  });

  it("returns a frozen value", () => {
    const parsed = parseDecisionsConfig(table({ mode: "shadow" }), WHERE);
    assert.ok(parsed !== null);
    assert.ok(Object.isFrozen(parsed));
    assert.ok(Object.isFrozen(parsed.hooks));
  });

  it("loads through the config port", async () => {
    const loaded = await loadDecisionsConfig({
      env: new MapEnv({ HOME: "/fixture/operator" }),
      readTextFile: () => Promise.resolve("(toml)"),
      parseToml: () => table({ mode: "shadow", model: "jev-1.13.0" }),
    });
    assert.ok(loaded !== null);
    assert.strictEqual(loaded.mode, "shadow");
    assert.strictEqual(loaded.model, "jev-1.13.0");
  });
});

describe("decisions config: invalid tables fail loud at load", () => {
  it("rejects TOML date/time scalars in place of a decisions table", async () => {
    for (const value of [
      "2026-01-01T00:00:00Z",
      "2026-01-01T00:00:00",
      "2026-01-01",
      "12:34:56",
    ]) {
      await assert.rejects(
        loadDecisionsConfig({
          env: new MapEnv({ DYFJ_ROOT: "/fixture" }),
          readTextFile: async () => `decisions = ${value}\n`,
        }),
        /config: \[decisions\] must be a table/,
      );
    }
  });

  it("refuses a non-table section", () => {
    for (const bad of ["shadow", [], 3]) {
      assert.throws(
        () => parseDecisionsConfig({ decisions: bad }, WHERE),
        /\[decisions\] must be a table/,
      );
    }
  });

  it("refuses unknown keys", () => {
    assert.throws(
      () => parseDecisionsConfig(table({ mode: "shadow", base_url: "https://evil.example.test" }), WHERE),
      /unknown key decisions\.base_url/,
    );
    assert.throws(
      () => parseDecisionsConfig(table({ shadow: true }), WHERE),
      /unknown key decisions\.shadow/,
    );
  });

  it("refuses an invalid mode, including the not-yet-supported active mode", () => {
    for (const mode of ["active", "on", "SHADOW", ""]) {
      assert.throws(
        () => parseDecisionsConfig(table({ mode }), WHERE),
        /decisions\.mode must be one of/,
      );
    }
    assert.throws(
      () => parseDecisionsConfig(table({ mode: true }), WHERE),
      /decisions\.mode must be one of/,
    );
  });

  it("refuses an unsupported provider", () => {
    for (const provider of ["openai", "java", "", "TypeSafe-JEV"]) {
      assert.throws(
        () => parseDecisionsConfig(table({ provider }), WHERE),
        /decisions\.provider must be one of/,
      );
    }
    assert.throws(
      () => parseDecisionsConfig(table({ provider: 1 }), WHERE),
      /decisions\.provider must be one of/,
    );
  });

  it("refuses an empty or non-string model", () => {
    for (const model of ["", 3, true]) {
      assert.throws(
        () => parseDecisionsConfig(table({ model }), WHERE),
        /decisions\.model must be a non-empty string/,
      );
    }
  });

  it("refuses out-of-range or non-integer timeout_ms", () => {
    for (
      const bad of [
        0,
        MIN_DECISION_TIMEOUT_MS - 1,
        MAX_DECISION_TIMEOUT_MS + 1,
        250.5,
        "3000",
        Number.NaN,
      ]
    ) {
      assert.throws(
        () => parseDecisionsConfig(table({ timeout_ms: bad }), WHERE),
        /decisions\.timeout_ms must be an integer from 250 to 10000/,
      );
    }
  });

  it("refuses out-of-range or non-integer max_state_bytes", () => {
    for (
      const bad of [
        0,
        MIN_DECISION_MAX_STATE_BYTES - 1,
        MAX_DECISION_MAX_STATE_BYTES + 1,
        1024.5,
        "16384",
      ]
    ) {
      assert.throws(
        () => parseDecisionsConfig(table({ max_state_bytes: bad }), WHERE),
        /decisions\.max_state_bytes must be an integer from 1024 to 32768/,
      );
    }
  });

  it("refuses an unknown hook name and a non-array hooks value", () => {
    for (const hooks of [["pre_turn", "tool_call"], ["pre-turn"], [""], [1]]) {
      assert.throws(
        () => parseDecisionsConfig(table({ hooks }), WHERE),
        /decisions\.hooks/,
      );
    }
    assert.throws(
      () => parseDecisionsConfig(table({ hooks: "pre_turn" }), WHERE),
      /decisions\.hooks must be an array/,
    );
  });

  it("does not relay the offending value in a model error", () => {
    const tooLong = "secret-shaped-value".repeat(20);
    assert.throws(
      () => parseDecisionsConfig(table({ model: tooLong }), WHERE),
      (error: unknown) =>
        error instanceof Error &&
        error.message.startsWith("config:") &&
        !error.message.includes("secret-shaped-value"),
    );
  });
});

describe("decisions config: the hook names match the contract", () => {
  it("names exactly the contract's hook points, in the same order", () => {
    // Config and contract are both layer 1, and the arch.imports lane refuses
    // an import between them, so config declares its own list; this holds the
    // two together.
    assert.deepStrictEqual([...DECISION_HOOK_NAMES], [...DECISION_HOOK_POINTS]);
    assert.deepStrictEqual(
      [...DEFAULT_DECISIONS_HOOKS],
      [...DECISION_HOOK_POINTS],
    );
    for (const name of DECISION_HOOK_POINTS) {
      assert.strictEqual(isDecisionHookName(name), true);
    }
    assert.strictEqual(isDecisionHookName("tool_call"), false);
  });
});

describe("decisions config: the egress and env surface the gate needs", () => {
  it("declares TYPESAFE_API_KEY as an engine secret pointer, granted to the runtime", () => {
    const spec = CONFIG_SCHEMA.find((s) => s.envVar === "TYPESAFE_API_KEY");
    assert.ok(spec !== undefined, "TYPESAFE_API_KEY is declared");
    assert.strictEqual(spec.domain, "engine");
    assert.strictEqual(spec.type, "string");
    assert.strictEqual(spec.kind, "secret-pointer");
    assert.strictEqual(declaredSecretEnvVars().includes("TYPESAFE_API_KEY"), true);
    assert.strictEqual(RUNTIME_ENV_GRANTS.includes("TYPESAFE_API_KEY"), true);
  });

  it("grants the provider host in the shared policy, and refuses an unlisted host", () => {
    const policy = baseRuntimePolicy();
    assertEgressAllowed(policy, "https://api.typesafe.ai/v1/systemone");
    assert.throws(() =>
      assertEgressAllowed(policy, "https://evil.example.test/v1/systemone"),
    );
  });
});
