import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { discover } from "../src/discovery.ts";

async function endpoint(t: TestContext, images: Record<string, [number, unknown]>) {
  const probes: { model: string; image?: string; auth?: string }[] = [];
  const catalog = Object.keys(images).map(id => ({ id, owned_by: "vllm", max_model_len: 4096 }));
  const server = createServer(async (req, res) => {
    if (req.url === "/proxy/v1/models") {
      res.end(JSON.stringify({ data: [...catalog, { id: "explicit", owned_by: "vllm", input_modalities: ["text"] }] }));
      return;
    }
    if (req.method !== "POST" || req.url !== "/proxy/tokenize") return res.writeHead(404).end();
    let body = "";
    for await (const chunk of req) body += chunk;
    const { model, messages } = JSON.parse(body);
    const image = messages[0].content[0].image_url?.url;
    probes.push({ model, image, auth: req.headers.authorization });
    const [status, response] = image ? images[model] : [200, { count: 2, tokens: [1, 2] }];
    res.writeHead(status).end(JSON.stringify(response));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/proxy/v1`;
  return { url, probes };
}

test("vLLM image preprocessing compares token counts and respects explicit modalities", async t => {
  const { url, probes } = await endpoint(t, {
    vision: [200, { count: 4, tokens: [1, 3, 4, 2] }],
    ignored: [200, { count: 2, tokens: [1, 2] }],
    text: [400, { error: { message: "text is not a multimodal model" } }],
    // vLLM 0.35.0 serving Qwen3.5-4B with --language-model-only.
    disabled: [400, { error: { message: "At most 0 image(s) may be provided in one prompt. (parameter=image)",
      type: "BadRequestError", param: "image", code: 400 } }],
  });
  const models = await discover(url, { apiKey: "local-key" }, new AbortController().signal);
  assert.deepEqual(models?.get("vision")?.input, ["text", "image"]);
  assert.equal(models?.get("ignored")?.input, undefined);
  assert.deepEqual(models?.get("text")?.input, ["text"]);
  assert.deepEqual(models?.get("disabled")?.input, ["text"]);
  assert.equal(probes.some(p => p.model === "explicit"), false);
  assert.match(probes[0].image!, /^data:image\/png;base64,iVBOR/);
  assert.equal(probes[1].image, undefined);
  assert.ok(probes.every(p => p.auth === "Bearer local-key"));
});

test("in-memory detection only probes the selected vLLM model and preserves unknowns", async t => {
  const { url, probes } = await endpoint(t, {
    other: [404, {}], selected: [400, { error: { message: "Chat template not found" } }],
  });
  const models = await discover(url, {}, new AbortController().signal, { id: "selected" });
  assert.deepEqual(probes.map(p => p.model), ["selected"]);
  assert.deepEqual(models?.get("selected"), { contextWindow: 4096 });
});
