# Catalog verification - 2026-12-01

Sources and figures behind the GPT-6.2 update to `codex-chatgpt/*` in
`001_models.sql` and `migrations/030_models_codex_gpt62_generation.sql`: adding
`codex-chatgpt/gpt-6.2-astra` and `codex-chatgpt/gpt-6.2-sol`, removing the
superseded `codex-chatgpt/gpt-6-astra` and `codex-chatgpt/gpt-6.1-sol` rows, and
retaining `codex-chatgpt/gpt-6.1-terra` and `codex-chatgpt/gpt-6-luna`.

The four `codex-chatgpt/*` catalog rows ship with `active = TRUE` and route
through the Codex ACP adapter on a ChatGPT sign-in (`provider = 'codex-chatgpt'`,
`api = 'acp'`, `base_url = 'acp'`), so every cost column is 0 because the route
is subscription-billed and reports no USD cost.

All sources below were read on 2026-12-01.

## Sources

- Bundled model catalog: `https://raw.githubusercontent.com/openai/codex/rust-v0.172.0/codex-rs/models-manager/models.json`
  (tag `rust-v0.172.0`, matching `@openai/codex` `0.172.0` in the root
  `package-lock.json` via `@agentclientprotocol/codex-acp` `2.12.1`).
- Codex models: `https://learn.chatgpt.com/docs/models.md`. No page date.
- Codex pricing: `https://learn.chatgpt.com/docs/pricing.md`. No page date.
- API model cards: `https://developers.openai.com/api/docs/models/gpt-6.2-astra.md`
  and `https://developers.openai.com/api/docs/models/gpt-6.2-sol.md`.

## Observed - the model set

In `openai/codex` `rust-v0.172.0` `models.json` and `learn.chatgpt.com/docs/models.md`:

- `gpt-6.2-sol` (priority 1, Codex default): "Fast, go-to model for coding and
  everyday work." Supersedes `gpt-6.1-sol` (priority 4).
- `gpt-6.2-astra` (priority 2): "Our most capable model for complex coding and
  professional work." Supersedes `gpt-6-astra` (priority 5).
- `gpt-6.1-terra` (priority 3): still the current Terra release; no 6.2 Terra
  exists. Retained unchanged.
- `gpt-6-luna` (priority 7): still the current Luna release; no 6.1 or 6.2 Luna
  exists in `models.json` or the Codex docs. Retained unchanged.

The slug suffix must equal the Codex model ID exactly. For catalog-selected
`--model codex-chatgpt/<id>` turns, `prototype/src/external-agent-runtime.ts`
strips the `codex-chatgpt/` prefix and passes `<id>` as the Codex `model`
value; the bare `--runner codex-chatgpt` fallback hard-codes `gpt-6.2-sol` /
`codex-chatgpt/gpt-6.2-sol` directly.

## Observed - context windows and output limits

| Codex model | `models.json` `context_window` (`max_context_window`) | Docs default context in Codex | API card context / max out | Row `context_window` |
| --- | --- | --- | --- | --- |
| `gpt-6.2-astra` | 272,000 (872,000) | 272,000 | 1,050,000 / 128,000 | 272,000 |
| `gpt-6.2-sol` | 500,000 (872,000) | 500,000 | 1,050,000 / 128,000 | 500,000 |
| `gpt-6.1-terra` | 500,000 (872,000) | 500,000 | 1,050,000 / 128,000 | 500,000 |
| `gpt-6-luna` | 272,000 (872,000) | not stated separately | 1,050,000 / 128,000 | 272,000 |

`models.json` and the Codex models docs agree on the default Codex context
window for both new rows (272,000 for `gpt-6.2-astra`, 500,000 for
`gpt-6.2-sol`). As in `VERIFICATION-2026-10-31.md`, the rows store the Codex
route's default context window rather than the API model card's 1,050,000.

`max_output_tokens` 128,000 comes from the GPT-6.2 Astra and GPT-6.2 Sol API
model cards. Codex does not publish a per-route output limit, so 128,000 is
**inferred** as route-effective.

## Observed - client version floor

Both `gpt-6.2-astra` and `gpt-6.2-sol` declare `minimal_client_version: "0.166.0"`
in `models.json`. `prototype/package.json` pins `@agentclientprotocol/codex-acp`
`2.12.1`, whose lockfile resolves `@openai/codex` to `0.172.0` (`BIT-1021`),
which meets the floor.

## Observed - plans and Fast service tier

Both `gpt-6.2-astra` and `gpt-6.2-sol` list 25 plans in `available_in_plans`,
including `plus`, `pro`, `prolite`, `promax`, `business`, `team`, `enterprise`,
and `edu`.

Pricing page (`learn.chatgpt.com/docs/pricing.md`, read 2026-12-01):

- Estimated local messages per 5 hours on Plus and Standard Business:
  `gpt-6.2-astra` 6-50, `gpt-6.2-sol` 17-180, `gpt-6.1-terra` 35-285,
  `gpt-6-luna` 350-3,000.
- Both `gpt-6.2-astra` and `gpt-6.2-sol` advertise the Fast service tier in
  `models.json` (`service_tiers: [{"id": "priority", "name": "Fast"}]`), so
  both rows carry `fast-speed`. Fast mode costs 2x included usage (2x on
  credits) for GPT-6.2 Astra and Sol.
- Ultrafast mode costs 6x included usage on GPT-6.2 Astra and Sol (eligible Pro
  $500, Enterprise, and Edu plans).

No column in these rows depends on the plan.

## Inferred, not sourced

The following fields copy the GPT-6 and GPT-6.1 predecessors on the same route
rather than a provider statement: `provider`, `api`, `base_url`, `tier` (2),
zero cost columns, `reasoning`, `reasoning_effort_control`, the non-speed
capabilities (`fast-speed` is sourced from `service_tiers`), and the NULL
architecture columns. `active` ships as `TRUE` on fresh installs and carries
forward predecessor deactivation in migration 030.

Zero cost columns mean "not reported", not "free to run": the operator's
ChatGPT subscription pays for the turn, and receipts state that USD cost is not
reported.

## Not modelled

- Plan-tier usage limits, per-model 5-hour estimates, and Fast/Ultrafast
  multipliers.
- Per-model reasoning-effort sets (`low`, `medium`, `high`, `xhigh`, `max`,
  `ultra` in `models.json`). The rows enable `reasoning_effort_control`
  uniformly.
- The superseded and hidden rows in `models.json`: `gpt-6-astra`, `gpt-6.1-sol`,
  `gpt-6-sol`, `gpt-5.6-*`, `gpt-5.5`, and `visibility: hide` entries
  (`gpt-daybreak-blue-latest`, `gpt-daybreak-red-latest`, `codex-auto-review`).

## What this does not establish

- No live `codex-chatgpt` canary has yet run against `codex-chatgpt/gpt-6.2-astra`
  or `codex-chatgpt/gpt-6.2-sol` as of this note's authoring. Observed usable
  context windows from live turns await maintainer canaries.
- Pricing and plan figures are transcribed published documentation, not measured
  invoices or usage limits.
- Figures are point-in-time evidence for 2026-12-01.
