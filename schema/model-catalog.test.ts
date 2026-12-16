import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertSchemaApplyPlan,
  queryRows,
  readSchemaApplyPlan,
  runChecked,
  withSchemaRepository,
} from "./dolt-apply.ts";

const schemaDir = new URL("./", import.meta.url);
const deepSeek = "llama-cpp/deepseek-r1-32b";
const qwen = "llama-cpp/qwen3.6-35b-a3b";
const omlxDefault = "mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit";
const omlxMigration = "migrations/032_models_omlx_local_default.sql";

test("fresh and upgraded catalogs declare verified low-effort support", async () => {
  const expected: Array<[string, number]> = [
    ["claude-fable-5", 1],
    ["deepseek/deepseek-v4-pro-0813", 1],
    ["deepseek/deepseek-v4.1-flash-1017", 1],
    [flash1214, 1],
    ["grok-build-0.1", 0],
    ["meta/muse-glimmer-30b", 1],
    ["minimax/minimax-m3", 0],
    ["moonshotai/kimi-k3.1-pro", 1],
    ["z-ai/glm-5.3", 1],
  ];
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  for (
    const [label, files] of [
      ["fresh reasoning catalog", [...plan.current, ...plan.catalog]],
      ["upgraded reasoning catalog", [...plan.history, ...plan.migrations]],
    ] as const
  ) {
    await withSchemaRepository(
      schemaDir,
      files,
      label,
      undefined,
      async (repository) => {
        const catalogExpected = label === "fresh reasoning catalog"
          ? expected.filter(([slug]) => slug !== flash1017)
          : expected;
        const slugs = catalogExpected.map(([s]) => `'${s}'`).join(",");
        const query =
          `SELECT slug, reasoning_effort_control, active FROM models WHERE slug IN (${slugs}) ORDER BY slug`;
        const beforeReapply = await queryRows(repository, query, undefined);
        assert.deepEqual(
          beforeReapply.map((
            r,
          ) => [r.slug, Number(r.reasoning_effort_control)]),
          label === "upgraded reasoning catalog"
            ? catalogExpected.filter(([slug]) => slug !== "meta/muse-glimmer-30b")
            : catalogExpected,
        );
        if (label === "upgraded reasoning catalog") {
          // Historical replay lacks these fresh-catalog rows. Exercise their
          // updates on existing rows without making this migration add models.
          await runChecked("dolt", [
            "sql",
            "-q",
            "INSERT INTO models (slug, display_name, provider, api, tier, context_window, max_output_tokens, capabilities) VALUES ('meta/muse-glimmer-30b', 'Muse Glimmer', 'openrouter', 'openai-completions', 1, 131072, 32768, '[\"reasoning\"]'), ('qwen/qwen3-next-80b-a3b-instruct', 'Qwen3 Next', 'openrouter', 'openai-completions', 1, 262144, 262144, '[\"reasoning\"]')",
          ], { cwd: repository, label: "seed existing catalog rows" });
        }
        await runChecked("dolt", [
          "sql",
          "-q",
          `UPDATE models SET active = FALSE WHERE slug IN (${slugs})`,
        ], { cwd: repository, label: "disable rows in disposable catalog" });
        await runChecked("dolt", ["sql"], {
          cwd: repository,
          input: await readFile(
            new URL("migrations/024_models_reasoning_effort.sql", schemaDir),
            "utf8",
          ),
          label: "reapply reasoning effort migration",
        });
        const rows = await queryRows(repository, query, undefined);
        assert.deepEqual(
          rows.map((r) => [r.slug, Number(r.reasoning_effort_control)]),
          catalogExpected,
        );
        assert.ok(rows.every((r) => Number(r.active) === 0));
        const limits = await queryRows(
          repository,
          "SELECT slug, max_output_tokens FROM models WHERE slug IN ('meta/muse-glimmer-30b', 'qwen/qwen3-next-80b-a3b-instruct') ORDER BY slug",
          undefined,
        );
        assert.deepEqual(
          limits.map((r) => [r.slug, Number(r.max_output_tokens)]),
          [
            ["meta/muse-glimmer-30b", 16_384],
            ["qwen/qwen3-next-80b-a3b-instruct", 16_384],
          ],
        );
      },
    );
  }
});

async function assertOmlxDefaultState(
  repository: string,
  expectedActive: number,
): Promise<void> {
  const rows = await queryRows(
    repository,
    `SELECT slug, display_name, provider, api, base_url, tier, context_window,
            max_output_tokens, cost_input, cost_output, cost_cache_read,
            cost_cache_write, reasoning, capabilities, architecture,
            total_params_b, active_params_b, recommended_quant,
            resident_ram_gib, reasoning_effort_control, active
     FROM models WHERE slug = '${omlxDefault}'`,
    undefined,
  );
  const actual = rows.map((row) => [
    row.slug,
    row.display_name,
    row.provider,
    row.api,
    row.base_url,
    Number(row.tier),
    Number(row.context_window),
    Number(row.max_output_tokens),
    String(row.cost_input),
    String(row.cost_output),
    String(row.cost_cache_read),
    String(row.cost_cache_write),
    Number(row.reasoning),
    typeof row.capabilities === "string"
      ? JSON.parse(row.capabilities)
      : row.capabilities,
    row.architecture,
    Number(row.total_params_b),
    Number(row.active_params_b),
    row.recommended_quant,
    Number(row.resident_ram_gib),
    Number(row.reasoning_effort_control),
    Number(row.active),
  ]);
  assert.deepEqual(actual, [[
    omlxDefault,
    "Qwen3 Coder 30B-A3B 8-bit (oMLX)",
    "omlx",
    "openai-completions",
    "http://localhost:8000/v1",
    0,
    262144,
    8192,
    "0.000000",
    "0.000000",
    "0.000000",
    "0.000000",
    0,
    ["text", "code", "tools", "long-context"],
    "moe",
    30.5,
    3.0,
    "8bit",
    32.0,
    0,
    expectedActive,
  ]]);
}

async function assertSlugAbsent(
  repository: string,
  slug: string,
): Promise<void> {
  const rows = await queryRows(
    repository,
    `SELECT slug FROM models WHERE slug = '${slug}'`,
    undefined,
  );
  if (rows.length !== 0) {
    throw new Error(
      `Expected ${slug} to be absent, got ${JSON.stringify(rows)}`,
    );
  }
}

test("fresh catalog activates oMLX Qwen3-Coder and omits superseded llama.cpp rows", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  await withSchemaRepository(
    schemaDir,
    [...plan.current, ...plan.catalog],
    "fresh local model catalog",
    undefined,
    async (repository) => {
      await assertOmlxDefaultState(repository, 1);
      await assertSlugAbsent(repository, qwen);
      await assertSlugAbsent(repository, deepSeek);
    },
  );
});

test("historical replay plus migration 032 activates oMLX Qwen3-Coder, transfers predecessor deactivation, omits superseded llama.cpp rows, and is idempotent", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  const migrationIndex = plan.migrations.indexOf(omlxMigration);
  assert.ok(migrationIndex >= 0, `Missing ${omlxMigration}`);
  const migrationSql = await readFile(
    new URL(omlxMigration, schemaDir),
    "utf8",
  );
  await withSchemaRepository(
    schemaDir,
    [...plan.history, ...plan.migrations],
    "migrated local model catalog",
    undefined,
    async (repository) => {
      await assertOmlxDefaultState(repository, 1);
      await assertSlugAbsent(repository, qwen);
      await assertSlugAbsent(repository, deepSeek);
      await runChecked("dolt", [
        "sql",
        "-q",
        `UPDATE models SET active = FALSE WHERE slug = '${omlxDefault}'`,
      ], {
        cwd: repository,
        label: "disable oMLX default in disposable catalog",
      });
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: migrationSql,
        label: `reapply schema/${omlxMigration}`,
      });
      await assertOmlxDefaultState(repository, 0);
      await assertSlugAbsent(repository, qwen);
      await assertSlugAbsent(repository, deepSeek);
    },
  );
  await withSchemaRepository(
    schemaDir,
    [...plan.history, ...plan.migrations.slice(0, migrationIndex)],
    "migrated oMLX deactivation transfer",
    undefined,
    async (repository) => {
      await runChecked("dolt", [
        "sql",
        "-q",
        `UPDATE models SET active = FALSE WHERE slug = '${qwen}'`,
      ], {
        cwd: repository,
        label: "disable superseded llama.cpp Qwen row in disposable catalog",
      });
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: migrationSql,
        label: `apply schema/${omlxMigration} after llama.cpp deactivation`,
      });
      await assertOmlxDefaultState(repository, 0);
      await assertSlugAbsent(repository, qwen);
      await assertSlugAbsent(repository, deepSeek);
    },
  );
});

const sonnet55 = "claude-sonnet-5-5";
const kimiK31Pro = "moonshotai/kimi-k3.1-pro";
const hostedMigration =
  "migrations/023_models_openrouter_refresh.sql";
const expectedHostedRows = [
  [
    sonnet55,
    "anthropic",
    "2.000000",
    "10.000000",
    "0.100000",
    "2.500000",
    1000000,
    128000,
  ],
  [
    kimiK31Pro,
    "openrouter",
    "2.000000",
    "10.000000",
    "0.200000",
    "0.000000",
    1048576,
    943718,
  ],
];

async function assertHostedRows(
  repository: string,
  active: number,
): Promise<void> {
  const rows = await queryRows(
    repository,
    `SELECT slug, provider, cost_input, cost_output, cost_cache_read, cost_cache_write, context_window, max_output_tokens, active FROM models WHERE slug IN ('${sonnet55}', '${kimiK31Pro}') ORDER BY slug`,
    undefined,
  );
  const actual = rows.map((row) => [
    row.slug,
    row.provider,
    String(row.cost_input),
    String(row.cost_output),
    String(row.cost_cache_read),
    String(row.cost_cache_write),
    Number(row.context_window),
    Number(row.max_output_tokens),
    Number(row.active),
  ]);
  const expected = expectedHostedRows.map((row) => [...row, active]);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected hosted model rows ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

test("fresh catalog carries Sonnet 5.5 and Kimi K3.1 Pro", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  await withSchemaRepository(
    schemaDir,
    [...plan.current, ...plan.catalog],
    "fresh hosted model catalog",
    undefined,
    (repository) => assertHostedRows(repository, 1),
  );
});

test("historical replay plus migrations adds Sonnet 5.5 and Kimi K3.1 Pro and preserves operator deactivation", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  if (!plan.migrations.includes(hostedMigration)) {
    throw new Error(`Missing ${hostedMigration}`);
  }
  await withSchemaRepository(
    schemaDir,
    [...plan.history, ...plan.migrations],
    "migrated hosted model catalog",
    undefined,
    async (repository) => {
      await assertHostedRows(repository, 1);
      await runChecked("dolt", [
        "sql",
        "-q",
        `UPDATE models SET active = FALSE WHERE slug IN ('${sonnet55}', '${kimiK31Pro}')`,
      ], {
        cwd: repository,
        label: "disable hosted models in disposable catalog",
      });
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: await readFile(new URL(hostedMigration, schemaDir), "utf8"),
        label: `reapply schema/${hostedMigration}`,
      });
      await assertHostedRows(repository, 0);
    },
  );
});

const progressMigration =
  "migrations/017_models_claude_sonnet_5_5_progress_updates.sql";

async function assertSonnet55Capabilities(repository: string): Promise<void> {
  const rows = await queryRows(
    repository,
    `SELECT capabilities FROM models WHERE slug = '${sonnet55}'`,
    undefined,
  );
  const capabilities = rows.map((row) =>
    typeof row.capabilities === "string"
      ? JSON.parse(row.capabilities)
      : row.capabilities
  );
  const expected = [[
    "text",
    "code",
    "reasoning",
    "vision",
    "tools",
    "thinking",
    "thinking-progress-updates",
    "long-context",
  ]];
  if (JSON.stringify(capabilities) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected Sonnet 5.5 capabilities ${JSON.stringify(expected)}, got ${
        JSON.stringify(capabilities)
      }`,
    );
  }
}

test("fresh catalog marks Sonnet 5.5 for progress updates", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  await withSchemaRepository(
    schemaDir,
    [...plan.current, ...plan.catalog],
    "fresh progress-update catalog",
    undefined,
    assertSonnet55Capabilities,
  );
});

test("historical replay plus migrations marks Sonnet 5.5 for progress updates, idempotently", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  if (!plan.migrations.includes(progressMigration)) {
    throw new Error(`Missing ${progressMigration}`);
  }
  await withSchemaRepository(
    schemaDir,
    [...plan.history, ...plan.migrations],
    "migrated progress-update catalog",
    undefined,
    async (repository) => {
      await assertSonnet55Capabilities(repository);
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: await readFile(new URL(progressMigration, schemaDir), "utf8"),
        label: `reapply schema/${progressMigration}`,
      });
      await assertSonnet55Capabilities(repository);
    },
  );
});

const haiku55 = "claude-haiku-5-5";
const haikuMigration = "migrations/018_models_claude_haiku_5_5.sql";

async function assertHaiku55Row(
  repository: string,
  active: number,
): Promise<void> {
  const rows = await queryRows(
    repository,
    `SELECT slug, provider, api, tier, cost_input, cost_output, cost_cache_read, cost_cache_write, context_window, max_output_tokens, capabilities, active FROM models WHERE slug = '${haiku55}'`,
    undefined,
  );
  const actual = rows.map((row) => [
    row.slug,
    row.provider,
    row.api,
    Number(row.tier),
    String(row.cost_input),
    String(row.cost_output),
    String(row.cost_cache_read),
    String(row.cost_cache_write),
    Number(row.context_window),
    Number(row.max_output_tokens),
    typeof row.capabilities === "string"
      ? JSON.parse(row.capabilities)
      : row.capabilities,
    Number(row.active),
  ]);
  const expected = [[
    haiku55,
    "anthropic",
    "anthropic-messages",
    1,
    "0.500000",
    "2.500000",
    "0.050000",
    "0.625000",
    1000000,
    128000,
    ["text", "code", "reasoning", "vision", "tools", "thinking", "long-context"],
    active,
  ]];
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected Haiku 5.5 row ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

test("fresh catalog carries Haiku 5.5 at the over-100K price tier", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  await withSchemaRepository(
    schemaDir,
    [...plan.current, ...plan.catalog],
    "fresh Haiku 5.5 catalog",
    undefined,
    (repository) => assertHaiku55Row(repository, 1),
  );
});

test("historical replay plus migrations adds Haiku 5.5 and preserves operator deactivation", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  if (!plan.migrations.includes(haikuMigration)) {
    throw new Error(`Missing ${haikuMigration}`);
  }
  await withSchemaRepository(
    schemaDir,
    [...plan.history, ...plan.migrations],
    "migrated Haiku 5.5 catalog",
    undefined,
    async (repository) => {
      await assertHaiku55Row(repository, 1);
      await runChecked("dolt", [
        "sql",
        "-q",
        `UPDATE models SET active = FALSE WHERE slug = '${haiku55}'`,
      ], {
        cwd: repository,
        label: "disable Haiku 5.5 in disposable catalog",
      });
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: await readFile(new URL(haikuMigration, schemaDir), "utf8"),
        label: `reapply schema/${haikuMigration}`,
      });
      await assertHaiku55Row(repository, 0);
    },
  );
});

// ── the first catalog trim: migration 020 ────────────────────────────────────

const flash1017 = "deepseek/deepseek-v4.1-flash-1017";
const glm53 = "z-ai/glm-5.3";
const trimMigration =
  "migrations/020_models_deepseek_v4_1_flash_1017_and_glm_5_3.sql";

// Every slug migration 020 removes, in the order the migration groups them:
// provider = 'ollama', then already-inactive rows, then superseded generations.
const deletedSlugs = [
  // ollama (15)
  "deepseek-r1:32b",
  "gemma4",
  "gemma4:26b",
  "gemma4:e2b",
  "gpt-oss-120b",
  "laguna-xs-2.1",
  "laguna-xs.2",
  "mistral-small-4-119b-a6b",
  "mistral-small:24b-instruct-2501-q4_K_M",
  "muse-glimmer:30b",
  "qwen3-coder-next-80b-a3b",
  "qwen3:30b-a3b",
  "qwen3:32b",
  "qwen3.5-122b-a10b",
  "qwen3.6:35b-a3b",
  // already inactive, non-ollama (21)
  "claude-acp/claude-fable-5",
  "claude-opus-4-5",
  "claude-opus-4-8",
  "claude-sonnet-4-6",
  "cursor-agent/composer-2.0",
  "deepseek/deepseek-v4-flash",
  "gemini-2.5-flash",
  "gemini-2.5-pro",
  "gemini-3.5-flash",
  "gpt-5.3-codex",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.5",
  "grok-4.5",
  "grok-build/grok-4.6",
  "llama-cpp/deepseek-r1-32b",
  "mlx-community/Qwen3-Coder-30B-A3B-Instruct-8bit",
  "mlx-community/Qwen3.5-4B-8bit",
  "nvidia/nemotron-3-ultra-550b-a55b",
  "tencent/hy3",
  "z-ai/glm-5.2",
  // superseded generations still active (13)
  "claude-haiku-4-5-20251001",
  "claude-sonnet-5",
  "deepseek/deepseek-chat",
  "deepseek/deepseek-v3.1-terminus",
  "deepseek/deepseek-v4.1-flash",
  "gemini-3.6-flash",
  "gemini-3.7-flash",
  "grok-4.3",
  "meta-llama/llama-3.3-70b-instruct",
  "moonshotai/kimi-k2-0905",
  "x-ai/grok-4.3",
  "z-ai/glm-4.5",
  "z-ai/glm-4.5-air",
];

const expectedTrimRows = [
  [
    flash1017,
    "openrouter",
    "openai-completions",
    1,
    "0.150000",
    "0.600000",
    "0.003000",
    "0.000000",
    1048576,
    393216,
    ["text", "code", "reasoning", "long-context"],
  ],
  [
    glm53,
    "openrouter",
    "openai-completions",
    1,
    "0.069900",
    "1.400000",
    "0.068900",
    "0.000000",
    1048576,
    943718,
    ["text", "code", "reasoning", "long-context"],
  ],
];

async function assertTrimRows(
  repository: string,
  active: number,
  slugs = [flash1017, glm53],
): Promise<void> {
  const rows = await queryRows(
    repository,
    `SELECT slug, provider, api, tier, cost_input, cost_output, cost_cache_read, cost_cache_write, context_window, max_output_tokens, capabilities, active FROM models WHERE slug IN (${slugs.map((slug) => `'${slug}'`).join(", ")}) ORDER BY slug`,
    undefined,
  );
  const actual = rows.map((row) => [
    row.slug,
    row.provider,
    row.api,
    Number(row.tier),
    String(row.cost_input),
    String(row.cost_output),
    String(row.cost_cache_read),
    String(row.cost_cache_write),
    Number(row.context_window),
    Number(row.max_output_tokens),
    typeof row.capabilities === "string"
      ? JSON.parse(row.capabilities)
      : row.capabilities,
    Number(row.active),
  ]);
  // The query orders by slug, so sort the expectation the same way.
  const expected = expectedTrimRows.filter(([slug]) => slugs.includes(String(slug))).sort((a, b) =>
    String(a[0]).localeCompare(String(b[0]))
  ).map((row) => [...row, active]);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected trimmed model rows ${JSON.stringify(expected)}, got ${
        JSON.stringify(actual)
      }`,
    );
  }
}

/** No deleted slug may remain, and no provider = 'ollama' row may remain. */
async function assertTrimRemovals(repository: string): Promise<void> {
  const remaining = await queryRows(
    repository,
    `SELECT slug FROM models WHERE slug IN (${
      deletedSlugs.map((slug) => `'${slug}'`).join(", ")
    }) ORDER BY slug`,
    undefined,
  );
  if (remaining.length !== 0) {
    throw new Error(
      `Deleted slugs still present: ${
        remaining.map((row) => row.slug).join(", ")
      }`,
    );
  }
  const ollama = await queryRows(
    repository,
    "SELECT slug FROM models WHERE provider = 'ollama' ORDER BY slug",
    undefined,
  );
  if (ollama.length !== 0) {
    throw new Error(
      `Ollama rows still present: ${
        ollama.map((row) => row.slug).join(", ")
      }`,
    );
  }
}

test("fresh catalog retains GLM 5.3 and omits the trimmed rows", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  await withSchemaRepository(
    schemaDir,
    [...plan.current, ...plan.catalog],
    "fresh trimmed catalog",
    undefined,
    async (repository) => {
      await assertTrimRows(repository, 1, [glm53]);
      await assertTrimRemovals(repository);
    },
  );
});

test("historical replay plus migrations adds the trimmed-in rows and removes the trimmed-out rows", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  if (!plan.migrations.includes(trimMigration)) {
    throw new Error(`Missing ${trimMigration}`);
  }
  await withSchemaRepository(
    schemaDir,
    [...plan.history, ...plan.migrations],
    "migrated trimmed catalog",
    undefined,
    async (repository) => {
      await assertTrimRows(repository, 1);
      await assertTrimRemovals(repository);
      // Operator deactivation survives a re-apply, as the earlier model
      // migrations' tests assert.
      await runChecked("dolt", [
        "sql",
        "-q",
        `UPDATE models SET active = FALSE WHERE slug IN ('${flash1017}', '${glm53}')`,
      ], {
        cwd: repository,
        label: "disable trimmed-in models in disposable catalog",
      });
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: await readFile(new URL(trimMigration, schemaDir), "utf8"),
        label: `reapply schema/${trimMigration}`,
      });
      await assertTrimRows(repository, 0);
      await assertTrimRemovals(repository);
    },
  );
});

// Current OpenRouter prices and limits must agree on fresh and migrated installs.
const refreshMigration = "migrations/023_models_openrouter_refresh.sql";
const refreshRows = [
  ["deepseek/deepseek-v4-pro-0813", 2, "0.115000", "4.000000", "0.110000", 1048576, 943718],
  ["meta/muse-spark-1.3", 2, "1.250000", "4.250000", "0.150000", 1048576, 943718],
  ["minimax/minimax-m3", 2, "0.300000", "1.200000", "0.060000", 1048576, 512000],
  ["mistralai/mistral-small-2603", 1, "0.150000", "0.600000", "0.015000", 262144, 209715],
  ["moonshotai/kimi-k3.1-pro", 2, "2.000000", "10.000000", "0.200000", 1048576, 943718],
  ["qwen/qwen3-coder-next", 1, "0.120000", "0.800000", "0.070000", 262144, 235929],
  ["x-ai/grok-4.7", 2, "2.000000", "6.000000", "0.500000", 500000, 450000],
];
const refreshRemoved = [
  "moonshotai/kimi-k3",
  "deepseek/deepseek-r1",
  "x-ai/grok-4.6",
  "meta/muse-spark-1.2",
  "minimax/minimax-m1",
  "mistralai/mistral-small-3.2-24b-instruct",
  "qwen/qwen3-coder",
  "qwen/qwen3-coder-plus",
  "qwen/qwen3-max",
  "minimax/minimax-01",
  "tencent/hunyuan-a13b-instruct",
];
const refreshSlugsSql = refreshRows.map(([slug]) => `'${slug}'`).join(", ");

async function assertOpenRouterRefresh(repository: string, active: number): Promise<void> {
  const rows = await queryRows(
    repository,
    `SELECT slug, provider, tier, cost_input, cost_output, cost_cache_read, cost_cache_write, context_window, max_output_tokens, architecture, total_params_b, active_params_b, recommended_quant, resident_ram_gib, active FROM models WHERE slug IN (${refreshSlugsSql}) ORDER BY slug`,
    undefined,
  );
  const actual = rows.map((row) => [
    row.slug, Number(row.tier), String(row.cost_input), String(row.cost_output),
    String(row.cost_cache_read), Number(row.context_window), Number(row.max_output_tokens),
    row.provider, String(row.cost_cache_write), row.architecture, row.total_params_b,
    row.active_params_b, row.recommended_quant, row.resident_ram_gib, Number(row.active),
  ]);
  const expected = refreshRows.map((row) => [
    ...row, "openrouter", "0.000000", null, null, null, null, null, active,
  ]);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Expected refreshed rows ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
  for (const slug of refreshRemoved) await assertSlugAbsent(repository, slug);
}

const qwenNext = "qwen/qwen3-next-80b-a3b-instruct";

async function assertQwenNextPresent(repository: string): Promise<void> {
  const rows = await queryRows(repository,
    `SELECT slug FROM models WHERE slug = '${qwenNext}'`, undefined);
  if (rows.length !== 1) throw new Error("Qwen3 Next 80B Instruct must remain in the catalog");
}

test("fresh catalog carries all seven OpenRouter replacements and retains Qwen3 Next", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  await withSchemaRepository(schemaDir, [...plan.current, ...plan.catalog],
    "fresh OpenRouter refresh", undefined, async (repository) => {
      await assertOpenRouterRefresh(repository, 1);
      await assertQwenNextPresent(repository);
    });
});

test("migration 023 transfers predecessor deactivation to its replacement and removes the predecessor", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  const migrationIndex = plan.migrations.indexOf(refreshMigration);
  if (migrationIndex < 0) throw new Error(`Missing ${refreshMigration}`);
  const predecessor = "moonshotai/kimi-k3";
  await withSchemaRepository(schemaDir,
    [...plan.history, ...plan.migrations.slice(0, migrationIndex)],
    "migrated OpenRouter predecessor deactivation", undefined, async (repository) => {
      const before = await queryRows(repository,
        `SELECT slug FROM models WHERE slug = '${predecessor}'`, undefined);
      if (before.length !== 1) throw new Error("Kimi predecessor must exist before migration 023");
      await assertSlugAbsent(repository, kimiK31Pro);
      await runChecked("dolt", ["sql", "-q",
        `UPDATE models SET active = FALSE WHERE slug = '${predecessor}'`],
        { cwd: repository, label: "disable predecessor in disposable catalog" });
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: await readFile(new URL(refreshMigration, schemaDir), "utf8"),
        label: `apply schema/${refreshMigration}`,
      });
      const after = await queryRows(repository,
        `SELECT slug, active FROM models WHERE slug = '${kimiK31Pro}'`, undefined);
      if (after.length !== 1 || Number(after[0]?.active) !== 0) {
        throw new Error(`Expected inactive Kimi replacement, got ${JSON.stringify(after)}`);
      }
      await assertSlugAbsent(repository, predecessor);
    });
});

for (const qwenNextPresent of [false, true]) {
  test(`migration 023 refreshes OpenRouter rows idempotently and preserves operator deactivation with Qwen3 Next ${qwenNextPresent ? "present" : "absent"}`, async () => {
    const plan = await readSchemaApplyPlan(schemaDir);
    assertSchemaApplyPlan(plan);
    const migrationIndex = plan.migrations.indexOf(refreshMigration);
    if (migrationIndex < 0) throw new Error(`Missing ${refreshMigration}`);
    const migrationSql = await readFile(new URL(refreshMigration, schemaDir), "utf8");
    const assertQwenNextState = qwenNextPresent
      ? assertQwenNextPresent
      : (repository: string) => assertSlugAbsent(repository, qwenNext);
    await withSchemaRepository(schemaDir,
      [...plan.history, ...plan.migrations.slice(0, migrationIndex)],
      "migrated OpenRouter refresh", undefined, async (repository) => {
        // Historical replay does not seed this fresh-catalog-only row.
        await assertSlugAbsent(repository, qwenNext);
        if (qwenNextPresent) {
          await runChecked("dolt", ["sql", "-q",
            `INSERT INTO models (slug, display_name, provider, api, tier, context_window, max_output_tokens, capabilities)
             VALUES ('${qwenNext}', 'Qwen3 Next 80B Instruct', 'openrouter', 'openai-completions', 1, 131072, 32768, '["text"]')`],
            { cwd: repository, label: "seed existing Qwen3 Next row in disposable catalog" });
        }
        await assertQwenNextState(repository);
        await runChecked("dolt", ["sql"], {
          cwd: repository,
          input: migrationSql,
          label: `apply schema/${refreshMigration}`,
        });
        await assertOpenRouterRefresh(repository, 1);
        await assertQwenNextState(repository);
        await runChecked("dolt", ["sql", "-q",
          `UPDATE models SET active = FALSE WHERE slug IN (${refreshSlugsSql})`],
          { cwd: repository, label: "disable refreshed models in disposable catalog" });
        await runChecked("dolt", ["sql"], {
          cwd: repository,
          input: migrationSql,
          label: `reapply schema/${refreshMigration}`,
        });
        await assertOpenRouterRefresh(repository, 0);
        await assertQwenNextState(repository);
      });
  });
}

// ── Codex ChatGPT GPT-6.2 generation: migration 030 ──────────────────────────

const codexGpt62Migration = "migrations/030_models_codex_gpt62_generation.sql";
const codexGpt62Rows = [
  ["codex-chatgpt/gpt-6.2-astra", "GPT-6.2 Astra (Codex)", 2, 272000, 128000],
  ["codex-chatgpt/gpt-6.2-sol", "GPT-6.2 Sol (Codex)", 2, 500000, 128000],
] as const;
const codexGpt62Retained = [
  "codex-chatgpt/gpt-6.1-terra",
  "codex-chatgpt/gpt-6-luna",
] as const;
const codexGpt62Superseded = [
  "codex-chatgpt/gpt-6-astra",
  "codex-chatgpt/gpt-6.1-sol",
] as const;
const codexGpt62SlugsSql = codexGpt62Rows.map(([slug]) => `'${slug}'`).join(", ");
const codexExpectedCapabilities = [
  "text",
  "code",
  "reasoning",
  "vision",
  "tools",
  "thinking",
  "long-context",
  "fast-speed",
];

async function assertCodexGpt62State(
  repository: string,
  active: number,
): Promise<void> {
  const rows = await queryRows(
    repository,
    `SELECT slug, display_name, provider, api, base_url, tier, context_window, max_output_tokens, cost_input, cost_output, cost_cache_read, cost_cache_write, reasoning, capabilities, reasoning_effort_control, active FROM models WHERE slug IN (${codexGpt62SlugsSql}) ORDER BY slug`,
    undefined,
  );
  const actual = rows.map((row) => [
    row.slug,
    row.display_name,
    row.provider,
    row.api,
    row.base_url,
    Number(row.tier),
    Number(row.context_window),
    Number(row.max_output_tokens),
    String(row.cost_input),
    String(row.cost_output),
    String(row.cost_cache_read),
    String(row.cost_cache_write),
    Number(row.reasoning),
    typeof row.capabilities === "string"
      ? JSON.parse(row.capabilities)
      : row.capabilities,
    Number(row.reasoning_effort_control),
    Number(row.active),
  ]);
  const expected = codexGpt62Rows.map(([slug, displayName, tier, ctx, out]) => [
    slug,
    displayName,
    "codex-chatgpt",
    "acp",
    "acp",
    tier,
    ctx,
    out,
    "0.000000",
    "0.000000",
    "0.000000",
    "0.000000",
    1,
    codexExpectedCapabilities,
    1,
    active,
  ]);
  assert.deepEqual(actual, expected);
  for (const slug of codexGpt62Superseded) {
    await assertSlugAbsent(repository, slug);
  }
  const retained = await queryRows(
    repository,
    `SELECT slug FROM models WHERE slug IN (${
      codexGpt62Retained.map((s) => `'${s}'`).join(", ")
    }) ORDER BY slug`,
    undefined,
  );
  assert.deepEqual(
    retained.map((r) => r.slug),
    [...codexGpt62Retained].sort(),
  );
}

test("fresh catalog carries Codex GPT-6.2 Astra and Sol, retains Terra and Luna, and omits superseded rows", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  await withSchemaRepository(
    schemaDir,
    [...plan.current, ...plan.catalog],
    "fresh Codex GPT-6.2 catalog",
    undefined,
    (repository) => assertCodexGpt62State(repository, 1),
  );
});

test("migration 030 transfers predecessor deactivation for Astra and Sol, keeps Terra and Luna unchanged, removes superseded Codex rows, and is idempotent", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  const migrationIndex = plan.migrations.indexOf(codexGpt62Migration);
  assert.ok(migrationIndex >= 0, `Missing ${codexGpt62Migration}`);
  const migrationSql = await readFile(
    new URL(codexGpt62Migration, schemaDir),
    "utf8",
  );
  const retainedSql = `SELECT slug, display_name, provider, api, base_url, tier,
    context_window, max_output_tokens, cost_input, cost_output, cost_cache_read,
    cost_cache_write, reasoning, capabilities, reasoning_effort_control, active
    FROM models WHERE slug IN (${
    codexGpt62Retained.map((s) => `'${s}'`).join(", ")
  }) ORDER BY slug`;
  await withSchemaRepository(
    schemaDir,
    [...plan.history, ...plan.migrations.slice(0, migrationIndex)],
    "migrated Codex GPT-6.2 Astra deactivation",
    undefined,
    async (repository) => {
      const beforeRetained = await queryRows(repository, retainedSql, undefined);
      await runChecked("dolt", [
        "sql",
        "-q",
        "UPDATE models SET active = FALSE WHERE slug = 'codex-chatgpt/gpt-6-astra'",
      ], {
        cwd: repository,
        label: "disable superseded Codex Astra row in disposable catalog",
      });
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: migrationSql,
        label: `apply schema/${codexGpt62Migration}`,
      });
      const states = await queryRows(
        repository,
        `SELECT slug, active FROM models WHERE slug IN (${codexGpt62SlugsSql}) ORDER BY slug`,
        undefined,
      );
      assert.deepEqual(
        states.map((r) => [r.slug, Number(r.active)]),
        [
          ["codex-chatgpt/gpt-6.2-astra", 0],
          ["codex-chatgpt/gpt-6.2-sol", 1],
        ],
      );
      const afterRetained = await queryRows(repository, retainedSql, undefined);
      assert.deepEqual(afterRetained, beforeRetained);
      for (const slug of codexGpt62Superseded) {
        await assertSlugAbsent(repository, slug);
      }
      await runChecked("dolt", [
        "sql",
        "-q",
        `UPDATE models SET active = FALSE WHERE slug IN (${codexGpt62SlugsSql})`,
      ], {
        cwd: repository,
        label: "disable Codex GPT-6.2 rows in disposable catalog",
      });
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: migrationSql,
        label: `reapply schema/${codexGpt62Migration}`,
      });
      await assertCodexGpt62State(repository, 0);
    },
  );
  await withSchemaRepository(
    schemaDir,
    [...plan.history, ...plan.migrations.slice(0, migrationIndex)],
    "migrated Codex GPT-6.2 Sol deactivation",
    undefined,
    async (repository) => {
      await runChecked("dolt", [
        "sql",
        "-q",
        "UPDATE models SET active = FALSE WHERE slug = 'codex-chatgpt/gpt-6.1-sol'",
      ], {
        cwd: repository,
        label: "disable superseded Codex Sol row in disposable catalog",
      });
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: migrationSql,
        label: `apply schema/${codexGpt62Migration} for Sol transfer`,
      });
      const states = await queryRows(
        repository,
        `SELECT slug, active FROM models WHERE slug IN (${codexGpt62SlugsSql}) ORDER BY slug`,
        undefined,
      );
      assert.deepEqual(
        states.map((r) => [r.slug, Number(r.active)]),
        [
          ["codex-chatgpt/gpt-6.2-astra", 1],
          ["codex-chatgpt/gpt-6.2-sol", 0],
        ],
      );
    },
  );
});

// ── Codex ChatGPT GPT-6.3 Astra: migration 034 ───────────────────────────────

const codexGpt63Migration = "migrations/034_models_codex_gpt63_astra.sql";
const codexGpt63Slug = "codex-chatgpt/gpt-6.3-astra";
const codexGpt63Retained = [
  "codex-chatgpt/gpt-6.2-astra",
  "codex-chatgpt/gpt-6.2-sol",
  "codex-chatgpt/gpt-6.1-terra",
  "codex-chatgpt/gpt-6-luna",
] as const;

function asNumberOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

async function assertCodexGpt63State(
  repository: string,
  active: number,
): Promise<void> {
  const rows = await queryRows(
    repository,
    `SELECT slug, display_name, provider, api, base_url, tier, context_window,
            max_output_tokens, cost_input, cost_output, cost_cache_read,
            cost_cache_write, reasoning, capabilities, architecture,
            total_params_b, active_params_b, recommended_quant,
            resident_ram_gib, reasoning_effort_control, active
     FROM models WHERE slug = '${codexGpt63Slug}'`,
    undefined,
  );
  const actual = rows.map((row) => [
    row.slug,
    row.display_name,
    row.provider,
    row.api,
    row.base_url,
    Number(row.tier),
    Number(row.context_window),
    Number(row.max_output_tokens),
    row.cost_input === null || row.cost_input === undefined
      ? null
      : Number(row.cost_input),
    row.cost_output === null || row.cost_output === undefined
      ? null
      : Number(row.cost_output),
    row.cost_cache_read === null || row.cost_cache_read === undefined
      ? null
      : Number(row.cost_cache_read),
    row.cost_cache_write === null || row.cost_cache_write === undefined
      ? null
      : Number(row.cost_cache_write),
    row.reasoning === null || row.reasoning === undefined
      ? null
      : Number(row.reasoning),
    typeof row.capabilities === "string"
      ? JSON.parse(row.capabilities)
      : row.capabilities,
    row.architecture ?? null,
    row.total_params_b ?? null,
    row.active_params_b ?? null,
    row.recommended_quant ?? null,
    row.resident_ram_gib ?? null,
    row.reasoning_effort_control === null ||
      row.reasoning_effort_control === undefined
      ? null
      : Number(row.reasoning_effort_control),
    row.active === null || row.active === undefined
      ? null
      : Number(row.active),
  ]);
  assert.deepEqual(actual, [[
    codexGpt63Slug,
    "GPT-6.3 Astra (Codex)",
    "codex-chatgpt",
    "acp",
    "acp",
    2,
    272000,
    128000,
    0,
    0,
    0,
    0,
    1,
    codexExpectedCapabilities,
    null,
    null,
    null,
    null,
    null,
    1,
    active,
  ]]);
  const retained = await queryRows(
    repository,
    `SELECT slug FROM models WHERE slug IN (${
      codexGpt63Retained.map((s) => `'${s}'`).join(", ")
    }) ORDER BY slug`,
    undefined,
  );
  assert.deepEqual(
    retained.map((r) => r.slug),
    [...codexGpt63Retained].sort(),
  );
}

test("fresh catalog carries Codex GPT-6.3 Astra alongside GPT-6.2 Astra and existing Codex rows", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  const retainedSql = `SELECT slug, display_name, provider, api, base_url, tier,
    context_window, max_output_tokens, cost_input, cost_output, cost_cache_read,
    cost_cache_write, reasoning, capabilities, architecture, total_params_b,
    active_params_b, recommended_quant, resident_ram_gib,
    reasoning_effort_control, active
    FROM models WHERE slug IN (${
    codexGpt63Retained.map((s) => `'${s}'`).join(", ")
  }) ORDER BY slug`;
  let migratedRetained: Record<string, unknown>[] = [];
  await withSchemaRepository(
    schemaDir,
    [...plan.history, ...plan.migrations],
    "fully migrated Codex catalog for fresh comparison",
    undefined,
    async (repository) => {
      migratedRetained = await queryRows(repository, retainedSql, undefined);
    },
  );
  await withSchemaRepository(
    schemaDir,
    [...plan.current, ...plan.catalog],
    "fresh Codex GPT-6.3 Astra catalog",
    undefined,
    async (repository) => {
      await assertCodexGpt63State(repository, 1);
      const freshRetained = await queryRows(repository, retainedSql, undefined);
      assert.deepEqual(freshRetained, migratedRetained);
      assert.equal(freshRetained.length, codexGpt63Retained.length);
      for (const row of freshRetained) {
        assert.equal(row.provider, "codex-chatgpt");
        assert.equal(row.api, "acp");
        assert.equal(row.base_url, "acp");
        assert.equal(asNumberOrNull(row.cost_input), 0);
        assert.equal(asNumberOrNull(row.cost_output), 0);
        assert.equal(asNumberOrNull(row.cost_cache_read), 0);
        assert.equal(asNumberOrNull(row.cost_cache_write), 0);
        assert.equal(asNumberOrNull(row.active), 1);
      }
    },
  );
});

test("migration 034 adds Codex GPT-6.3 Astra, keeps existing Codex rows unchanged, and preserves operator deactivation on reapply", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  const migrationIndex = plan.migrations.indexOf(codexGpt63Migration);
  assert.ok(migrationIndex >= 0, `Missing ${codexGpt63Migration}`);
  const migrationSql = await readFile(
    new URL(codexGpt63Migration, schemaDir),
    "utf8",
  );
  const retainedSql = `SELECT slug, display_name, provider, api, base_url, tier,
    context_window, max_output_tokens, cost_input, cost_output, cost_cache_read,
    cost_cache_write, reasoning, capabilities, architecture, total_params_b,
    active_params_b, recommended_quant, resident_ram_gib,
    reasoning_effort_control, active
    FROM models WHERE slug IN (${
    codexGpt63Retained.map((s) => `'${s}'`).join(", ")
  }) ORDER BY slug`;
  await withSchemaRepository(
    schemaDir,
    [...plan.history, ...plan.migrations.slice(0, migrationIndex)],
    "migrated Codex GPT-6.3 Astra catalog",
    undefined,
    async (repository) => {
      await assertSlugAbsent(repository, codexGpt63Slug);
      await runChecked("dolt", [
        "sql",
        "-q",
        "UPDATE models SET active = FALSE WHERE slug = 'codex-chatgpt/gpt-6-luna'",
      ], {
        cwd: repository,
        label: "disable one retained Codex row before migration 034 while keeping GPT-6.2 Astra active",
      });
      const beforeRetained = await queryRows(repository, retainedSql, undefined);
      assert.equal(
        asNumberOrNull(
          beforeRetained.find((r) => r.slug === "codex-chatgpt/gpt-6.2-astra")
            ?.active,
        ),
        1,
      );
      assert.equal(
        asNumberOrNull(
          beforeRetained.find((r) => r.slug === "codex-chatgpt/gpt-6-luna")
            ?.active,
        ),
        0,
      );
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: migrationSql,
        label: `apply schema/${codexGpt63Migration}`,
      });
      await assertCodexGpt63State(repository, 1);
      assert.deepEqual(
        await queryRows(repository, retainedSql, undefined),
        beforeRetained,
      );
      const driftSetClause = `display_name = 'stale',
        provider = 'stale-provider',
        api = 'stale-api',
        base_url = 'https://stale.invalid',
        tier = 0,
        context_window = 1000,
        max_output_tokens = 100,
        cost_input = 9.99,
        cost_output = 9.99,
        cost_cache_read = 9.99,
        cost_cache_write = 9.99,
        reasoning = FALSE,
        capabilities = '["text"]',
        architecture = 'dense',
        total_params_b = 7.0,
        active_params_b = 7.0,
        recommended_quant = 'Q4',
        resident_ram_gib = 8.0,
        reasoning_effort_control = FALSE`;
      await runChecked("dolt", [
        "sql",
        "-q",
        `UPDATE models SET ${driftSetClause} WHERE slug = '${codexGpt63Slug}'`,
      ], {
        cwd: repository,
        label: "drift all metadata on active Codex GPT-6.3 Astra row in disposable catalog",
      });
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: migrationSql,
        label: `reapply schema/${codexGpt63Migration} while active`,
      });
      await assertCodexGpt63State(repository, 1);
      assert.deepEqual(
        await queryRows(repository, retainedSql, undefined),
        beforeRetained,
      );
      await runChecked("dolt", [
        "sql",
        "-q",
        `UPDATE models SET ${driftSetClause}, active = FALSE WHERE slug = '${codexGpt63Slug}'`,
      ], {
        cwd: repository,
        label: "drift all metadata and disable Codex GPT-6.3 Astra while GPT-6.2 Astra remains active",
      });
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: migrationSql,
        label: `reapply schema/${codexGpt63Migration} while GPT-6.3 Astra is inactive and GPT-6.2 Astra is active`,
      });
      await assertCodexGpt63State(repository, 0);
      assert.deepEqual(
        await queryRows(repository, retainedSql, undefined),
        beforeRetained,
      );
      await runChecked("dolt", [
        "sql",
        "-q",
        `UPDATE models SET active = FALSE WHERE slug = 'codex-chatgpt/gpt-6.2-astra'; UPDATE models SET active = TRUE WHERE slug = '${codexGpt63Slug}'`,
      ], {
        cwd: repository,
        label: "disable GPT-6.2 Astra while GPT-6.3 Astra is active",
      });
      const beforePredecessorDisabledRetained = await queryRows(
        repository,
        retainedSql,
        undefined,
      );
      assert.equal(
        asNumberOrNull(
          beforePredecessorDisabledRetained.find(
            (r) => r.slug === "codex-chatgpt/gpt-6.2-astra",
          )?.active,
        ),
        0,
      );
      await runChecked("dolt", ["sql"], {
        cwd: repository,
        input: migrationSql,
        label: `reapply schema/${codexGpt63Migration} while GPT-6.3 Astra is active and GPT-6.2 Astra is inactive`,
      });
      await assertCodexGpt63State(repository, 1);
      assert.deepEqual(
        await queryRows(repository, retainedSql, undefined),
        beforePredecessorDisabledRetained,
      );
    },
  );
});


const flash1214 = "deepseek/deepseek-v4.1-flash-1214";
const flash1214Migration = "migrations/035_models_deepseek_flash_1214.sql";

test("fresh catalog includes the pinned DeepSeek Flash 1214 route", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  await withSchemaRepository(
    schemaDir,
    [...plan.current, ...plan.catalog],
    "fresh DeepSeek Flash catalog",
    undefined,
    async (repository) => {
      const rows = await queryRows(repository, `
        SELECT slug, provider, api, context_window, max_output_tokens,
               cost_input, cost_output, cost_cache_read, cost_cache_write,
               reasoning_effort_control, active
        FROM models WHERE slug = '${flash1214}'`, undefined);
      assert.deepEqual(rows.map((row) => [
        row.slug, row.provider, row.api, Number(row.context_window),
        Number(row.max_output_tokens), String(row.cost_input),
        String(row.cost_output), String(row.cost_cache_read),
        String(row.cost_cache_write), Number(row.reasoning_effort_control),
        Number(row.active),
      ]), [[
        flash1214, "openrouter", "openai-completions", 1048576, 943718,
        "0.150000", "0.600000", "0.003000", "0.000000", 1, 1,
      ]]);
      await assertSlugAbsent(repository, flash1017);
    },
  );
});

test("migration 035 preserves 1017 and the operator's activation choices", async () => {
  const plan = await readSchemaApplyPlan(schemaDir);
  assertSchemaApplyPlan(plan);
  const index = plan.migrations.indexOf(flash1214Migration);
  assert.ok(index >= 0, `Missing ${flash1214Migration}`);
  const sql = await readFile(new URL(flash1214Migration, schemaDir), "utf8");
  await withSchemaRepository(
    schemaDir,
    [...plan.history, ...plan.migrations.slice(0, index)],
    "upgrading DeepSeek Flash catalog",
    undefined,
    async (repository) => {
      const query = `SELECT slug, active FROM models
        WHERE slug IN ('${flash1017}', '${flash1214}') ORDER BY slug`;
      const activity = async () =>
        (await queryRows(repository, query, undefined)).map((row) => [
          row.slug, Number(row.active),
        ]);
      const setActive = (slug: string, active: boolean) =>
        runChecked("dolt", [
          "sql", "-q", `UPDATE models SET active = ${active} WHERE slug = '${slug}'`,
        ], { cwd: repository, label: "change disposable catalog activation" });
      const migrate = () =>
        runChecked("dolt", ["sql"], {
          cwd: repository, input: sql, label: flash1214Migration,
        });

      assert.deepEqual(await activity(), [[flash1017, 1]]);
      await setActive(flash1017, false);
      await migrate();
      assert.deepEqual(await activity(), [[flash1017, 0], [flash1214, 0]]);
      await setActive(flash1017, true);
      await migrate();
      assert.deepEqual(await activity(), [[flash1017, 1], [flash1214, 0]]);
    },
  );
});
