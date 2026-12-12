// The caller's view of a denied tool call (`invoke.ts`): the refusal is the one
// the inline flow returned, and deciding it reads no session grant. The plan the
// denial carries is the planner's own concern and is pinned there
// (`decide-tool-call-once.test.ts`); this file pins what a caller observes.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionGrants } from "./definition.ts";
import { invokeCommand } from "./invoke.ts";
import { createCommandRegistry } from "./registry.ts";
import {
  call,
  command,
} from "../../testing/builders/tool-call.ts";

describe("invokeCommand: a denied call", () => {
  it("keeps its refusal and reads no session grant", async () => {
    // A denied call is refused for the reason the policy gave, before any
    // approval work. Nothing about the session's grants is read for it: no
    // registry, and no scoping declaration, so a declaration that throws cannot
    // turn a refusal into a different failure.
    let executed = false;
    const denied = command({
      permission: { effects: [], defaultDecision: "deny", resources: [] },
      executor: () => {
        executed = true;
        return Promise.resolve("should not happen");
      },
    });
    Object.defineProperty(denied, "grantArguments", {
      enumerable: true,
      configurable: true,
      get: () => {
        throw new Error("the scoping declaration was read");
      },
    });
    const consulted: string[] = [];
    const context: { readonly sessionGrants: SessionGrants } = {
      get sessionGrants(): SessionGrants {
        consulted.push("registry");
        throw new Error("the session registry was read");
      },
    };

    const result = await invokeCommand(
      createCommandRegistry([denied]),
      call({ command: "ls" }),
      () => Promise.resolve({ decision: "approve" }),
      context,
    );

    assert.partialDeepStrictEqual(result, {
      decision: "deny",
      authzBasis: "policy:deny:default",
      isError: true,
      // The policy's own explanation is what the caller reads. Without it, any
      // unrelated text in its place would satisfy the rest of this case.
      reason: "command default decision is deny",
    });
    assert.equal(executed, false, "the executor never runs");
    assert.deepEqual(consulted, [], "the registry is never read");
  });
});
