import { randomUUID } from "node:crypto";
import { readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";
import { type Capabilities, mergeCapabilities } from "./capabilities.ts";
import { compatible, discover } from "./discovery.ts";

type Entry = { id: string; baseUrl?: string; api?: string } & Capabilities;
type Provider = { baseUrl?: string; api?: string; syncModels?: boolean; models?: Entry[] };
type Catalog = Map<string, Capabilities>;

export async function readConfig(agentDir: string) {
  const path = await realpath(join(agentDir, "models.json"));
  const text = await readFile(path, "utf8");
  const errors: ParseError[] = [];
  const config = parse(text.replace(/^\uFEFF/, ""), errors, { allowTrailingComma: true });
  if (errors.length || !config?.providers) return;
  return { path, text, providers: config.providers as Record<string, Provider> };
}

export type Config = NonNullable<Awaited<ReturnType<typeof readConfig>>>;

export function managed(provider: Provider, entry: Entry) {
  const endpoint = entry.baseUrl ?? provider.baseUrl;
  return compatible(entry.api ?? provider.api) &&
    endpoint?.replace(/\/+$/, "") === provider.baseUrl?.replace(/\/+$/, "");
}

// Preserve settings and ordering on matching entries. A model with its own
// endpoint or protocol reserves its ID but isn't managed by this catalog.
function reconcile(provider: Provider, catalog: Catalog) {
  const remaining = new Map(catalog);
  const models: Entry[] = [];
  for (const entry of provider.models ?? []) {
    const detected = remaining.get(entry.id);
    remaining.delete(entry.id);
    if (!managed(provider, entry)) {
      models.push(entry);
    } else if (detected) {
      models.push({ ...entry, ...mergeCapabilities(entry, detected, entry.api ?? provider.api) });
    }
  }
  for (const [id, detected] of remaining) models.push({ id, ...mergeCapabilities({}, detected, provider.api) });
  return models;
}

async function save(config: Config, text: string, signal: AbortSignal) {
  // Keep any symlink intact and never expose a partially written credentials file.
  const temp = `${config.path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, text, { flag: "wx", mode: 0o600, signal });
    if (await readFile(config.path, "utf8") !== config.text) throw new Error("models.json changed during sync");
    signal.throwIfAborted();
    await rename(temp, config.path);
  } finally {
    await rm(temp, { force: true });
  }
}

export async function syncProviders(config: Config, ctx: ExtensionContext, signal: AbortSignal) {
  const names = Object.keys(config.providers).filter(name => config.providers[name]?.syncModels === true);
  const catalogs = new Map<string, Catalog>();
  if (!names.length) return catalogs;

  // /reload can pick up a new endpoint or credentials before Pi's model picker does.
  const registry = ctx.modelRegistry;
  await registry.refresh({ providers: names, allowNetwork: false, signal });
  const results = await Promise.allSettled(names.map(async name => {
    const { baseUrl, api } = config.providers[name];
    if (!baseUrl || !compatible(api) || registry.getProvider(name)?.baseUrl !== baseUrl) return;
    const auth = await registry.getProviderAuth(name);
    if (auth) return discover(baseUrl, auth.auth, signal);
  }));
  signal.throwIfAborted();

  let text = config.text;
  const changed: string[] = [];
  for (const [index, name] of names.entries()) {
    const result = results[index];
    if (result.status === "rejected" || !result.value) {
      if (ctx.hasUI) ctx.ui.notify(`Model sync skipped for ${name}: no complete catalog.`, "warning");
      continue;
    }
    const catalog = result.value;
    catalogs.set(name, catalog);
    const provider = config.providers[name];
    const models = reconcile(provider, catalog);
    if (isDeepStrictEqual(provider.models, models)) continue;
    const edits = modify(text, ["providers", name, "models"], models, {
      formattingOptions: { insertSpaces: true, tabSize: 2 },
    });
    text = applyEdits(text, edits);
    changed.push(name);
  }
  if (changed.length) {
    await save(config, text, signal);
    await registry.refresh({ providers: changed, allowNetwork: false, signal });
  }
  return catalogs;
}
