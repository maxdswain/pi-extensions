import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createCodemodeExtension } from "@earendil-works/pi-coding-agent";
import { activeTool, startSession } from "../../../test/session.ts";
import permissions from "../src/index.ts";

test("a Codemode script cannot grant its own nested write calls", async (t) => {
  const session = await startSession(t, (cwd) => {
    writeFileSync(join(cwd, "permissions.jsonc"), JSON.stringify({
      guardrails: [{ action: "path", resource: "protected.txt", effect: "deny" }],
      permissions: [{ action: "*", resource: "*", effect: "allow" }],
    }));
    return {
      extension: async (pi) => {
        permissions(pi, cwd);
        await createCodemodeExtension()(pi);
      },
    };
  });
  session.setActiveToolsByName(["codemode", "write"]);
  const code = `
    await tools.write({ path: "allowed.txt", content: "ok" });
    await tools.write({ path: "protected.txt", content: "blocked" });
  `;
  // Nested tools require a parent assistant call. Supply one without querying a model.
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  session.agent.state.messages = [{
    role: "assistant", api: "openai-responses", provider: "fixture", model: "fixture", timestamp: Date.now(),
    content: [{ type: "toolCall", id: "parent", name: "codemode", arguments: { code } }],
    stopReason: "toolUse", usage: { ...tokens, totalTokens: 0, cost: { ...tokens, total: 0 } },
  }];
  const result = await activeTool(session, "codemode").execute("parent", { code });
  assert.match(JSON.stringify(result.content), /Permissions: denied by rule or guardrail/);
  const { cwd } = session.extensionRunner.createContext();
  assert.equal(readFileSync(join(cwd, "allowed.txt"), "utf8"), "ok");
  assert.equal(existsSync(join(cwd, "protected.txt")), false);
});
