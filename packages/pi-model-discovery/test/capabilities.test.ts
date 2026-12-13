import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { startSession } from "../../../test/session.ts";
import { catalog } from "../src/capabilities.ts";
import { observer } from "./fixture.ts";

const id = "org/model";

function parse(fields: Record<string, unknown>) {
  return catalog({ data: [{ id, ...fields }] })?.get(id);
}

test("vLLM and SGLang cards only change the advertised context window", () => {
  for (const owned_by of ["vllm", "sglang"]) {
    assert.deepEqual(parse({ owned_by, max_model_len: 32768, root: "vision", permission: [] }),
      { contextWindow: 32768 });
  }
});

test("llama.cpp uses the active slot size rather than the trained context length", () => {
  assert.deepEqual(parse({ owned_by: "llamacpp", meta: { n_ctx: 8192, n_ctx_train: 131072 },
    architecture: { input_modalities: ["text", "image"] } }),
    { contextWindow: 8192, input: ["text", "image"] });
});

test("reads alternate limits, explicit input lists and capability flags", () => {
  assert.deepEqual(parse({ context_length: 8192, max_output_tokens: 512,
    architecture: { input_modalities: ["image", "audio", "text", "image"] }, supports_reasoning: false }),
    { contextWindow: 8192, maxTokens: 512, input: ["text", "image"], reasoning: false });
  assert.deepEqual(parse({ capabilities: { vision: false, reasoning: true } }), { input: ["text"], reasoning: true });
  assert.deepEqual(parse({ capabilities: ["vision", "reasoning"] }), { input: ["text", "image"], reasoning: true });
  assert.deepEqual(parse({ input_modalities: ["text"], supports_vision: true }), { input: ["text"] });
});

test("ignores malformed values and never substitutes a different model", () => {
  for (const payload of [null, {}, { data: {} }, { data: [null, { id: "model", max_model_len: 999 }] }]) {
    assert.equal(catalog(payload)?.get(id), undefined);
  }
  assert.deepEqual(parse({ max_model_len: -1, max_tokens: 1.5, context_window: "4096",
    capabilities: ["tools"], supports_vision: "false", reasoning: {}, input_modalities: ["audio"] }), {});
});

async function start(t: TestContext, handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const host = `http://127.0.0.1:${address.port}`;
  const provider = {
    baseUrl: `${host}/proxy/v1/`, api: "openai-completions", apiKey: "local-key", headers: { "X-Gateway": "test" },
    models: [
      { id, contextWindow: 4096, maxTokens: 512, input: ["text"], headers: { "X-Model": "first" } },
      { id: "second", api: "openai-responses", baseUrl: `${host}/v1`, input: ["text", "image"] },
      { id: "third", api: "anthropic-messages" },
    ],
  };
  const file = `// Local models\n${JSON.stringify({ providers: { local: provider } })}`;
  const { bind, ready } = observer();
  const session = await startSession(t, (cwd) => {
    writeFileSync(join(cwd, "models.json"), file);
    return {
      settings: { defaultProvider: "local", defaultModel: id },
      extension: (pi) => bind(pi, cwd),
    };
  });
  await ready();
  assert.equal(session.model?.id, id);
  assert.equal(readFileSync(join(session.sessionManager.getCwd(), "models.json"), "utf8"), file);
  return { session, ready };
}

test("detects with Pi's auth on startup but never queries on model changes", async (t) => {
  const requests: unknown[] = [];
  const { session } = await start(t, (req, res) => {
    requests.push([req.method, req.url, req.headers.authorization, req.headers["x-gateway"], req.headers["x-model"]]);
    res.end(JSON.stringify({ data: [
      { id: "second", max_model_len: 16384, input_modalities: ["text"] },
      { id, max_model_len: 65536, max_completion_tokens: 2048, supports_vision: true, supports_reasoning: true },
    ] }));
  });
  const first = session.model!;
  assert.equal(session.getContextUsage()?.contextWindow, 65536);
  assert.equal(first.maxTokens, 2048);
  assert.deepEqual(first.input, ["text", "image"]);
  assert.equal(first.reasoning, true);
  const second = session.modelRuntime.getModel("local", "second")!;
  assert.deepEqual(second.input, ["text", "image"]);
  await session.setModel(second);
  assert.equal(session.getContextUsage()?.contextWindow, 128000);
  assert.deepEqual(session.model?.input, ["text", "image"]);
  await session.setModel(session.modelRuntime.getModel("local", "third")!);
  await session.setModel({ ...first, id: "unlisted" });
  assert.deepEqual(requests, [
    ["GET", "/proxy/v1/models", "Bearer local-key", "test", "first"],
  ]);
});

test("supports slash-only endpoints and drops stale metadata on reload or failure", async (t) => {
  let status = 200;
  const { session, ready } = await start(t, (req, res) => {
    if (req.url !== "/proxy/v1/models/") return res.writeHead(404).end();
    res.writeHead(status).end(status === 200 ? JSON.stringify({ data: [{ id, max_model_len: 8192 }] }) : "offline");
  });
  assert.equal(session.model?.contextWindow, 8192);
  assert.equal(session.model?.maxTokens, 512);
  status = 503;
  await session.reload();
  await ready();
  assert.equal(session.model?.contextWindow, 4096);
});

test("ignores invalid JSON and never follows redirects carrying custom headers", async (t) => {
  const paths: (string | undefined)[] = [];
  const { session } = await start(t, (req, res) => {
    paths.push(req.url);
    if (req.url === "/proxy/v1/models") return res.writeHead(307, { location: "/other" }).end();
    res.end("not JSON");
  });
  assert.equal(session.model?.contextWindow, 4096);
  assert.deepEqual(paths, ["/proxy/v1/models", "/proxy/v1/models/"]);
});
