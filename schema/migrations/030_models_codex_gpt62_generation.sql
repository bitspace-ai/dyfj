-- Move the codex-chatgpt route's Astra and Sol rows to the GPT-6.2 generation.
--
-- SOURCED. OpenAI's Codex models and pricing docs (both read 2026-12-01 from
-- learn.chatgpt.com/docs/models.md and learn.chatgpt.com/docs/pricing.md),
-- the bundled catalog in openai/codex `codex-rs/models-manager/models.json`
-- at tag `rust-v0.172.0` (the version pinned through
-- @agentclientprotocol/codex-acp 2.12.1), and the API model cards for
-- GPT-6.2 Astra and GPT-6.2 Sol. From those sources:
--
--   The two new slugs match the Codex model IDs exactly (`gpt-6.2-astra`,
--   `gpt-6.2-sol`), because the runner strips the `codex-chatgpt/` prefix and
--   passes the remainder as the Codex `model` value.
--   `gpt-6.2-sol` is priority 1 (Codex default: "Fast, go-to model for coding
--   and everyday work") and supersedes `gpt-6.1-sol`.
--   `gpt-6.2-astra` is priority 2 ("Our most capable model for complex coding
--   and professional work") and supersedes `gpt-6-astra`.
--   `gpt-6.1-terra` (priority 3) and `gpt-6-luna` (priority 7) remain current
--   in `models.json` and the Codex docs; neither has a newer release and both
--   rows are kept unchanged.
--   Both `gpt-6.2-astra` and `gpt-6.2-sol` advertise a Fast service tier
--   (`service_tiers: [{"id": "priority", "name": "Fast"}]`), hence `fast-speed`.
--   Both list `plus`, `pro`, `prolite`, `promax`, `business`, `team`,
--   `enterprise` and `edu` in `available_in_plans`, and declare
--   `minimal_client_version: "0.166.0"`, satisfied by the lockfile's
--   `@openai/codex` `0.172.0`.
--   Both `models.json` and the Codex models docs agree on the route's default
--   context window: 272,000 for `gpt-6.2-astra` and 500,000 for `gpt-6.2-sol`
--   (both list `max_context_window: 872,000` in `models.json`). The API model
--   cards list 1,050,000 context with 128,000 max output tokens; Codex does
--   not publish a per-route output limit.
--
-- INFERRED, not sourced. `max_output_tokens` 128,000 is taken from the API
-- model cards and inferred as route-effective on Codex. Each new row copies
-- these fields from its GPT-6 / GPT-6.1 predecessor on the same route rather
-- than from a provider statement: provider 'codex-chatgpt', api 'acp',
-- base_url 'acp', tier 2, costs all 0 (subscription-billed; receipts state
-- "USD cost not reported"), reasoning, reasoning_effort_control, the
-- non-speed capabilities (while `fast-speed` is sourced from `service_tiers`),
-- and the NULL architecture columns. Detailed sourcing and notes are in
-- schema/catalog/VERIFICATION-2026-12-01.md.
--
-- The two removals are DELETE, not active = FALSE, following the convention in
-- migrations 020, 022, and 023: `schema/current/001_structure.sql` declares no
-- foreign key to `models`, and the replacement rows inherit any operator
-- `active = FALSE` flag before the superseded rows are removed.
--   codex-chatgpt/gpt-6-astra  <- codex-chatgpt/gpt-6.2-astra
--   codex-chatgpt/gpt-6.1-sol  <- codex-chatgpt/gpt-6.2-sol
--
-- Tier semantics unchanged from 006: 0 local / 1 API light / 2 API heavy.

INSERT INTO models (
    slug,
    display_name,
    provider,
    api,
    base_url,
    tier,
    context_window,
    max_output_tokens,
    cost_input,
    cost_output,
    cost_cache_read,
    cost_cache_write,
    reasoning,
    capabilities,
    architecture,
    total_params_b,
    active_params_b,
    recommended_quant,
    resident_ram_gib,
    reasoning_effort_control,
    active
) VALUES (
    'codex-chatgpt/gpt-6.2-astra',
    'GPT-6.2 Astra (Codex)',
    'codex-chatgpt',
    'acp',
    'acp',
    2,
    272000,
    128000,
    0.000000,
    0.000000,
    0.000000,
    0.000000,
    TRUE,
    '["text","code","reasoning","vision","tools","thinking","long-context","fast-speed"]',
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    TRUE,
    TRUE
),
(
    'codex-chatgpt/gpt-6.2-sol',
    'GPT-6.2 Sol (Codex)',
    'codex-chatgpt',
    'acp',
    'acp',
    2,
    500000,
    128000,
    0.000000,
    0.000000,
    0.000000,
    0.000000,
    TRUE,
    '["text","code","reasoning","vision","tools","thinking","long-context","fast-speed"]',
    NULL,
    NULL,
    NULL,
    NULL,
    NULL,
    TRUE,
    TRUE
)
ON DUPLICATE KEY UPDATE
    `display_name` = VALUES(`display_name`),
    `provider` = VALUES(`provider`),
    `api` = VALUES(`api`),
    `base_url` = VALUES(`base_url`),
    `tier` = VALUES(`tier`),
    `context_window` = VALUES(`context_window`),
    `max_output_tokens` = VALUES(`max_output_tokens`),
    `cost_input` = VALUES(`cost_input`),
    `cost_output` = VALUES(`cost_output`),
    `cost_cache_read` = VALUES(`cost_cache_read`),
    `cost_cache_write` = VALUES(`cost_cache_write`),
    `reasoning` = VALUES(`reasoning`),
    `capabilities` = VALUES(`capabilities`),
    `architecture` = VALUES(`architecture`),
    `total_params_b` = VALUES(`total_params_b`),
    `active_params_b` = VALUES(`active_params_b`),
    `recommended_quant` = VALUES(`recommended_quant`),
    `resident_ram_gib` = VALUES(`resident_ram_gib`),
    `reasoning_effort_control` = VALUES(`reasoning_effort_control`);
-- `active` is deliberately absent above, as in migrations 020, 022 and 023:
-- re-running this migration preserves an existing replacement row's active
-- state. Before deleting predecessors, the UPDATE below transfers operator
-- deactivation from each superseded row to its replacement.

UPDATE models AS replacement
JOIN models AS predecessor ON
    (replacement.slug = 'codex-chatgpt/gpt-6.2-astra' AND predecessor.slug = 'codex-chatgpt/gpt-6-astra')
    OR (replacement.slug = 'codex-chatgpt/gpt-6.2-sol' AND predecessor.slug = 'codex-chatgpt/gpt-6.1-sol')
SET replacement.active = FALSE
WHERE predecessor.active = FALSE;

DELETE FROM models WHERE slug IN (
    'codex-chatgpt/gpt-6-astra',
    'codex-chatgpt/gpt-6.1-sol'
);
