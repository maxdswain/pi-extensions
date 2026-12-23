import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { startSession } from "../../../test/session.ts";
import { parseConfig } from "../src/config.ts";
import permissions from "../src/index.ts";

for (const [provider, model, endpoint] of [
  ["openai", "gpt-6-luna", "/v1/decisions"], ["typesafe", "jev-latest", "/v1/systemone"],
] as const) {
  test(`Pi sends a three-way policy choice to ${endpoint}`, async (t) => {
    const requests: { path: string | undefined; auth: string | undefined; body: string }[] = [];
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push({ path: req.url, auth: req.headers.authorization, body });
      const answer = { type: "choice", choice: "allow", confidence: 1 };
      const probabilities = { allow: 1, deny: 0, unsure: 0 };
      const answers = provider === "openai"
        ? [{ ...answer, name: "decision", probabilities: Object.entries(probabilities).map(([value, probability]) => ({ value, probability })) }]
        : { decision: { ...answer, probabilities } };
      res.end(JSON.stringify({ answers }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.close(); server.closeAllConnections(); });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    const providers = { [provider]: { apiKey: "local-fixture", baseUrl } };
    const proxy = `http://127.0.0.1:${address.port}/proxy/v1/`;
    for (const override of [undefined, proxy]) {
      const judge = { type: "classifier", provider, model, policies: ["Allow local tests only."], baseUrl: override };
      const session = await startSession(t, (cwd) => {
        writeFileSync(join(cwd, "models.json"), JSON.stringify({ providers }));
        writeFileSync(join(cwd, "permissions.jsonc"), JSON.stringify({ judge }));
        return { extension: (pi) => permissions(pi, cwd) };
      });
      const runner = session.extensionRunner;
      const result = await runner.emitToolCall({ type: "tool_call", toolName: "bash", toolCallId: "1", input: { command: "npm test" } });
      assert.equal(requests.length, 1);
      const request = requests.pop();
      assert.ok(request);
      assert.equal(request.path, override ? `/proxy${endpoint}` : endpoint);
      assert.equal(request.auth, "Bearer local-fixture");
      for (const word of ["Allow local tests only.", "npm test", "allow", "deny", "unsure"]) assert.ok(request.body.includes(word));
      assert.equal(result, undefined);
      assert.equal(runner.createContext().modelRegistry.findOfType("classifier", provider, model)?.baseUrl, baseUrl);
    }
  });
}

test("classifier base URLs accept HTTPS and loopback only, with no ambiguous settings", () => {
  const parse = (overrides: object) => parseConfig(JSON.stringify({ judge: {
    type: "classifier", provider: "openai", model: "gpt-6-luna", policies: ["Ask"], ...overrides,
  } })).judge;
  const baseUrl = "https://proxy.example.org/v1";
  assert.deepEqual(parse({ base_url: `${baseUrl}/` }), parse({ baseUrl }));
  assert.throws(() => parse({ baseUrl, base_url: baseUrl }));
  assert.throws(() => parse({ baseUrl, type: "chat" }));
  assert.throws(() => parse({ baseUrl, provider: "other" }));
  for (const value of ["", "not a URL", "http://proxy.example.org", "https://user:pass@example.org",
    "file:///tmp/key", `${baseUrl}?token=x`, `${baseUrl}#fragment`]) {
    assert.throws(() => parse({ baseUrl: value }), value);
  }
});
