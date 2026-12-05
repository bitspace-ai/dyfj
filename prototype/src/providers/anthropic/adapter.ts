/**
 * The Anthropic Messages adapter.
 */
import type { BaseUrlCheck, ProviderAdapter } from "../adapter.ts";
import {
  HostedProviderCredentialMissingError,
  WorkbenchHostedProviderBaseUrlError,
} from "../errors.ts";
import { fetchWithHeaderTimeout, providerFetchDeadline } from "../http.ts";
import { readBoundedErrorBody } from "../shared/error-body.ts";
import {
  providerFetchFailure,
  providerResponseError,
} from "../shared/failure.ts";
import { isAllowedHostedProviderBaseUrl } from "../shared/base-url.ts";
import { outputCap } from "../shared/output-cap.ts";
import {
  hostedDefaultOutputTokens,
  modelReasoningEffort,
} from "../shared/reasoning-effort.ts";
import { stopReasonWithAbort } from "../shared/stop-reason.ts";
import {
  estimateParamsInputText,
  estimateTextTokens,
  withTimePerOutputToken,
} from "../shared/tokens.ts";
import { toolWireNames } from "../shared/tool-names.ts";
import { abortedWorkbenchTurnResult } from "../shared/turn-result.ts";
import {
  ANTHROPIC_API_VERSION,
  ANTHROPIC_DEFAULT_MAX_TOKENS,
  ANTHROPIC_PROGRESS_UPDATES_BETA,
  ANTHROPIC_PROGRESS_UPDATES_CAPABILITY,
  ANTHROPIC_REPLAY_API,
  anthropicReplyPrefixDigest,
  buildAnthropicMessagesRequest,
} from "./request.ts";
import { normaliseAnthropicStopReason } from "./stop-reason.ts";
import {
  readAnthropicMessagesJson,
  readAnthropicMessagesStream,
} from "./stream.ts";
import { anthropicCost } from "./usage.ts";

/**
 * The env var the Anthropic key is read from, and the one https host and base
 * paths that key may be sent to: the same key-to-host contract the hosted
 * OpenAI-compatible providers declare in `openAIHostedProviderContracts`, so a
 * catalog row cannot pair the key with any other endpoint. The host and paths
 * are the canonical endpoint `getModelAccessModality` classifies as
 * frontier-hosted.
 */
export const anthropicHostedContract = {
  keyEnvVar: "ANTHROPIC_API_KEY",
  host: "api.anthropic.com",
  paths: ["", "/"],
} as const;

export const anthropicAdapter: ProviderAdapter = {
  api: "anthropic",
  providers: new Set(["anthropic"]),
  // The streaming reader carries text only, so tool-offering calls buffer.
  streamsToolCalls: false,
  supportsTranscriptRetry: true,
  defaultOutputTokens: (model) =>
    hostedDefaultOutputTokens(model, ANTHROPIC_DEFAULT_MAX_TOKENS),
  validateBaseUrl(model): BaseUrlCheck {
    return isAllowedHostedProviderBaseUrl(
        model.baseUrl,
        anthropicHostedContract.host,
        anthropicHostedContract.paths,
      )
      ? { ok: true }
      : {
        ok: false,
        error: new WorkbenchHostedProviderBaseUrlError(
          model.slug,
          model.baseUrl,
        ),
      };
  },
  async run(request, io) {
    const { model, selection } = request;
    const apiKey = io.env.get(anthropicHostedContract.keyEnvVar);
    if (!apiKey) {
      throw new HostedProviderCredentialMissingError(
        model.slug,
        anthropicHostedContract.keyEnvVar,
      );
    }
    if (io.signal?.aborted) {
      return abortedWorkbenchTurnResult(request, 0, false);
    }

    const now = () => io.clock.now();
    const onFrame = io.onFrame;
    const stream = onFrame !== undefined;
    const progressUpdates = model.capabilities.includes(
      ANTHROPIC_PROGRESS_UPDATES_CAPABILITY,
    );
    const effectiveEffort = modelReasoningEffort(model, request.reasoningEffort);
    const body = buildAnthropicMessagesRequest(
      model.slug,
      request.systemPrompt,
      request.prompt,
      stream,
      {
        jsonObject: request.jsonObject,
        tools: request.tools,
        historyTools: request.historyTools,
        messages: request.messages,
        maxTokens: outputCap(
          model,
          request.maxOutputTokens,
          anthropicAdapter.defaultOutputTokens(model),
        ),
        progressUpdates,
        effort: effectiveEffort,
      },
    );
    const requestStarted = now();
    const response = await fetchWithHeaderTimeout(
      io.fetch,
      `${model.baseUrl.replace(/\/+$/, "")}/v1/messages`,
      {
        method: "POST",
        signal: io.signal,
        // Refuse redirects, as every adapter does: the request goes only to
        // the validated base URL.
        redirect: "error",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": ANTHROPIC_API_VERSION,
          ...(progressUpdates
            ? { "anthropic-beta": ANTHROPIC_PROGRESS_UPDATES_BETA }
            : {}),
        },
        body: JSON.stringify(body),
      },
      model,
      ...providerFetchDeadline(stream),
    ).catch((error) =>
      providerFetchFailure(
        model,
        error,
        io.signal,
        now,
        requestStarted,
      )
    );
    const headersReceived = now();

    if (!response.ok) {
      // Classified from the status and the body, which is matched and never
      // relayed; a context-size rejection is overflow the engine recovers
      // from, the rest end the turn with a message Workbench wrote.
      throw providerResponseError(
        model,
        response.status,
        await readBoundedErrorBody(response),
      );
    }

    const result = onFrame !== undefined
      ? await readAnthropicMessagesStream(
        response,
        (delta) => onFrame({ type: "text_delta", delta }),
        now,
        requestStarted,
        headersReceived,
        io.signal,
      )
      : await readAnthropicMessagesJson(
        response,
        now,
        requestStarted,
        headersReceived,
      );

    // Map wire tool names back to the registry names the runtime dispatches on.
    let toolCalls = result.toolCalls;
    if (!result.aborted && toolCalls && request.tools) {
      const originalByWire = new Map(
        toolWireNames(request.tools).map((
          { wire, tool },
        ) => [wire, tool.name]),
      );
      toolCalls = toolCalls.map((call) => ({
        ...call,
        name: originalByWire.get(call.name) ?? call.name,
      }));
    }

    const input = result.inputTokens ??
      estimateTextTokens(estimateParamsInputText(request));
    const output = result.outputTokens ?? estimateTextTokens(result.text);
    const cacheRead = result.cacheReadTokens ?? 0;
    const cacheWrite = result.cacheWriteTokens ?? 0;
    const timings = withTimePerOutputToken(result.timings, output);
    const costTotal = anthropicCost(model, {
      input,
      output,
      cacheRead,
      cacheWrite,
    });

    // The reply goes back verbatim on the next call of this tool turn, which
    // Anthropic requires of thinking blocks; the narration is shown to the
    // operator before the tools run (buffered tool calls stream nothing).
    const toolCalled = !result.aborted && (toolCalls?.length ?? 0) > 0;
    const replayContent = "replayContent" in result
      ? result.replayContent
      : undefined;
    const narration = "narration" in result ? result.narration : [];

    return {
      text: result.text,
      model,
      selection,
      ...(result.thinking === undefined ? {} : { thinking: result.thinking }),
      ...(replayContent === undefined || result.aborted ? {} : {
        replay: {
          api: ANTHROPIC_REPLAY_API,
          prefixDigest: anthropicReplyPrefixDigest(body),
          content: replayContent,
        },
      }),
      ...(progressUpdates && toolCalled && narration.length > 0
        ? { progressText: narration.join("\n\n") }
        : {}),
      usage: {
        input,
        output,
        cost: { total: costTotal },
        cacheRead,
        cacheWrite,
      },
      stopReason: stopReasonWithAbort(
        result.aborted,
        normaliseAnthropicStopReason(result.stopReason),
      ),
      toolCalls: result.aborted ? undefined : toolCalls,
      ...(effectiveEffort === undefined
        ? {}
        : { reasoningEffort: effectiveEffort }),
      timings,
    };
  },
};
