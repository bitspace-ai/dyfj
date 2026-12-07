-- Switch the Tier 0 local default from llama.cpp (Qwen3.6 35B-A3B on port
-- 8080) to oMLX (Qwen3 Coder 30B-A3B Instruct 8-bit on port 8000, BIT-1047).
--
-- The slug `mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit` and
-- `context_window` 262144 match the `id` and `max_model_len` observed from
-- `GET http://127.0.0.1:8000/v1/models` on a default oMLX installation with
-- `mlx-community/Qwen3-Coder-30B-A3B-Instruct-8bit` downloaded (exact values
-- depend on the operator's oMLX configuration and installed model).
-- `resident_ram_gib` (32.00) reflects the 8-bit weights footprint, excluding
-- KV-cache growth toward the 262,144-token ceiling.
--
-- `llama-cpp` remains a supported local provider in the adapter and egress
-- allowlist for non-Apple-Silicon / Linux hosts; operators on those hosts can
-- insert an explicit `llama-cpp` row and select it with `--model`, set
-- `[companion] default_model` in `~/.dyfj/config.toml`, or mark this oMLX row
-- `active = FALSE` to make their Tier 0 row the bare-turn fallback.
--
-- Following migrations 020, 022, 023, and 030:
-- - `active` is omitted from ON DUPLICATE KEY UPDATE so re-applying this
--   migration preserves an operator's explicit deactivation of the oMLX row.
-- - Any operator `active = FALSE` on `llama-cpp/qwen3.6-35b-a3b` transfers to
--   the replacement row before the superseded llama.cpp row is deleted.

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
    'mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit',
    'Qwen3 Coder 30B-A3B 8-bit (oMLX)',
    'omlx',
    'openai-completions',
    'http://localhost:8000/v1',
    0,
    262144,
    8192,
    0.000000,
    0.000000,
    0.000000,
    0.000000,
    FALSE,
    '["text","code","tools","long-context"]',
    'moe',
    30.50,
    3.00,
    '8bit',
    32.00,
    FALSE,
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

UPDATE models AS replacement
JOIN models AS predecessor ON
    replacement.slug = 'mlx-community--Qwen3-Coder-30B-A3B-Instruct-8bit'
    AND predecessor.slug = 'llama-cpp/qwen3.6-35b-a3b'
SET replacement.active = FALSE
WHERE predecessor.active = FALSE;

DELETE FROM models WHERE slug = 'llama-cpp/qwen3.6-35b-a3b';
