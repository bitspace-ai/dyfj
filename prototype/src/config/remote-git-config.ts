/**
 * The operator's SSH agent socket for host-side `remote_git` (BIT-1078).
 *
 * A Codex runner keeps an isolated HOME and a scrubbed environment, and host
 * git runs under the runtime's own environment. Neither has a reliable agent
 * socket: a pane's `SSH_AUTH_SOCK` is per-session and dies with the pane, and
 * the runtime does not forward it. The operator therefore names ONE stable
 * socket explicitly, here:
 *
 *   [remote_git]
 *   ssh_auth_sock = "~/.ssh/agent.sock"
 *
 * or through the environment variable that wins over the file,
 * `DYFJ_REMOTE_GIT_SSH_AUTH_SOCK`. An ambient `SSH_AUTH_SOCK` is never read:
 * only this setting names a socket for the tool, and only a value that is a
 * live Unix socket when a call runs is forwarded to the child.
 *
 * The value is a path (absolute, or `~/` expanded against HOME): at most
 * 4,096 UTF-8 bytes, no control characters, no `.` or `..` segments, no
 * trailing slash. Malformed values fail boot loudly and path-free, naming the
 * setting, not the value. A configured path that is not a socket at call time
 * fails the call with a message naming the setting — the tool never falls
 * back to an ambient agent or silently omits the socket.
 */

import { isAbsolute, resolve } from "node:path";
import { type Env, processEnv } from "./env.ts";

/** The environment variable that binds this setting (CONFIG_SCHEMA). */
export const REMOTE_GIT_SSH_AUTH_SOCK_ENV = "DYFJ_REMOTE_GIT_SSH_AUTH_SOCK";

/** Max UTF-8 byte length for a configured socket path. */
export const MAX_REMOTE_GIT_SOCKET_PATH_BYTES = 4_096;

/** The config.toml keys the `[remote_git]` table accepts. */
const REMOTE_GIT_KEYS: ReadonlySet<string> = new Set(["ssh_auth_sock"]);

/**
 * Validate and expand one configured socket path from the environment or the
 * config file. Error messages name the setting and never echo the value.
 */
export function validateRemoteGitSshAuthSock(
  raw: unknown,
  env: Env,
  source: string = REMOTE_GIT_SSH_AUTH_SOCK_ENV,
): string {
  if (typeof raw !== "string") {
    throw new Error(
      `config: ${source} must be a string path to a Unix socket`,
    );
  }
  if (raw === "") {
    throw new Error(`config: ${source} must not be empty`);
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/u.test(raw)) {
    throw new Error(
      `config: ${source} must not contain control characters`,
    );
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_REMOTE_GIT_SOCKET_PATH_BYTES) {
    throw new Error(
      `config: ${source} exceeds ${MAX_REMOTE_GIT_SOCKET_PATH_BYTES} bytes`,
    );
  }
  if (raw.split(/[\\/]/u).some((segment) => segment === "." || segment === "..")) {
    throw new Error(
      `config: ${source} must not contain "." or ".." segments`,
    );
  }
  if (raw.endsWith("/") || raw.endsWith("\\")) {
    throw new Error(
      `config: ${source} must name a socket, not a directory`,
    );
  }
  if (raw === "~" || raw.startsWith("~/")) {
    const home = env.get("HOME");
    if (
      home === undefined ||
      home === "" ||
      !isAbsolute(home) ||
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f\u007f]/u.test(home) ||
      home.split(/[\\/]/u).some((segment) => segment === "." || segment === "..")
    ) {
      throw new Error(
        `config: ${source} uses "~/" but HOME is not set to a valid absolute path`,
      );
    }
    const rest = raw === "~" ? "" : raw.slice(2);
    if (rest === "" || rest.startsWith("/") || rest.startsWith("\\")) {
      throw new Error(
        `config: ${source} must be an absolute path or start with "~/"`,
      );
    }
    const expanded = resolve(home, rest);
    if (
      Buffer.byteLength(expanded, "utf8") > MAX_REMOTE_GIT_SOCKET_PATH_BYTES
    ) {
      throw new Error(
        `config: ${source} exceeds ${MAX_REMOTE_GIT_SOCKET_PATH_BYTES} bytes`,
      );
    }
    return expanded;
  }
  if (!isAbsolute(raw)) {
    throw new Error(
      `config: ${source} must be an absolute path or start with "~/"`,
    );
  }
  return resolve(raw);
}

export interface RemoteGitConfig {
  /** The expanded socket path, or null when the setting is off. */
  sshAuthSock: string | null;
}

/**
 * Parse the `[remote_git]` table. Absent returns the setting off; an unknown
 * key or a malformed value fails the config load.
 */
export function parseRemoteGitConfig(
  table: Record<string, unknown> | null,
  where: string,
  env: Env = processEnv,
): RemoteGitConfig {
  if (table === null) return { sshAuthSock: null };
  const section = table["remote_git"];
  if (section === undefined) return { sshAuthSock: null };
  if (
    typeof section !== "object" || section === null || Array.isArray(section)
  ) {
    throw new Error(`config: [remote_git] must be a table in ${where}`);
  }
  const values = section as Record<string, unknown>;
  for (const key of Object.keys(values)) {
    if (!REMOTE_GIT_KEYS.has(key)) {
      throw new Error(`config: unknown key remote_git.${key} in ${where}`);
    }
  }
  const raw = values["ssh_auth_sock"];
  if (raw === undefined) return { sshAuthSock: null };
  return {
    sshAuthSock: validateRemoteGitSshAuthSock(
      raw,
      env,
      "[remote_git] ssh_auth_sock",
    ),
  };
}
