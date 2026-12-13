import { type Capabilities, record } from "./capabilities.ts";

// A solid red 112x112 PNG, large enough for common vision patch sizes.
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHAAAABwAQMAAAD8LmYIAAAAA1BMVEX/AAAZ4gk3AAAAFklEQVR42mNgGAWjYBSMglEwCgYeAAAGkAAB8Q2GVgAAAABJRU5ErkJggg==";
const text = { type: "text", text: "Color?" };
const image = { type: "image_url", image_url: { url: png } };

async function probe(url: URL, options: RequestInit, model: string): Promise<Capabilities["input"]> {
  async function tokenize(content: (typeof text | typeof image)[]) {
    const body = JSON.stringify({ model, messages: [{ role: "user", content }] });
    const response = await fetch(url, { ...options, method: "POST", body });
    const data: unknown = await response.json();
    if (!record(data)) return;
    if (response.ok && Number.isSafeInteger(data.count) && Array.isArray(data.tokens) &&
        data.count === data.tokens.length && data.count > 0) return data.count;
    if (response.status !== 400) return;
    const message = record(data.error) ? data.error.message : data.message;
    if (typeof message === "string" && /not a multi-?modal model|at most 0 image\(s\)/i.test(message)) return false;
  }

  // /tokenize runs vLLM's multimodal preprocessor without generating a reply.
  // A server silently dropping images should not count as a positive result.
  const withImage = await tokenize([image, text]);
  if (withImage === false) return ["text"];
  if (!withImage) return;
  const withoutImage = await tokenize([text]);
  if (withoutImage && withImage > withoutImage) return ["text", "image"];
}

export async function detectVision(models: Map<string, Capabilities>, url: URL, options: RequestInit, selectedId?: string) {
  const headers = new Headers(options.headers);
  headers.set("content-type", "application/json");
  // Bound work on servers advertising many adapters. Providers still run in parallel.
  for (const [id, model] of models) {
    if (options.signal?.aborted) break;
    if (model.input || (selectedId && id !== selectedId)) continue;
    const input = await probe(url, { ...options, headers }, id).catch(() => undefined);
    if (input) model.input = input;
  }
}
