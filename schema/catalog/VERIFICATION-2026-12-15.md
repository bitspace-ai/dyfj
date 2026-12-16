# DeepSeek V4.1 Flash 1214 catalog verification

OpenRouter's [model page](https://openrouter.ai/deepseek/deepseek-v4.1-flash-1214)
and [endpoint metadata](https://openrouter.ai/api/v1/models/deepseek/deepseek-v4.1-flash-1214/endpoints)
on 2026-12-15 identify the pinned slug as
`deepseek/deepseek-v4.1-flash-1214`. The `coreweave/fp8` and `parasail/fp8`
endpoints listed 1,048,576 context tokens, 943,718 maximum completion tokens,
tool calling, and reasoning-effort control. Both listed $0.15 input, $0.60
output, and $0.003 cache read per million tokens, with no listed cache-write
charge. The catalog uses those rates and limits. Workbench sends the input
and output rates as OpenRouter price caps. Other endpoints can have different
limits and rates.

[DeepSeek's model card](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214)
documents parallel tool calls and a 1M-token context. The
[DeepSeek API guide](https://api-docs.deepseek.com/guides/thinking_mode/)
documents low and high as distinct effort levels. Workbench exposes those two
levels for the OpenRouter route.

Fresh catalogs seed 1214. Upgrades keep the 1017 row and inherit its activation
for a new 1214 row. A later reapplication preserves 1214's own activation.
