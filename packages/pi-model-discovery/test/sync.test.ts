import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { parse } from "jsonc-parser";
import { startSession } from "../../../test/session.ts";
import { observer } from "./fixture.ts";

async function start(t: TestContext, models?: object[], response: unknown = { data: [{ id: "new" }] },
    extra: Record<string, unknown> = {}) {
  const requests: unknown[] = [];
  const server = createServer((req, res) => {
    requests.push([req.url, req.headers.authorization, req.headers["x-gateway"]]);
    res.end(JSON.stringify(extra[req.url!] ?? response));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const local = { api: "openai-completions", baseUrl, apiKey: "dummy", headers: { "X-Gateway": "local" }, syncModels: true, models };
  const other = { ...local, baseUrl: `${baseUrl}/other`, syncModels: false, models: [{ id: "untouched" }] };
  const providers = models ? { local, other } : { local };
  const original = `// Keep this comment\n${JSON.stringify({ providers }, null, 2)}\n`;
  const { bind, ready } = observer();
  const session = await startSession(t, cwd => {
    writeFileSync(join(cwd, "models.json"), original);
    return {
      settings: { defaultProvider: "local", defaultModel: "old" },
      extension: pi => bind(pi, cwd),
    };
  });
  await ready();
  const cwd = session.sessionManager.getCwd();
  const read = () => readFileSync(join(cwd, "models.json"), "utf8");
  return { session, cwd, read, requests, ready, local, other, respond: (payload: unknown) => { response = payload; } };
}

test("sync replaces stale IDs, persists metadata, and selects a replacement without changing defaults", async t => {
  const keep = { id: "keep", name: "Friendly", contextWindow: 2048, maxTokens: 1024, headers: { "X-Model": "keep" } };
  const override = { id: "custom", baseUrl: "http://localhost:1234/v1", contextWindow: 1234 };
  const { session, cwd, read, requests, local, other } = await start(t, [{ id: "old" }, keep, override], {
    data: [
      { id: "new", max_model_len: 65536, input_modalities: ["text", "image"], supports_reasoning: true, max_output_tokens: 8192 },
      { id: "keep", max_model_len: 16384 },
      { id: "custom", max_model_len: 4000 },
    ],
  });
  assert.equal(session.model?.id, "new");
  assert.equal(session.settingsManager.getDefaultModel(), "old");
  assert.equal(session.modelRuntime.getModel("local", "old"), undefined);
  assert.equal(session.modelRuntime.getModel("local", "keep")?.contextWindow, 16384);
  assert.equal(session.model?.contextWindow, 65536);
  assert.deepEqual(session.model?.input, ["text", "image"]);
  const expected = [{ ...keep, contextWindow: 16384 }, override,
    { id: "new", contextWindow: 65536, input: ["text", "image"], reasoning: true, maxTokens: 8192 }];
  assert.deepEqual(parse(read()).providers, { local: { ...local, models: expected }, other });
  assert.match(read(), /^\/\/ Keep this comment/);
  assert.deepEqual(readdirSync(cwd).filter(name => name.startsWith("models.json")), ["models.json"]);
  assert.deepEqual(requests, [["/v1/models", "Bearer dummy", "local"]]);
});

test("a provider with no models gets a usable catalog on startup and picks up changes on reload", async t => {
  const { session, read, respond, ready } = await start(t);
  assert.deepEqual(parse(read()).providers.local.models, [{ id: "new" }]);
  assert.equal(session.model?.id, "new");
  assert.ok(session.modelRuntime.getAvailableSnapshot().some(m => m.provider === "local" && m.id === "new"));
  respond({ data: [{ id: "second", max_model_len: 8192 }] });
  await session.reload();
  await ready();
  assert.deepEqual(parse(read()).providers.local.models, [{ id: "second", contextWindow: 8192 }]);
  assert.equal(session.modelRuntime.getModel("local", "new"), undefined);
  assert.equal(session.modelRuntime.getModel("local", "second")?.contextWindow, 8192);
});

test("SGLang sync uses model-specific info and chat schema without changing preferences", async t => {
  const local = {
    id: "old", input: ["text"], reasoning: false, samplingParams: { temperature: 0.3 },
    compat: { supportsStore: false, maxTokensField: "max_tokens" },
    inputLimits: { images: { resize: { maxWidth: 768 } } },
  };
  const { read, session, requests } = await start(t, [local], { data: [
    { id: "old", owned_by: "sglang", max_model_len: 32768, max_images_per_request: 4 },
    { id: "adapter", owned_by: "sglang", parent: "old" },
  ] }, {
    "/model_info": { served_model_name: "old", has_image_understanding: true, reasoning_parser: "qwen3",
      preferred_sampling_params: { temperature: 0.8 } },
    "/openapi.json": { components: { schemas: {
      ChatCompletionRequest: { properties: { max_completion_tokens: {}, reasoning_effort: {}, stream_options: {} } },
      StreamOptions: { properties: { include_usage: {} } },
    } } },
  });
  const [base, adapter] = parse(read()).providers.local.models;
  assert.deepEqual(base, {
    ...local, contextWindow: 32768, input: ["text", "image"], reasoning: true,
    compat: { supportsStore: false, maxTokensField: "max_completion_tokens", supportsReasoningEffort: true,
      supportsUsageInStreaming: true },
    inputLimits: { images: { resize: { maxWidth: 768 }, maxPerRequest: 4 } },
  });
  assert.equal(adapter.reasoning, undefined);
  assert.equal(adapter.input, undefined);
  assert.deepEqual(session.model?.inputLimits, base.inputLimits);
  assert.ok(session.modelRuntime.getModel("local", "adapter"));
  assert.equal(requests.length, 3);
});

test("vLLM can advertise a thinking budget field without proving every model reasons", async t => {
  const { read } = await start(t, [{ id: "old" }], { data: [
    { id: "old", owned_by: "vllm", max_model_len: 8192, limit_mm_per_prompt: { image: { count: 3 } } },
  ] }, {
    "/openapi.json": { components: { schemas: { ChatCompletionRequest: { properties: {
      thinking_token_budget: {}, max_tokens: {}, temperature: {}, priority: {},
    } } } } },
  });
  assert.deepEqual(parse(read()).providers.local.models, [{
    id: "old", contextWindow: 8192, inputLimits: { images: { maxPerRequest: 3 } },
    compat: { thinkingTokenBudgetField: "thinking_token_budget", maxTokensField: "max_tokens" },
  }]);
});

test("startup returns while providers are queried concurrently; a manual selection wins", { timeout: 5000 }, async t => {
  const responses = new Map<string, ServerResponse>();
  const both = Promise.withResolvers<void>();
  const server = createServer((req, res) => {
    responses.set(req.url!, res);
    if (responses.size === 2) both.resolve();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const provider = (name: string) => ({
    api: "openai-completions", baseUrl: `http://127.0.0.1:${address.port}/${name}/v1`,
    apiKey: "local", syncModels: true, models: [{ id: "old" }],
  });
  const { bind, ready } = observer();
  const session = await startSession(t, cwd => {
    const providers = { a: provider("a"), b: provider("b") };
    writeFileSync(join(cwd, "models.json"), JSON.stringify({ providers }));
    return { settings: { defaultProvider: "a", defaultModel: "old" }, extension: pi => bind(pi, cwd) };
  });
  await both.promise;
  await session.setModel(session.modelRuntime.getModel("b", "old")!);
  assert.equal(responses.get("/a/v1/models")?.destroyed, false);
  responses.get("/a/v1/models")!.end(JSON.stringify({ data: [{ id: "replacement" }] }));
  responses.get("/b/v1/models")!.end(JSON.stringify({ data: [{ id: "old" }, { id: "second" }] }));
  await ready();
  assert.equal(session.model?.provider, "b");
  assert.equal(session.model?.id, "old");
  assert.ok(session.modelRuntime.getModel("a", "replacement"));
  assert.ok(session.modelRuntime.getModel("b", "second"));
});

test("a user edit made during a request is not overwritten", async t => {
  const { cwd, session, read, respond, ready } = await start(t, [{ id: "old" }], { data: [{ id: "old" }] });
  const edited = `// Edited while syncing\n${read()}`;
  respond({ toJSON() {
    writeFileSync(join(cwd, "models.json"), edited);
    return { data: [{ id: "replacement" }] };
  } });
  await session.reload();
  await ready();
  assert.equal(read(), edited);
  assert.equal(session.model?.id, "old");
  assert.deepEqual(readdirSync(cwd).filter(name => name.startsWith("models.json")), ["models.json"]);
});

test("the active ID retains missing settings and ignores incomplete catalogs on reload", async t => {
  const { session, read, respond, ready } = await start(t, [{ id: "old", maxTokens: 200 }], {
    data: [{ id: "old", max_model_len: 3000 }, { id: "new" }],
  });
  assert.equal(session.getContextUsage()?.contextWindow, 3000);
  assert.equal(session.model?.maxTokens, 200);
  const synced = read();
  for (const payload of [{ data: [] }, { data: [{ id: "new" }, {}] }, { data: [{ id: "new" }], has_more: true }]) {
    respond(payload);
    await session.reload();
    await ready();
    assert.equal(read(), synced);
    assert.equal(session.model?.id, "old");
    assert.equal(session.model?.contextWindow, 3000);
  }
});
