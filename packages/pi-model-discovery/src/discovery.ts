import type { Api, Model, ModelAuth } from "@earendil-works/pi-ai";
import { detectVision } from "./vllm.ts";
import { type Capabilities, catalog, chatCompat, record } from "./capabilities.ts";

export function compatible(api?: string) {
  return api === "openai-completions" || api === "openai-responses";
}

function endpoint(url: URL, path: string) {
  const target = new URL(url);
  target.pathname = url.pathname.replace(/\/v1\/models\/?$/, `/${path}`);
  return target;
}

async function extra(url: URL, path: string, options: RequestInit): Promise<unknown> {
  const response = await fetch(endpoint(url, path), options);
  if (response.ok) return response.json();
  await response.body?.cancel();
}

async function enrich(models: Map<string, Capabilities>, owner: string, url: URL, options: RequestInit, selectedId?: string) {
  if (!/\/v1\/models\/?$/.test(url.pathname)) return;
  if (!["vllm", "sglang", "tokenspeed"].includes(owner)) return;
  const [schema, info] = await Promise.all([
    extra(url, "openapi.json", options).catch(() => undefined),
    owner === "sglang" ? extra(url, "model_info", options).catch(() => undefined) : undefined,
    owner === "vllm" ? detectVision(models, endpoint(url, "tokenize"), options, selectedId) : undefined,
  ]);
  const compat = chatCompat(schema);
  if (compat) for (const model of models.values()) model.compat = compat;

  // SGLang's /model_info describes the base model, not every listed adapter.
  if (!record(info)) return;
  const id = info.served_model_name ?? info.model_path;
  const model = typeof id === "string" ? models.get(id) : undefined;
  if (!model) return;
  if (typeof info.has_image_understanding === "boolean") {
    model.input = info.has_image_understanding ? ["text", "image"] : ["text"];
  }
  if (typeof info.reasoning_parser === "string" && info.reasoning_parser.trim() && info.reasoning_parser !== "none") {
    model.reasoning ??= true;
  }
}

export async function discover(baseUrl: string, auth: ModelAuth, signal: AbortSignal, selected?: Pick<Model<Api>, "id" | "headers">) {
  const url = new URL(baseUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  if (auth.baseUrl && auth.baseUrl !== baseUrl) return;
  url.pathname = `${url.pathname.replace(/\/+$/, "") || "/v1"}/models`;

  const headers = new Headers(selected?.headers);
  if (auth.apiKey && !headers.has("authorization")) headers.set("authorization", `Bearer ${auth.apiKey}`);
  for (const [key, value] of Object.entries(auth.headers ?? {})) {
    if (value === null) headers.delete(key);
    else headers.set(key, value);
  }

  // Some servers require the trailing slash. Never forward credentials to a redirect target.
  const options = { headers, signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]), redirect: "manual" } as const;
  let response = await fetch(url, options);
  if (response.status === 404 || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel();
    url.pathname += "/";
    response = await fetch(url, options);
  }
  if (!response.ok || response.status === 206 || /rel="?next\b/i.test(response.headers.get("link") ?? "")) {
    await response.body?.cancel();
    return;
  }
  const payload = await response.json();
  const models = catalog(payload);
  if (models) {
    const owner = payload.data[0].owned_by;
    if (typeof owner === "string" && payload.data.every((card: { owned_by?: string }) => card.owned_by === owner)) {
      // Cold vLLM schema generation and image preprocessing can exceed the
      // catalog deadline. Give all of its optional probes one shared budget.
      const engine = owner.toLowerCase();
      const probes = engine === "vllm"
        ? { ...options, signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]) }
        : options;
      await enrich(models, engine, url, probes, selected?.id);
    }
  }
  return models;
}
