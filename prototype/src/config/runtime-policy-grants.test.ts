// The provenance `composeRuntimeGrants` records, and the host helpers the
// effective policy and its compilers share. The existing `runtime-policy`
// tests pin the composed lists themselves.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { composeEffectivePolicy } from "./effective-policy.ts";
import {
  composeRuntimeGrants,
  composeRuntimePolicy,
  isAddressLiteral,
  isCanonicalHost,
  isLoopbackHost,
  RUNTIME_NET_GRANT_TABLE,
  RUNTIME_NET_GRANTS,
  RUNTIME_RUN_GRANT_TABLE,
  RUNTIME_RUN_GRANTS,
} from "./runtime-policy.ts";

const ENVELOPE = {
  identity: {
    principal: "principal-01",
    job: "job-01",
    run: "run-01",
    repositories: [],
    expiresAt: "2026-12-31T23:59:59.000Z",
  },
};

describe("the tagged grant tables", () => {
  it("derive the exported lists in table order", () => {
    assert.deepStrictEqual(
      [...RUNTIME_NET_GRANTS],
      RUNTIME_NET_GRANT_TABLE.map((row) => row.entry),
    );
    assert.deepStrictEqual(
      [...RUNTIME_RUN_GRANTS],
      RUNTIME_RUN_GRANT_TABLE.map((row) => row.entry),
    );
  });

  it("are frozen", () => {
    assert.ok(Object.isFrozen(RUNTIME_NET_GRANT_TABLE));
    assert.ok(Object.isFrozen(RUNTIME_NET_GRANT_TABLE[0]));
    assert.ok(Object.isFrozen(RUNTIME_RUN_GRANT_TABLE[0]));
  });

  it("grants loopback oMLX (8000) alongside llama.cpp (8080) as local-model", () => {
    const localEntries = new Map(
      RUNTIME_NET_GRANT_TABLE.filter((row) => row.role === "local-model")
        .map((row) => [row.entry, row.role]),
    );
    assert.strictEqual(localEntries.get("127.0.0.1:8000"), "local-model");
    assert.strictEqual(localEntries.get("localhost:8000"), "local-model");
    assert.strictEqual(localEntries.get("127.0.0.1:8080"), "local-model");
    assert.strictEqual(localEntries.get("localhost:8080"), "local-model");
  });
});

describe("composeRuntimeGrants", () => {
  it("lists the same entries as composeRuntimePolicy", () => {
    const inputs = {
      networkAllow: ["127.0.0.1:1234", "192.0.2.53:53"],
      nameserverGrants: ["192.0.2.53:53"],
      dolt: { host: "127.0.0.1", port: 3307 },
    };
    const grants = composeRuntimeGrants(inputs);
    const policy = composeRuntimePolicy(inputs);
    assert.deepStrictEqual(grants.net.map((g) => g.entry), [...policy.net]);
    assert.deepStrictEqual(grants.run.map((g) => g.entry), [...policy.run]);
  });

  it("keeps every source of an entry that two sources add", () => {
    const grants = composeRuntimeGrants({
      networkAllow: ["192.0.2.53:53"],
      nameserverGrants: ["192.0.2.53:53"],
    });
    const entry = grants.net.find((g) => g.entry === "192.0.2.53:53")!;
    assert.deepStrictEqual(entry.source, { kind: "network-allow" });
    assert.deepStrictEqual(entry.sources.map((s) => s.kind), [
      "network-allow",
      "nameserver",
    ]);
  });

  it("grants a host:port both as a nameserver and over TCP as two entries", async () => {
    const { projectRuntimePolicy } = await import("./effective-policy.ts");
    for (
      const [inputs, tcpRole] of [
        [{ networkAllow: ["192.0.2.53:53"], nameserverGrants: ["192.0.2.53:53"] }, "operator"],
        [{
          mcpServers: [{ url: "https://192.0.2.53:53/mcp" } as never],
          nameserverGrants: ["192.0.2.53:53"],
        }, "mcp"],
      ] as const
    ) {
      const policy = composeEffectivePolicy(inputs, ENVELOPE);
      const both = policy.network.entries.filter((e) => e.host === "192.0.2.53");
      assert.deepStrictEqual(
        both.map((e) => [e.role, e.protocol]),
        [[tcpRole, "tcp"], ["dns", "udp"]],
      );
      assert.deepStrictEqual(projectRuntimePolicy(policy), composeRuntimePolicy(inputs));
      const provider = policy.network.entries.find((e) =>
        e.host === "api.anthropic.com"
      )!;
      assert.strictEqual(provider.dns, "resolver:192.0.2.53:53");
    }
  });

  it("makes the smallest nameserver every named host's resolver", () => {
    const policy = composeEffectivePolicy({
      nameserverGrants: ["192.0.2.99:53", "192.0.2.53:53"],
    }, ENVELOPE);
    const provider = policy.network.entries.find((e) =>
      e.host === "api.anthropic.com"
    )!;
    assert.strictEqual(provider.dns, "resolver:192.0.2.53:53");
  });

  it("takes TLS hostname assurance from the configured scheme, not the port", () => {
    const policy = composeEffectivePolicy({
      mcpServers: [
        { url: "http://127.0.0.1:443/mcp" } as never,
        { url: "https://mcp.example.test:8443/mcp" } as never,
      ],
      networkAllow: ["api.example.test:443"],
    }, ENVELOPE);
    const assurance = (host: string, port: number) =>
      policy.network.entries.find((e) => e.host === host && e.port === port)!
        .hostnameAssurance;
    assert.strictEqual(assurance("127.0.0.1", 443), "none");
    assert.strictEqual(assurance("mcp.example.test", 8443), "tls");
    assert.strictEqual(assurance("api.example.test", 443), "none");
    assert.strictEqual(assurance("api.anthropic.com", 443), "tls");
  });

  it("claims TLS for an entry only when every source reaches it over https", () => {
    const policy = composeEffectivePolicy({
      mcpServers: [
        { url: "https://mcp.example.test:8443/mcp" } as never,
        { url: "http://mcp.example.test:8443/other" } as never,
      ],
      networkAllow: ["api.openai.com:443"],
    }, ENVELOPE);
    const assurance = (host: string) =>
      policy.network.entries.find((e) => e.host === host)!.hostnameAssurance;
    assert.strictEqual(assurance("mcp.example.test"), "none");
    assert.strictEqual(assurance("api.openai.com"), "none");
    assert.strictEqual(assurance("api.anthropic.com"), "tls");
  });

  it("gives a Dolt endpoint on a static port the database role, so it compiles", () => {
    const policy = composeEffectivePolicy({
      dolt: { host: "127.0.0.1", port: 8080 },
    }, ENVELOPE);
    const entry = policy.network.entries.find((e) =>
      e.host === "127.0.0.1" && e.port === 8080
    )!;
    assert.strictEqual(entry.role, "dolt");
  });

  it("gives a Dolt endpoint also listed in [network] allow the database role", () => {
    const policy = composeEffectivePolicy({
      networkAllow: ["127.0.0.1:3307"],
      dolt: { host: "127.0.0.1", port: 3307 },
    }, ENVELOPE);
    const entry = policy.network.entries.find((e) => e.port === 3307)!;
    assert.strictEqual(entry.role, "dolt");
  });
});

describe("the host helpers", () => {
  it("recognize a valid address literal and nothing that only contains one", () => {
    for (const host of ["192.0.2.1", "[::1]", "[2001:db8::1]"]) {
      assert.ok(isAddressLiteral(host), host);
    }
    for (
      const host of [
        "256.1.1.1",
        "01.2.3.4",
        "[garbage]",
        "[::1]@example.test/[x]",
        "[::1]:80/[foo]",
        "example.test",
      ]
    ) {
      assert.ok(!isAddressLiteral(host), host);
    }
  });

  it("recognize loopback in its canonical spellings", () => {
    for (
      const host of [
        "localhost",
        "a.localhost",
        "127.0.0.1",
        "127.9.9.9",
        "0.0.0.0",
        "[::1]",
        "[::]",
        "[0:0:0:0:0:0:0:1]",
        "[::ffff:127.0.0.1]",
        "[::ffff:0:0]",
        "[::ffff:0.0.0.0]",
      ]
    ) {
      assert.ok(isLoopbackHost(host), host);
    }
    for (const host of ["192.0.2.1", "example.test", "[2001:db8::1]", "[::ffff:192.0.2.1]", "localhost/x"]) {
      assert.ok(!isLoopbackHost(host), host);
    }
  });

  it("accept only the one spelling a URL gives a host", () => {
    for (const host of ["example.test", "192.0.2.1", "[::1]", "localhost"]) {
      assert.ok(isCanonicalHost(host), host);
    }
    for (
      const host of [
        "127.1",
        "LOCALHOST",
        "localhost.",
        "[0:0:0:0:0:0:0:1]",
        "example.test:80",
        "user@example.test",
        "not a host",
        "",
      ]
    ) {
      assert.ok(!isCanonicalHost(host), host);
    }
  });
});
