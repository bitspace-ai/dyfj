/**
 * Component test for route resolution: `resolveRoute` and `selectModelRoute`
 * over a `MemoryStore` catalog, with the consent handler as a spy. Covers the
 * runner choice for native and ACP routes, the ACP workspace-trust and paid
 * preflight checks, and the catalog-failure behavior of both entry points.
 */

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { MemoryStore, type ModelSeed } from "../store/mod.ts";
import { DomainError, type PaidEscalationVerdict } from "../contract/mod.ts";
import {
  WorkbenchModelNotFoundError,
  type WorkbenchRoutingOptions,
} from "../providers/mod.ts";
import { PaidEscalationDeclinedError } from "./errors.ts";
import {
  resolveRoute,
  type RouteModelReader,
  type RouteRequest,
  selectModelRoute,
} from "./route.ts";

const LOCAL: ModelSeed = {
  slug: "local-small",
  display_name: "Local Small",
  provider: "ollama",
  api: "openai-completions",
  base_url: "http://127.0.0.1:11434/v1",
  tier: 0,
  context_window: 32768,
  max_output_tokens: 4096,
  capabilities: ["text"],
};

const ACP_FIXTURE: ModelSeed = {
  slug: "fixture",
  display_name: "ACP Fixture",
  provider: "fixture",
  api: "acp",
  base_url: "local_stdio",
  tier: 0,
  context_window: 32768,
  max_output_tokens: 4096,
  capabilities: ["text"],
};

const CODEX_TERRA: ModelSeed = {
  slug: "codex-chatgpt/gpt-6.1-terra",
  display_name: "GPT-6.1 Terra",
  provider: "codex-chatgpt",
  api: "acp",
  base_url: "local_stdio",
  tier: 2,
  cost_input: 1.25,
  cost_output: 10,
  context_window: 1050000,
  max_output_tokens: 128000,
  capabilities: ["text", "fast-speed"],
};

const UNSUPPORTED_ACP: ModelSeed = {
  slug: "other-agent",
  display_name: "Other Agent",
  provider: "other-agent",
  api: "acp",
  base_url: "local_stdio",
  tier: 0,
  context_window: 32768,
  max_output_tokens: 4096,
  capabilities: ["text"],
};

function catalog(...models: ModelSeed[]): RouteModelReader {
  return new MemoryStore({ models }).models;
}

const failingCatalog: RouteModelReader = {
  listActive: () => Promise.reject(new Error("registry unavailable")),
  listInactiveSlugs: () => Promise.reject(new Error("registry unavailable")),
};

function consent(value: PaidEscalationVerdict) {
  return mock.fn((_banner: string) => Promise.resolve(value));
}

function request(overrides: Partial<RouteRequest> = {}): RouteRequest {
  return { routingOptions: {}, ...overrides };
}

// ── resolveRoute: explicit ACP runner ────────────────────────────────────────

test("resolveRoute returns an explicit fixture runner without consent or catalog", async () => {
  const confirm = consent({ decision: "deny" });
  const routingOptions: WorkbenchRoutingOptions = { hint: "code" };
  const route = await resolveRoute(
    request({
      routingOptions,
      runner: { kind: "acp", profile: "fixture" },
      approver: {
        confirmPaidEscalation: confirm,
      },
    }),
    failingCatalog,
  );
  assert.deepStrictEqual(route.runner, "acp");
  if (route.runner !== "acp") return;
  assert.deepStrictEqual(route.selection, { kind: "acp", profile: "fixture" });
  assert.strictEqual(route.routingOptions, routingOptions);
  assert.equal(confirm.mock.callCount(), 0);
});

test("resolveRoute rejects an explicit Codex ChatGPT runner without workspace trust, before consent", async () => {
  const confirm = consent({ decision: "approve" });
  await assert.rejects(
    () =>
      resolveRoute(
        request({
          runner: { kind: "acp", profile: "codex-chatgpt" },
          trustWorkspaceInstructions: false,
          approver: {
            confirmPaidEscalation: confirm,
          },
        }),
        catalog(LOCAL),
      ),
    (error: unknown) =>
      error instanceof DomainError &&
      error.message.includes("codex-chatgpt requires explicit workspace trust") &&
      error.message.includes("DYFJ_TRUST_WORKSPACE_INSTRUCTIONS=1"),
  );
  assert.equal(confirm.mock.callCount(), 0);
});

test("resolveRoute asks paid consent for an explicit Codex ChatGPT runner against the default limits", async () => {
  const confirm = consent({ decision: "deny", reason: "not today" });
  await assert.rejects(
    () =>
      resolveRoute(
        request({
          runner: { kind: "acp", profile: "codex-chatgpt" },
          trustWorkspaceInstructions: true,
          defaultSessionBudgetUsd: 2,
          defaultPerCallBudgetUsd: 0.25,
          approver: {
            confirmPaidEscalation: confirm,
          },
        }),
        catalog(LOCAL),
      ),
    (error: unknown) =>
      error instanceof PaidEscalationDeclinedError &&
      error.message.includes("Paid inference consent declined: not today"),
  );
  assert.equal(confirm.mock.callCount(), 1);
  const banner = confirm.mock.calls[0].arguments[0];
  assert.ok(
    banner.includes(
      "Model:           GPT-6.2 Sol (Codex) (codex-chatgpt/gpt-6.2-sol)",
    ),
    `expected ${
      JSON.stringify(banner)
    } to include "Model:           GPT-6.2 Sol (Codex) (codex-chatgpt/gpt-6.2-sol)"`,
  );
  assert.ok(
    banner.includes("Tier:            2"),
    `expected ${JSON.stringify(banner)} to include "Tier:            2"`,
  );
  assert.ok(
    banner.includes("Route:           explicit_runner"),
    `expected ${
      JSON.stringify(banner)
    } to include "Route:           explicit_runner"`,
  );
  assert.ok(
    banner.includes("Estimated cost:  $0.000000"),
    `expected ${
      JSON.stringify(banner)
    } to include "Estimated cost:  $0.000000"`,
  );
  assert.ok(
    banner.includes("Session spent:   $0.000000 / $2.000000"),
    `expected ${
      JSON.stringify(banner)
    } to include "Session spent:   $0.000000 / $2.000000"`,
  );
  assert.ok(
    banner.includes("Per-call limit:  $0.250000"),
    `expected ${
      JSON.stringify(banner)
    } to include "Per-call limit:  $0.250000"`,
  );
});

test("resolveRoute denies an explicit Codex ChatGPT runner when no consent handler is configured", async () => {
  await assert.rejects(
    () =>
      resolveRoute(
        request({
          runner: { kind: "acp", profile: "codex-chatgpt" },
          trustWorkspaceInstructions: true,
        }),
        catalog(LOCAL),
      ),
    (error: unknown) =>
      error instanceof PaidEscalationDeclinedError &&
      error.message.includes("no consent handler configured"),
  );
});

test("resolveRoute returns an approved explicit Codex ChatGPT runner", async () => {
  const route = await resolveRoute(
    request({
      runner: { kind: "acp", profile: "codex-chatgpt" },
      trustWorkspaceInstructions: true,
      approver: {
        confirmPaidEscalation: consent({ decision: "approve" }),
      },
    }),
    catalog(LOCAL),
  );
  assert.deepStrictEqual(route, {
    runner: "acp",
    selection: { kind: "acp", profile: "codex-chatgpt" },
    routingOptions: {},
  });
});

// ── resolveRoute: catalog selection ──────────────────────────────────────────

test("resolveRoute keeps a native catalog selection on the native runner", async () => {
  const confirm = consent({ decision: "deny" });
  const route = await resolveRoute(
    request({
      approver: { confirmPaidEscalation: confirm },
    }),
    catalog(LOCAL, ACP_FIXTURE),
  );
  assert.deepStrictEqual(route, { runner: "native" });
  assert.equal(confirm.mock.callCount(), 0);
});

test("resolveRoute routes a selected fixture ACP model to the fixture runner with its slug pinned", async () => {
  const route = await resolveRoute(
    request({ routingOptions: { modelId: "fixture", hint: "code" } }),
    catalog(LOCAL, ACP_FIXTURE),
  );
  assert.deepStrictEqual(route, {
    runner: "acp",
    selection: { kind: "acp", profile: "fixture" },
    routingOptions: { modelId: "fixture", hint: "code" },
    catalogModelSlug: "fixture",
  });
});

test("resolveRoute routes a configured default ACP model and pins its slug", async () => {
  const route = await resolveRoute(
    request({ defaultCompanionModel: "fixture" }),
    catalog(LOCAL, ACP_FIXTURE),
  );
  assert.deepStrictEqual(route, {
    runner: "acp",
    selection: { kind: "acp", profile: "fixture" },
    routingOptions: { modelId: "fixture" },
    catalogModelSlug: "fixture",
  });
});

test("resolveRoute rejects a selected Codex ChatGPT model without workspace trust, before consent", async () => {
  const confirm = consent({ decision: "approve" });
  await assert.rejects(
    () =>
      resolveRoute(
        request({
          routingOptions: { modelId: CODEX_TERRA.slug },
          approver: {
            confirmPaidEscalation: confirm,
          },
        }),
        catalog(LOCAL, CODEX_TERRA),
      ),
    (error: unknown) =>
      error instanceof DomainError &&
      error.message.includes("codex-chatgpt requires explicit workspace trust"),
  );
  assert.equal(confirm.mock.callCount(), 0);
});

test("resolveRoute asks paid consent for a selected tier-2 ACP model with its selection reason", async () => {
  const confirm = consent({ decision: "escalate" });
  await assert.rejects(
    () =>
      resolveRoute(
        request({
          routingOptions: { modelId: CODEX_TERRA.slug },
          trustWorkspaceInstructions: true,
          approver: {
            confirmPaidEscalation: confirm,
          },
        }),
        catalog(LOCAL, CODEX_TERRA),
      ),
    (error: unknown) =>
      error instanceof PaidEscalationDeclinedError &&
      error.message.includes("Paid inference escalation required"),
  );
  assert.equal(confirm.mock.callCount(), 1);
  const banner = confirm.mock.calls[0].arguments[0];
  assert.ok(
    banner.includes(
      "Model:           GPT-6.1 Terra (codex-chatgpt/gpt-6.1-terra)",
    ),
    `expected ${
      JSON.stringify(banner)
    } to include "Model:           GPT-6.1 Terra (codex-chatgpt/gpt-6.1-terra)"`,
  );
  assert.ok(
    banner.includes("Route:           explicit_model_id"),
    `expected ${
      JSON.stringify(banner)
    } to include "Route:           explicit_model_id"`,
  );
});

test("resolveRoute returns an approved selected Codex ChatGPT model", async () => {
  const route = await resolveRoute(
    request({
      routingOptions: { modelId: CODEX_TERRA.slug },
      trustWorkspaceInstructions: true,
      approver: {
        confirmPaidEscalation: consent({ decision: "approve" }),
      },
    }),
    catalog(LOCAL, CODEX_TERRA),
  );
  assert.deepStrictEqual(route, {
    runner: "acp",
    selection: { kind: "acp", profile: "codex-chatgpt" },
    routingOptions: { modelId: CODEX_TERRA.slug },
    catalogModelSlug: CODEX_TERRA.slug,
  });
});

test("resolveRoute rejects an ACP model no runner profile serves", async () => {
  await assert.rejects(
    () =>
      resolveRoute(
        request({ routingOptions: { modelId: UNSUPPORTED_ACP.slug } }),
        catalog(LOCAL, UNSUPPORTED_ACP),
      ),
    (error: unknown) =>
      error instanceof DomainError &&
      error.message.includes("Unsupported ACP runner: other-agent"),
  );
});

test("resolveRoute propagates a routing error for an unknown model", async () => {
  await assert.rejects(
    () =>
      resolveRoute(
        request({ routingOptions: { modelId: "missing" } }),
        catalog(LOCAL),
      ),
    WorkbenchModelNotFoundError,
  );
});

test("resolveRoute falls back to the native runner when the catalog cannot be loaded", async () => {
  // Characterizes current behavior: a registry load failure is swallowed
  // here, selection runs over the static local defaults, and the native turn
  // reports its own failure (see specs/bug-log.md).
  const route = await resolveRoute(request(), failingCatalog);
  assert.deepStrictEqual(route, { runner: "native" });
});

test("resolveRoute still propagates a routing error over the fallback catalog", async () => {
  await assert.rejects(
    () =>
      resolveRoute(
        request({ routingOptions: { modelId: "fixture" } }),
        failingCatalog,
      ),
    WorkbenchModelNotFoundError,
  );
});

// ── selectModelRoute ─────────────────────────────────────────────────────────

test("selectModelRoute selects over the catalog and reports the selection reason", async () => {
  const route = await selectModelRoute(catalog(LOCAL), {
    mode: "turn",
    routingOptions: {},
  });
  assert.deepStrictEqual(route.selection.selected.slug, LOCAL.slug);
  assert.deepStrictEqual(route.routingReason, "default");
  assert.deepStrictEqual(route.models.map((model) => model.slug), [LOCAL.slug]);
});

test("selectModelRoute names the local default for a next-work turn", async () => {
  const route = await selectModelRoute(catalog(LOCAL), {
    mode: "next-work",
    routingOptions: {},
  });
  assert.deepStrictEqual(route.routingReason, "default_local_next_work");
});

test("selectModelRoute honors the configured default companion model", async () => {
  const route = await selectModelRoute(catalog(LOCAL, ACP_FIXTURE), {
    mode: "turn",
    routingOptions: {},
    defaultCompanionModel: "fixture",
  });
  assert.deepStrictEqual(route.selection.selected.slug, "fixture");
  assert.deepStrictEqual(route.routingReason, "default_config");
});

test("selectModelRoute fails a companion turn when the catalog cannot be loaded", async () => {
  await assert.rejects(
    () =>
      selectModelRoute(failingCatalog, { mode: "turn", routingOptions: {} }),
    (error: unknown) =>
      error instanceof Error && error.message.includes("registry unavailable"),
  );
});

test("selectModelRoute falls back to the static local default for an ask turn", async () => {
  const warn = mock.method(console, "warn", () => {});
  try {
    const route = await selectModelRoute(failingCatalog, {
      mode: "ask",
      routingOptions: {},
    });
    assert.deepStrictEqual(route.selection.selected.tier, 0);
    assert.deepStrictEqual(route.routingReason, "default");
  } finally {
    warn.mock.restore();
  }
  assert.equal(warn.mock.callCount(), 1);
  assert.ok(
    String(warn.mock.calls[0].arguments[0]).includes(
      "Model registry unavailable; using static local Tier 0 default",
    ),
    `expected String(warn.calls[0].args[0]) to include "Model registry unavailable; using static local Tier 0 default"`,
  );
});

test("selectModelRoute does not restore a built-in default the catalog marks inactive", async () => {
  const route = await selectModelRoute(
    catalog(LOCAL, { ...LOCAL, slug: "qwen3.6:35b-a3b", active: false }),
    { mode: "ask", routingOptions: {} },
  );
  assert.deepStrictEqual(
    route.models.some((model) => model.slug === "qwen3.6:35b-a3b"),
    false,
  );
  assert.deepStrictEqual(
    route.selection.selected.slug === "qwen3.6:35b-a3b",
    false,
  );
});

// ── a model the fallback catalog lacks names why the catalog fell back ─────

const storeDown: RouteModelReader = {
  listActive: () =>
    Promise.reject(
      new DomainError("Dolt is not answering at 127.0.0.1:3306 (connection refused)"),
    ),
  listInactiveSlugs: () =>
    Promise.reject(
      new DomainError("Dolt is not answering at 127.0.0.1:3306 (connection refused)"),
    ),
};

test("resolveRoute names the catalog failure when the fallback lacks the model", async () => {
  await assert.rejects(
    () =>
      resolveRoute(
        request({ routingOptions: { modelId: "scratch-local" } }),
        storeDown,
      ),
    (error: unknown) => {
      assert.ok(error instanceof WorkbenchModelNotFoundError);
      assert.match(
        error.message,
        /^Model scratch-local is unavailable because the model catalog could not be loaded/,
      );
      assert.match(error.message, /Dolt is not answering at 127\.0\.0\.1:3306/);
      return true;
    },
  );
});

test("selectModelRoute names the catalog failure for a configured default", async () => {
  await assert.rejects(
    () =>
      selectModelRoute(storeDown, {
        mode: "ask",
        routingOptions: {},
        defaultCompanionModel: "scratch-local",
      }),
    (error: unknown) =>
      error instanceof WorkbenchModelNotFoundError &&
      /model catalog could not be loaded/.test(error.message) &&
      /Dolt is not answering/.test(error.message),
  );
});

test("an unknown model over a loaded catalog says how to pick another", async () => {
  await assert.rejects(
    () =>
      resolveRoute(
        request({ routingOptions: { modelId: "missing" } }),
        catalog(LOCAL),
      ),
    (error: unknown) =>
      error instanceof WorkbenchModelNotFoundError &&
      /dyfj models/.test(error.message) &&
      !/catalog could not be loaded/.test(error.message),
  );
});

// ── resolveRoute: Codex reasoning effort ─────────────────────────────────────

test("resolveRoute refuses a reasoning effort on a native model before consent", async () => {
  const confirm = consent({ decision: "approve" });
  await assert.rejects(
    () =>
      resolveRoute(
        request({
          routingOptions: { modelId: LOCAL.slug, reasoningEffort: "high" },
          approver: { confirmPaidEscalation: confirm },
        }),
        catalog(LOCAL, CODEX_TERRA),
      ),
    (error: unknown) =>
      error instanceof DomainError &&
      error.message.includes("takes no reasoning effort") &&
      error.message.includes("local-small"),
  );
  assert.equal(confirm.mock.callCount(), 0);
});

test("resolveRoute refuses a reasoning effort on the ACP fixture runner", async () => {
  await assert.rejects(
    () =>
      resolveRoute(
        request({
          routingOptions: { reasoningEffort: "low" },
          runner: { kind: "acp", profile: "fixture" },
        }),
        failingCatalog,
      ),
    (error: unknown) =>
      error instanceof DomainError && /does not apply to the "fixture" runner/
        .test(error.message),
  );
});

test("resolveRoute applies the configured Codex reasoning effort only when the turn names none", async () => {
  const defaulted = await resolveRoute(
    request({
      routingOptions: { modelId: CODEX_TERRA.slug },
      trustWorkspaceInstructions: true,
      defaultCodexReasoningEffort: "high",
      approver: { confirmPaidEscalation: consent({ decision: "approve" }) },
    }),
    catalog(LOCAL, CODEX_TERRA),
  );
  assert.strictEqual(defaulted.runner, "acp");
  if (defaulted.runner !== "acp") return;
  assert.strictEqual(defaulted.routingOptions.reasoningEffort, "high");

  const explicit = await resolveRoute(
    request({
      routingOptions: { modelId: CODEX_TERRA.slug, reasoningEffort: "xhigh" },
      trustWorkspaceInstructions: true,
      defaultCodexReasoningEffort: "high",
      approver: { confirmPaidEscalation: consent({ decision: "approve" }) },
    }),
    catalog(LOCAL, CODEX_TERRA),
  );
  assert.strictEqual(explicit.runner, "acp");
  if (explicit.runner !== "acp") return;
  assert.strictEqual(explicit.routingOptions.reasoningEffort, "xhigh");

  const native = await resolveRoute(
    request({ defaultCodexReasoningEffort: "high" }),
    catalog(LOCAL),
  );
  assert.deepStrictEqual(native, { runner: "native" });
});

// ── resolveRoute: native reasoning effort ────────────────────────────────────

const OPENROUTER_REASONING: ModelSeed = {
  slug: "deepseek/deepseek-v4.1-flash-1017",
  display_name: "DeepSeek V4.1 Flash",
  provider: "openrouter",
  api: "openai-completions",
  base_url: "https://openrouter.ai/api/v1",
  tier: 1,
  cost_input: 0.3,
  cost_output: 1.2,
  context_window: 131_072,
  max_output_tokens: 32_768,
  capabilities: ["text", "code", "reasoning"],
  reasoning_effort_control: true,
};

const GEMINI: ModelSeed = {
  slug: "gemini-3.8-flash",
  display_name: "Gemini 3.8 Flash",
  provider: "google",
  api: "google-generative-ai",
  base_url: "https://generativelanguage.googleapis.com",
  tier: 1,
  cost_input: 0.75,
  cost_output: 3.75,
  context_window: 1_048_576,
  max_output_tokens: 65_536,
  capabilities: ["text", "reasoning", "thinking"],
  reasoning_effort_control: true,
};

test("resolveRoute lets a native model that supports effort control through with its level", async () => {
  const route = await resolveRoute(
    request({
      routingOptions: {
        modelId: OPENROUTER_REASONING.slug,
        reasoningEffort: "high",
      },
    }),
    catalog(OPENROUTER_REASONING),
  );
  assert.deepStrictEqual(route, { runner: "native" });
});

test("resolveRoute refuses a level the model's provider API does not accept", async () => {
  await assert.rejects(
    () =>
      resolveRoute(
        request({
          routingOptions: { modelId: GEMINI.slug, reasoningEffort: "xhigh" },
        }),
        catalog(GEMINI),
      ),
    (error: unknown) =>
      error instanceof DomainError &&
      /does not accept reasoning effort "xhigh"; it accepts low, medium, high/
        .test(error.message),
  );
});

test("resolveRoute refuses an effort on a native model whose row does not enable it", async () => {
  const confirm = consent({ decision: "approve" });
  await assert.rejects(
    () =>
      resolveRoute(
        request({
          routingOptions: { modelId: LOCAL.slug, reasoningEffort: "high" },
          approver: { confirmPaidEscalation: confirm },
        }),
        catalog(LOCAL, CODEX_TERRA),
      ),
    (error: unknown) =>
      error instanceof DomainError &&
      /takes no reasoning effort/.test(error.message),
  );
  assert.equal(confirm.mock.callCount(), 0);
});

test("the native turn names the catalog failure behind an effort check it cannot make", async () => {
  await assert.rejects(
    () =>
      selectModelRoute(failingCatalog, {
        mode: "ask",
        routingOptions: { reasoningEffort: "high" },
      }),
    (error: unknown) =>
      error instanceof WorkbenchModelNotFoundError &&
      /model catalog could not be loaded/.test(error.message),
  );
});
