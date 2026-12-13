import type { Api, Model, OpenAICompletionsCompat } from "@earendil-works/pi-ai";

type ChatModel = Model<"openai-completions">;
export type Capabilities = Partial<Pick<ChatModel, "contextWindow" | "maxTokens" | "input" | "reasoning" | "inputLimits" | "compat">>;

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function inputs(value: unknown): ChatModel["input"] | undefined {
  if (!Array.isArray(value)) return;
  const input: ChatModel["input"] = [];
  if (value.includes("text")) input.push("text");
  if (value.includes("image")) input.push("image");
  return input.length ? input : undefined;
}

// An incomplete catalog is not authoritative enough to delete configured IDs.
export function catalog(payload: unknown): Map<string, Capabilities> | undefined {
  if (!record(payload) || !Array.isArray(payload.data) || !payload.data.length ||
      payload.error || payload.has_more || payload.next_page || payload.next) return;
  const models = new Map<string, Capabilities>();
  for (const card of payload.data) {
    if (!record(card) || typeof card.id !== "string" || !card.id.trim()) return;
    models.set(card.id, capabilities(card));
  }
  return models;
}

function capabilities(card: Record<string, unknown>): Capabilities {
  const result: Capabilities = {};
  const meta = record(card.meta) ? card.meta : {};
  const context = [card.max_model_len, card.context_length, card.context_window, meta.n_ctx].find(positiveInteger);
  const output = [card.max_output_tokens, card.max_completion_tokens, card.max_tokens].find(positiveInteger);
  if (context) result.contextWindow = context;
  if (output) result.maxTokens = output;

  const architecture = record(card.architecture) ? card.architecture : {};
  const flags = record(card.capabilities) ? card.capabilities : {};
  const tags = Array.isArray(card.capabilities) ? card.capabilities : [];
  const input = inputs(card.input_modalities) ?? inputs(architecture.input_modalities) ?? inputs(card.modalities);
  const vision = card.supports_vision ?? card.has_image_understanding ?? flags.vision;
  if (input) result.input = input;
  else if (typeof vision === "boolean") result.input = vision ? ["text", "image"] : ["text"];
  else if (tags.includes("vision")) result.input = ["text", "image"];

  const limit = record(card.limit_mm_per_prompt) ? card.limit_mm_per_prompt.image : undefined;
  const count = record(limit) ? limit.count : limit;
  const images = [card.max_images_per_request, card.max_images_per_prompt, count].find(positiveInteger);
  if (images) result.inputLimits = { images: { maxPerRequest: images } };
  if (count === 0) result.input = ["text"];

  const reasoning = card.supports_reasoning ?? flags.reasoning ?? card.reasoning;
  if (typeof reasoning === "boolean") result.reasoning = reasoning;
  else if (tags.includes("reasoning")) result.reasoning = true;
  return result;
}

// Use the server's actual request schema, not a version or model-name heuristic.
export function chatCompat(schema: unknown): OpenAICompletionsCompat | undefined {
  if (!record(schema) || !record(schema.components) || !record(schema.components.schemas)) return;
  const schemas = schema.components.schemas;
  const request = schemas.ChatCompletionRequest ?? schemas["ChatCompletionRequest-Input"];
  if (!record(request) || !record(request.properties)) return;
  const fields = request.properties;
  const result: OpenAICompletionsCompat = {};
  if (record(fields.max_completion_tokens)) result.maxTokensField = "max_completion_tokens";
  else if (record(fields.max_tokens)) result.maxTokensField = "max_tokens";
  if (record(fields.reasoning_effort)) result.supportsReasoningEffort = true;
  const stream = schemas.StreamOptions;
  if (record(fields.stream_options) && record(stream) && record(stream.properties) && record(stream.properties.include_usage)) {
    result.supportsUsageInStreaming = true;
  }
  for (const field of ["thinking_token_budget", "thinking_budget", "thinking_budget_tokens"] as const) {
    if (record(fields[field])) {
      result.thinkingTokenBudgetField = field;
      break;
    }
  }
  return Object.keys(result).length ? result : undefined;
}

// The server may report just one nested limit. Keep unrelated local options.
export function mergeCapabilities(previous: Pick<Model<Api>, "inputLimits" | "compat">, detected: Capabilities, api?: string) {
  const result = { ...detected };
  if (detected.inputLimits) {
    result.inputLimits = {
      ...previous.inputLimits,
      images: { ...previous.inputLimits?.images, ...detected.inputLimits.images },
    };
  }
  if (detected.compat && api === "openai-completions") result.compat = { ...previous.compat, ...detected.compat };
  else delete result.compat;
  return result;
}
