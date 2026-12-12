# Catalog verification - 2026-12-11

Sources and figures behind adding `codex-chatgpt/gpt-6.3-astra` in
`001_models.sql` and `migrations/034_models_codex_gpt63_astra.sql` alongside
the existing four `codex-chatgpt/*` rows (`codex-chatgpt/gpt-6.2-astra`,
`codex-chatgpt/gpt-6.2-sol`, `codex-chatgpt/gpt-6.1-terra`, and
`codex-chatgpt/gpt-6-luna`).

All five `codex-chatgpt/*` catalog rows ship with `active = TRUE` and are
configured for the Codex ACP adapter (`provider = 'codex-chatgpt'`,
`api = 'acp'`, `base_url = 'acp'`), with zero cost columns encoding
subscription billing rather than metered API rates. Live `gpt-6.3-astra`
execution was demonstrated on `@agentclientprotocol/codex-acp` `2.14.1`.

Initial sources below were read on 2026-12-11; the live ACP canary under
`Observed - tested client versions` ran on 2026-12-12.

## Sources

- Launch announcement: `https://openai.com/index/introducing-gpt-6-3-astra/`.
- ChatGPT Learn release note: `https://learn.chatgpt.com/docs/whats-new/gpt-63-astra.md`
  (dated December 11, 2026).
- API model card: `https://developers.openai.com/api/docs/models/gpt-6.3-astra.md`.
- Live Codex backend model listing (`models_cache.json` fetched 2026-12-11 by
  `OpenAI Codex v0.177.1` on ChatGPT sign-in; compared against `models_cache.json`
  fetched the same day by `@openai/codex` `0.176.1`).
- Bundled Codex catalogs checked (static snapshots do not list `gpt-6.3-astra`
  yet):
  `https://raw.githubusercontent.com/openai/codex/rust-v0.177.1/codex-rs/models-manager/models.json`
  and
  `https://raw.githubusercontent.com/openai/codex/rust-v0.178.0-alpha.1/codex-rs/models-manager/models.json`.
- Codex models and pricing docs checked (not yet updated past GPT-6.2):
  `https://learn.chatgpt.com/docs/models.md` and
  `https://learn.chatgpt.com/docs/pricing.md`.

## Observed - the model set

- `gpt-6.3-astra`: "Our flagship model for your hardest projects" (rolling out
  2026-12-11 in ChatGPT, Codex, and the API; returned with `visibility: "list"`
  and `display_name: "GPT-6.3-Astra"` by the Codex backend to `client_version`
  `0.177.1`).
- `codex-chatgpt/gpt-6.2-astra` is intentionally **retained** alongside
  `codex-chatgpt/gpt-6.3-astra`. `codex-chatgpt/gpt-6.2-sol`,
  `codex-chatgpt/gpt-6.1-terra`, and `codex-chatgpt/gpt-6-luna` remain in the
  catalog unchanged, and this change does not touch runner selection code.

The catalog stores the prefixed slug `codex-chatgpt/gpt-6.3-astra`, following
the existing `codex-chatgpt/<id>` catalog convention.

## Observed - context windows and output limits

| Codex model | Live Codex `context_window` (`max_context_window`) | Docs default context in Codex | API card context / max out | Row `context_window` |
| --- | --- | --- | --- | --- |
| `gpt-6.3-astra` | 272,000 (872,000) (live `0.177.1` `models_cache.json`) | not yet updated | 1,050,000 (922,000 max input) / 128,000 | 272,000 |
| `gpt-6.2-astra` | 272,000 (872,000) | 272,000 | 1,050,000 / 128,000 | 272,000 |

`context_window` `272,000` (with `max_context_window: 872,000`) is **observed**
directly from the live Codex backend response to `OpenAI Codex v0.177.1` on
ChatGPT sign-in (matching `gpt-6.2-astra` and the API card's 272,000-token
short-context pricing boundary).

`max_output_tokens` `128,000` comes from the GPT-6.3 Astra API model card and is
**inferred** as route-effective on Codex, matching the GPT-6.2 rows.

## Observed - tested client versions

Model visibility and turn outcomes differed across tested Codex client versions
on the same ChatGPT account on 2026-12-11 and 2026-12-12:

- `@openai/codex` `0.172.0` (via previously pinned `codex-acp` `2.12.1`) and
  `0.176.1` (via `codex-acp` `2.14.0`): `gpt-6.3-astra` was absent from
  `models_cache.json` and turns failed with
  `The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.`
- `OpenAI Codex v0.177.1`: `models_cache.json` listed `gpt-6.3-astra` (`visibility: "list"`).
- `@agentclientprotocol/codex-acp` `2.14.1` (pinned; `@openai/codex` `0.177.3`): live
  maintainer canary passed on 2026-12-12 (`6,502->5 tok`, observed usable
  context window `258,400`, equal to 95% of the listed `272,000` context window).

In observed testing, running `codex-chatgpt/gpt-6.3-astra` through Workbench
failed on `@agentclientprotocol/codex-acp` `2.12.1` (`@openai/codex` `0.172.0`)
and `2.14.0` (`@openai/codex` `0.176.1`), and passed on
`@agentclientprotocol/codex-acp` `2.14.1` (`@openai/codex` `0.177.3`).

## Observed - plans and Fast service tier

- Launch announcement and release note: rolling out in ChatGPT and Codex for
  Plus, Pro, Business, Edu, and Enterprise users, with 3x increased usage
  compared to GPT-6.2 Astra for ChatGPT Plus, Pro, and Business users.
- Live Codex backend (`0.177.1`) and API model card: advertises Fast mode
  (`service_tiers: [{"id": "priority", "name": "Fast", "description": "2x speed, increased usage"}]`)
  and does not advertise Ultrafast mode. The row therefore carries `fast-speed`.

No column in this row depends on the plan.

## Inferred, not sourced

In addition to `max_output_tokens` (`128,000`) above, the following fields copy
`codex-chatgpt/gpt-6.2-astra` on the same route rather than a provider
statement: `provider`, `api`, `base_url`, `tier` (2), zero cost columns,
`reasoning`, `reasoning_effort_control`, the non-speed capabilities (`fast-speed`
is sourced from both the live Codex backend and the API card), and the NULL
architecture columns. `active` ships as `TRUE` on fresh installs and preserves
operator deactivation on migration 034 reapply.

Zero cost columns encode subscription billing rather than metered API rates
("not reported", not "free to run").

## Not modelled

- Native audio and video perception input modalities (Workbench ACP turns do not
  attach audio/video media payloads).
- Persistent mode (long-running Codex / Responses API mode).
- Plan-tier usage limits, per-model 5-hour estimates, and Fast mode multipliers.
- Per-model reasoning-effort sets (`low`, `medium`, `high`, `xhigh`, `max` on
  the API card). The row enables `reasoning_effort_control` uniformly.

## What this does not establish

- Context window, plan availability, and Fast mode figures come from published
  documentation and a single-account `0.177.1` / `0.177.3` observation (not
  measured invoices or usage limits); the non-speed capability flags and
  `max_output_tokens` are inferred as listed above.
- Figures are point-in-time evidence for 2026-12-11 (with a 2026-12-12 live ACP
  canary confirming a passing turn and a `258,400` reported usable context
  window).
