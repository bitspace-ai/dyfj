/**
 * The TypeSafe Jev `DecisionGate`: the one L2 backend behind the
 * provider-neutral decision contract (`contract/decision.ts`).
 *
 * A gate answers typed questions about a state packet with calibrated numbers.
 * It does not generate text, route turns or act: it returns one evaluation, and
 * the caller decides what the numbers mean. Bounding and redacting the state
 * packet is the caller's job, as the contract states; this adapter sends what it
 * is given.
 *
 * Egress is pinned here, not in configuration. The endpoint is a constant and
 * the caller supplies no base URL, so no table, catalog row or operator key can
 * send a credential or a state packet to another host. The credential is read
 * through the `Env` port, never `process.env`: this directory is L2, and only
 * `config/` may touch the process environment.
 *
 * One deadline covers the whole call, not just the wait for headers. A decision
 * is a shadow call on a small budget, and a backend that sends headers and then
 * stalls its body would otherwise park the caller for good. That deadline is
 * joined to the caller's signal, and the join is undone when the call settles:
 * a caller signal outlives one evaluation, so a listener left behind would
 * accumulate on it call after call.
 *
 * A caller abort settles as the shared `ProviderRequestAbortedError` wherever it
 * lands - before the call, while the headers are pending, after them, or during
 * the body read - and a deadline that fires settles as the shared
 * `ProviderUnreachableError` with reason `timeout`. One cause, one class: a
 * caller tells a cancelled turn from a stalled backend by `instanceof` alone,
 * which is how every other adapter already reports the same two conditions.
 * `ProviderUnreachableError` is a `DomainError`; `ProviderRequestAbortedError`
 * is not, because cancellation carries the caller's own reason as its cause
 * rather than inventing a Workbench-authored message for something the caller
 * did deliberately.
 *
 * A request the wire cannot carry is refused before it is built, as a caller
 * input error: a choice with no alternatives, a score with no levels or with a
 * level named twice, and a request that asks no question at all. Those are the
 * caller's to fix, and they are cheaper to refuse than to send.
 *
 * Failures are the shared provider failures the operator already understands -
 * unreachable, authentication, rate limited, redirected, or an unclassified
 * status reported by its status code and the size of the body it read - plus
 * the shape failure this backend alone produces: a response the adapter cannot
 * trust, and the request failure it refuses to send. Those are `DomainError`s,
 * so a shadow caller can record a class and continue instead of relaying a
 * foreign message. A caller's own cancellation is the one exception, the
 * `ProviderRequestAbortedError` above.
 */

import {
  type DecisionEvaluation,
  type DecisionGate,
  type DecisionRequest,
} from "../../contract/mod.ts";
import {
  HostedProviderCredentialMissingError,
  type ProviderTarget,
  ProviderUnreachableError,
} from "../errors.ts";
import { ProviderRequestAbortedError } from "../shared/abort.ts";
import { readBoundedErrorBody } from "../shared/error-body.ts";
import {
  providerFetchFailure,
  providerResponseError,
} from "../shared/failure.ts";
import { jevWireRequest, readJevEvaluation } from "./jev-wire.ts";
import {
  DecisionGateResponseInvalidError,
  TYPESAFE_JEV_KEY_ENV_VAR,
  type TypeSafeJevGateConfig,
  type TypeSafeJevGateIO,
} from "./types.ts";

/** The backend name, matching `DecisionEvaluation.provider`. */
export const TYPESAFE_JEV_PROVIDER = "typesafe-jev";

/** The one host and path a decision request may go to. */
export const JEV_ENDPOINT = "https://api.typesafe.ai/v1/systemone";

/**
 * The most of a response body this adapter reads. A decision response is a
 * small map of numbers; anything past this is not one, and reading it would
 * only hold bytes a hostile or broken backend chose.
 */
export const JEV_MAX_RESPONSE_BYTES = 256 * 1024;

/** The target the shared provider failures name in their messages. */
const TARGET: ProviderTarget = {
  provider: TYPESAFE_JEV_PROVIDER,
  slug: "systemone",
};

/** The deadline that elapsed, reported as the shared unreachable failure. */
function deadlineElapsed(timeoutMs: number): ProviderUnreachableError {
  return new ProviderUnreachableError(TARGET, "timeout", {
    timeoutMs,
    mode: "buffered",
  });
}

/**
 * The caller's own cancellation, as the one class the shared adapters report it
 * with, so a shadow caller can tell "the turn was cancelled" from "the backend
 * failed" by `instanceof` alone. Every path a caller abort can take through
 * this adapter ends here: before the call starts, while the headers are
 * pending, after them, and during the body read. The caller's reason is
 * carried as the cause rather than thrown, because a bare reason is whatever
 * object the caller passed - an `Error`, a `DOMException`, a string - and a
 * caller reading a class would otherwise see four shapes for one condition.
 */
function callerAborted(reason: unknown, elapsedMs: number): never {
  throw new ProviderRequestAbortedError(Math.max(0, Math.round(elapsedMs)), {
    cause: reason,
  });
}

/** One call's abort scope: the caller's signal joined to this call's deadline. */
interface Deadline {
  readonly signal: AbortSignal;
  /** Whether this call's own deadline fired rather than the caller aborting. */
  elapsed(): boolean;
  /** Release the timer, and the listener this call put on the caller's signal. */
  dispose(): void;
}

/**
 * Join the caller's signal to this call's deadline. Every call that returns
 * here gets both back through `dispose`, whatever the outcome: a caller signal
 * outlives the call - it is one signal for a whole turn or session - so a
 * listener left behind would accumulate once per evaluation on the caller's
 * object, and each dead call's closure would hold its controller and request
 * alive. The listener is removed rather than left to `once`, which only fires
 * on an abort that may never come.
 */
function startDeadline(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): Deadline {
  const controller = new AbortController();
  let elapsed = false;
  const timer = setTimeout(() => {
    elapsed = true;
    controller.abort(new Error("decision gate deadline elapsed"));
  }, timeoutMs);
  let removeCallerListener: (() => void) | undefined;
  if (callerSignal === undefined) {
    // No caller signal to join: the timer alone bounds this call.
  } else if (callerSignal.aborted) {
    controller.abort(callerSignal.reason);
  } else {
    const forward = (): void => controller.abort(callerSignal.reason);
    callerSignal.addEventListener("abort", forward, { once: true });
    removeCallerListener = () => {
      callerSignal.removeEventListener("abort", forward);
    };
  }
  return {
    signal: controller.signal,
    elapsed: () => elapsed,
    dispose() {
      clearTimeout(timer);
      removeCallerListener?.();
      removeCallerListener = undefined;
    },
  };
}

/**
 * Read at most `maxBytes` of a response body. Unlike the error-body reader this
 * is a strict read: a body past the cap is refused rather than truncated,
 * because a truncated JSON document cannot be parsed and treating it as a short
 * one would be worse. A failed read propagates as it came, so the caller can
 * still tell its own deadline from a broken body.
 */
async function readBoundedBody(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const stream = response.body;
  if (stream === null) return "";
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let bytes = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      void reader.cancel().catch(() => {});
      throw new DecisionGateResponseInvalidError(
        `body exceeds ${maxBytes} bytes`,
      );
    }
    parts.push(decoder.decode(value, { stream: true }));
  }
  parts.push(decoder.decode());
  return parts.join("");
}

/**
 * Parse the body as JSON, refusing anything that is not. `JSON.parse` is the
 * only place a foreign document is read, and only its failure is reported -
 * never the parser's message, which quotes the body.
 */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new DecisionGateResponseInvalidError("body is not JSON");
  }
}

/**
 * Create the gate. Configuration carries the model and the deadline; nothing
 * carries an endpoint or a credential value.
 */
export function createTypeSafeJevGate(
  config: TypeSafeJevGateConfig,
  io: TypeSafeJevGateIO,
): DecisionGate {
  const now = (): number => io.clock.now();
  return {
    provider: TYPESAFE_JEV_PROVIDER,
    model: config.model,
    async evaluate(
      request: DecisionRequest,
      signal?: AbortSignal,
    ): Promise<DecisionEvaluation> {
      // Trimmed where it is read, so the check and the header agree on the same
      // bytes. A resolver or `.env` file that leaves a trailing newline passes
      // a trimmed check and would otherwise be sent as-is, an invalid header
      // value the platform rejects as an opaque `TypeError` no classification
      // can read as a credential problem.
      const envKey = io.env.get(TYPESAFE_JEV_KEY_ENV_VAR)?.trim();
      if (envKey === undefined || envKey === "") {
        throw new HostedProviderCredentialMissingError(
          TARGET.slug,
          TYPESAFE_JEV_KEY_ENV_VAR,
        );
      }
      // Cancelled before the deadline existed, so there is nothing a fired
      // deadline could be confused with: the elapsed time is zero because this
      // call did nothing.
      if (signal?.aborted) callerAborted(signal.reason, 0);
      // Built before the request is sent, so a question this adapter refuses
      // costs no call. Its refusal is the typed request error, and it leaves
      // no deadline behind it because none has started yet.
      const body = JSON.stringify(jevWireRequest(request, config.model));
      const started = now();
      const deadline = startDeadline(signal, config.timeoutMs);
      try {
        const response = await io
          .fetch(JEV_ENDPOINT, {
            method: "POST",
            signal: deadline.signal,
            // Only the pinned endpoint may receive the state packet, so a
            // redirect is refused rather than followed.
            redirect: "error",
            headers: {
              authorization: `Bearer ${envKey}`,
              "content-type": "application/json",
            },
            body,
          })
          .catch((error: unknown) => {
            if (deadline.elapsed()) throw deadlineElapsed(config.timeoutMs);
            return providerFetchFailure(TARGET, error, signal, now, started);
          });
        if (!response.ok) {
          // The body is read before the status is classified, because a
          // non-2xx body is as able to stall as a 2xx one and
          // `readBoundedErrorBody` reports a cut read as truncation rather than
          // rethrowing the abort. So the deadline and the caller's signal are
          // checked here, after the read: without that, a 500 whose body
          // stalled until the deadline fired would classify as an unclassified
          // status instead of the timeout it was.
          const errorBody = await readBoundedErrorBody(response);
          if (deadline.elapsed()) throw deadlineElapsed(config.timeoutMs);
          if (signal?.aborted) callerAborted(signal.reason, now() - started);
          throw providerResponseError(TARGET, response.status, errorBody);
        }
        const text = await readBoundedBody(response, JEV_MAX_RESPONSE_BYTES)
          .catch((error: unknown) => {
            // The deadline and the cap's own refusal are decided here, before
            // anything is read as a transport failure.
            if (deadline.elapsed()) throw deadlineElapsed(config.timeoutMs);
            if (error instanceof DecisionGateResponseInvalidError) throw error;
            // The caller's abort is the same typed cancellation wherever it
            // lands - before the headers, after them, or during this read - so
            // a shadow caller's `instanceof` check sees one class for one
            // cause. Asked of the signal rather than matched against the read's
            // error, because a stream surfaces an abort as its own reason and
            // the reason is not always an object the reader produced.
            if (signal?.aborted) callerAborted(signal.reason, now() - started);
            // Everything else a body read can fail with - a reset mid-read, a
            // broken stream - is classified by the same shared helper the other
            // adapters use, so a transport failure is reported as one here
            // rather than as this backend's shape failure.
            return providerFetchFailure(TARGET, error, signal, now, started);
          });
        const evaluation = readJevEvaluation(
          parseJson(text),
          request,
          config.model,
        );
        return {
          provider: TYPESAFE_JEV_PROVIDER,
          model: evaluation.model,
          hookPoint: request.hookPoint,
          answers: evaluation.answers,
          usage: evaluation.usage,
          durationMs: Math.max(0, Math.round(now() - started)),
        };
      } finally {
        deadline.dispose();
      }
    },
  };
}

export {
  DecisionGateRequestInvalidError,
  DecisionGateResponseInvalidError,
  JEV_REQUEST_INVALID,
  JEV_RESPONSE_INVALID,
  TYPESAFE_JEV_KEY_ENV_VAR,
  type TypeSafeJevGateConfig,
  type TypeSafeJevGateIO,
} from "./types.ts";
export {
  JEV_MAX_MODEL_IDENTIFIER_LENGTH,
  JEV_MAX_REPORTED_TOKENS,
} from "./jev-wire.ts";
