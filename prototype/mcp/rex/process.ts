import { Buffer } from "node:buffer";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { guardedSpawn } from "../../src/config/spawn-guard.ts";
import { RexReadError, type RexRun } from "./reader.ts";

const MAX_METADATA_BYTES = 128 * 1024;
const COMMAND_TIMEOUT_MS = 5_000;

export function createRexRun({
  executable,
  socketPath,
  home,
}: {
  executable: string;
  socketPath: string;
  home?: string;
}): RexRun {
  if (!isAbsolute(executable) || !isAbsolute(socketPath)) {
    throw new RexReadError("Rex executable and socket paths must be absolute");
  }
  const endpoint = pathToFileURL(socketPath).href.replace(/^file:/, "unix:");
  const spawn = guardedSpawn({ run: [executable], env: [], net: [], dolt: null });
  return (args, { signal, tailBytes } = {}) => {
    const deadline = AbortSignal.timeout(COMMAND_TIMEOUT_MS);
    const stop = signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
    return new Promise<string>((resolve, reject) => {
      if (stop.aborted) {
        reject(new RexReadError("Rex command was cancelled"));
        return;
      }
      const child = spawn(executable, [
        "--autostart=false", "--server", endpoint, "--timeout", "5s", ...args,
      ], {
        env: home === undefined ? {} : { HOME: home },
        shell: false,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const stdout = child.stdout!;
      const cap = tailBytes ?? MAX_METADATA_BYTES;
      let output = Buffer.alloc(0);

      const cleanup = () => stop.removeEventListener("abort", stopped);
      const fail = (message: string) => {
        cleanup();
        stdout.destroy();
        child.kill("SIGKILL");
        reject(new RexReadError(message));
      };
      const stopped = () => fail(deadline.aborted ? "Rex command timed out" : "Rex command was cancelled");
      stop.addEventListener("abort", stopped, { once: true });
      child.once("error", () => fail("Could not start the configured Rex executable"));
      stdout.once("error", () => fail("Could not read the Rex command response"));
      child.once("close", (status) => {
        cleanup();
        if (status !== 0) {
          reject(new RexReadError("Rex command did not complete successfully"));
          return;
        }
        let start = 0;
        if (tailBytes !== undefined) {
          while (start < output.length && (output[start]! & 0xc0) === 0x80) start++;
        }
        resolve(output.subarray(start).toString("utf8"));
      });
      stdout.on("data", (chunk: Buffer) => {
        if (tailBytes === undefined && output.length + chunk.length > cap) {
          fail("Rex metadata exceeded the response limit");
          return;
        }
        const last = chunk.subarray(Math.max(0, chunk.length - cap));
        const previous = output.subarray(Math.max(0, output.length - (cap - last.length)));
        output = Buffer.concat([previous, last]);
      });
    });
  };
}
