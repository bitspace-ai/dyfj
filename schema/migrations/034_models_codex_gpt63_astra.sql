-- Add GPT-6.3 Astra on the codex-chatgpt route alongside GPT-6.2 Astra.
--
-- SOURCED (docs and live 0.177.1 backend listing observed 2026-12-11; live
-- 0.177.3 ACP canary passed 2026-12-12). OpenAI's launch announcement
-- (openai.com/index/introducing-gpt-6-3-astra/), ChatGPT Learn release note
-- (learn.chatgpt.com/docs/whats-new/gpt-63-astra.md), the API model card
-- (developers.openai.com/api/docs/models/gpt-6.3-astra.md), and the live Codex
-- backend model listing returned to OpenAI Codex v0.177.1 (`models_cache.json`).
-- From those sources:
--
--   The Codex model ID in the live `0.177.1` listing is `gpt-6.3-astra`
--   (paired here with Workbench's `codex-chatgpt/` slug prefix convention).
--   Live Codex backend (`0.177.1`) reports `display_name: "GPT-6.3-Astra"`,
--   `context_window: 272000` (`max_context_window: 872000`),
--   `visibility: "list"`, and Fast service tier
--   (`service_tiers: [{"id": "priority", "name": "Fast"}]`), hence `fast-speed`.
--   GPT-6.3 Astra is rolling out in ChatGPT and Codex for Plus, Pro, Business,
--   Edu, and Enterprise users. The API model card lists 1,050,000 context
--   window (922,000 max input, 128,000 max output), reasoning effort levels
--   `low`, `medium`, `high`, `xhigh`, and `max`, and Fast mode (no Ultrafast
--   tier advertised).
--   In observed runs, `@openai/codex` `0.172.0` and `0.176.1` lacked
--   `gpt-6.3-astra` in `models_cache.json` and failed turns, whereas `0.177.1`
--   listed it and `0.177.3` passed a live ACP canary.
--
-- INFERRED, not sourced. `max_output_tokens` 128,000 is taken from the API
-- model card and inferred as route-effective on Codex. The remaining fields
-- copy `codex-chatgpt/gpt-6.2-astra` on the same route: provider
-- 'codex-chatgpt', api 'acp', base_url 'acp', tier 2, costs all 0
-- (zero cost columns encode subscription billing), reasoning,
-- reasoning_effort_control, the non-speed capabilities (`fast-speed` is
-- sourced from both the live Codex backend and the API card), and the NULL
-- architecture columns. Detailed sourcing and caveats are in
-- schema/catalog/VERIFICATION-2026-12-11.md.
--
-- `codex-chatgpt/gpt-6.2-astra` and the other existing `codex-chatgpt/*` rows
-- (`gpt-6.2-sol`, `gpt-6.1-terra`, `gpt-6-luna`) are retained alongside
-- `codex-chatgpt/gpt-6.3-astra`. Maintainer live canary passed on 2026-12-12
-- on `@agentclientprotocol/codex-acp` `2.14.1` (`@openai/codex` `0.177.3`),
-- reporting usable context window `258,400` (equal to 95% of `272,000`).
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
    'codex-chatgpt/gpt-6.3-astra',
    'GPT-6.3 Astra (Codex)',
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
-- `active` is deliberately absent above, as in migrations 020, 022, 023, and
-- 030: re-running this migration preserves an existing row's active state.
