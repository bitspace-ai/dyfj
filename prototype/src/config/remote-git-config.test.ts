import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MapEnv } from "../../testing/fakes/map-env.ts";
import { codexEnvironmentNameAllowed } from "./codex-environment.ts";
import { loadConfig } from "./workbench.ts";
import {
  parseRemoteGitConfig,
  validateRemoteGitSshAuthSock,
} from "./remote-git-config.ts";
import { RUNTIME_ENV_GRANTS } from "./runtime-policy.ts";
import { declaredEnvVars, schemaEnvVar } from "./schema.ts";

describe("remote_git SSH agent configuration", () => {
  it("declares one engine env var and grants it to the runtime", () => {
    assert.strictEqual(
      schemaEnvVar("remoteGitSshAuthSock"),
      "DYFJ_REMOTE_GIT_SSH_AUTH_SOCK",
    );
    assert.ok(
      declaredEnvVars("engine").includes("DYFJ_REMOTE_GIT_SSH_AUTH_SOCK"),
    );
    assert.ok(RUNTIME_ENV_GRANTS.includes("DYFJ_REMOTE_GIT_SSH_AUTH_SOCK"));
  });

  it("expands a leading ~/ against HOME and accepts an absolute path", () => {
    assert.strictEqual(
      validateRemoteGitSshAuthSock(
        "~/.ssh/agent.sock",
        new MapEnv({ HOME: "/fixture-home" }),
      ),
      "/fixture-home/.ssh/agent.sock",
    );
    assert.strictEqual(
      validateRemoteGitSshAuthSock(
        "/run/dyfj/agent.sock",
        new MapEnv({ HOME: "/fixture-home" }),
      ),
      "/run/dyfj/agent.sock",
    );
  });

  it("limits the expanded socket path in UTF-8 bytes", () => {
    const limit = process.platform === "linux" ? 107 : 103;
    const env = new MapEnv({ HOME: "/home" });
    const name = "x".repeat(limit - 8) + "é";
    assert.equal(validateRemoteGitSshAuthSock(`~/${name}`, env), `/home/${name}`);
    for (const path of [`~/${name}x`, `/home/${name}x`]) {
      assert.throws(() => validateRemoteGitSshAuthSock(path, env), /exceeds .* bytes/u);
    }
  });

  it("rejects an empty override even when the file supplies a socket", async () => {
    await assert.rejects(loadConfig({
      env: new MapEnv({ HOME: "/fixture-home", DYFJ_REMOTE_GIT_SSH_AUTH_SOCK: "" }),
      readTextFile: async () => "(toml)",
      parseToml: () => ({ remote_git: { ssh_auth_sock: "~/.ssh/agent.sock" } }),
    }), /DYFJ_REMOTE_GIT_SSH_AUTH_SOCK must not be empty/u);
  });

  it("refuses a malformed value by name without echoing the value", () => {
    for (
      const value of [
        "",
        "relative/agent.sock",
        "/run/../agent.sock",
        "/run/./agent.sock",
        "/run/agent.sock/",
        "/run/agent\n.sock",
        "~/",
      ]
    ) {
      assert.throws(
        () =>
          validateRemoteGitSshAuthSock(
            value,
            new MapEnv({ HOME: "/fixture-home" }),
          ),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /DYFJ_REMOTE_GIT_SSH_AUTH_SOCK/);
          assert.ok(!error.message.includes(value) || value === "");
          return true;
        },
        JSON.stringify(value),
      );
    }
    assert.throws(
      () =>
        validateRemoteGitSshAuthSock(
          "~/agent.sock",
          new MapEnv({ HOME: "relative-home" }),
        ),
      /DYFJ_REMOTE_GIT_SSH_AUTH_SOCK/,
    );
  });

  it("the Codex environment filter refuses both the knob and SSH_AUTH_SOCK", () => {
    assert.strictEqual(codexEnvironmentNameAllowed("SSH_AUTH_SOCK"), false);
    assert.strictEqual(
      codexEnvironmentNameAllowed("DYFJ_REMOTE_GIT_SSH_AUTH_SOCK"),
      false,
    );
  });

  it("parses [remote_git] ssh_auth_sock and refuses an unknown key", () => {
    const env = new MapEnv({ HOME: "/fixture-home" });
    assert.deepStrictEqual(parseRemoteGitConfig(null, "/cfg/config.toml", env), {
      sshAuthSock: null,
    });
    assert.deepStrictEqual(
      parseRemoteGitConfig(
        { remote_git: { ssh_auth_sock: "~/.ssh/agent.sock" } },
        "/cfg/config.toml",
        env,
      ),
      { sshAuthSock: "/fixture-home/.ssh/agent.sock" },
    );
    assert.throws(
      () =>
        parseRemoteGitConfig(
          { remote_git: { sock: "/run/x.sock" } },
          "/cfg/config.toml",
          env,
        ),
      /unknown key remote_git\.sock/,
    );
  });

  it("reports an invalid section with only the config filename", async () => {
    await assert.rejects(loadConfig({
      env: new MapEnv({ HOME: "/fixture-home" }),
      readTextFile: async () => "(toml)",
      parseToml: () => ({ remote_git: "invalid" }),
    }), /must be a table in config\.toml/u);
  });

  it("loadConfig reads the setting from the file, lets the env override it, and reads no ambient SSH_AUTH_SOCK", async () => {
    const env = new MapEnv({
      HOME: "/fixture-home",
      SSH_AUTH_SOCK: "/tmp/ambient-pane.sock",
    });
    const fileOnly = await loadConfig({
      env,
      readTextFile: () => Promise.resolve("(toml)"),
      parseToml: () => ({
        remote_git: { ssh_auth_sock: "~/.ssh/agent.sock" },
      }),
    });
    assert.strictEqual(
      fileOnly.remoteGitSshAuthSock,
      "/fixture-home/.ssh/agent.sock",
    );
    const ambientOnly = await loadConfig({
      env,
      readTextFile: () =>
        Promise.reject(
          Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" }),
        ),
    });
    assert.strictEqual(ambientOnly.remoteGitSshAuthSock, null);
    const overridden = await loadConfig({
      env: new MapEnv({
        HOME: "/fixture-home",
        DYFJ_REMOTE_GIT_SSH_AUTH_SOCK: "/run/stable.sock",
      }),
      readTextFile: () => Promise.resolve("(toml)"),
      parseToml: () => ({
        remote_git: { ssh_auth_sock: "~/.ssh/agent.sock" },
      }),
    });
    assert.strictEqual(overridden.remoteGitSshAuthSock, "/run/stable.sock");
  });
});
