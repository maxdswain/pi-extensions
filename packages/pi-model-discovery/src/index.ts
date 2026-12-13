import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { type Capabilities, mergeCapabilities } from "./capabilities.ts";
import { compatible, discover } from "./discovery.ts";
import { type Config, managed, readConfig, syncProviders } from "./sync.ts";

type Model = NonNullable<ExtensionContext["model"]>;

// A model outside the synced catalogs can still use in-memory detection.
async function detectSelected(config: Config, ctx: ExtensionContext, model: Model, signal: AbortSignal) {
  if (!compatible(model.api)) return;
  const provider = config.providers[model.provider];
  const entry = provider?.models?.find(item => item.id === model.id);
  if (!entry || (entry.baseUrl ?? provider.baseUrl) !== model.baseUrl) return;
  if (provider.syncModels === true && managed(provider, model)) return;
  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
  if (!auth.ok || signal.aborted) return;
  const catalog = await discover(model.baseUrl, auth, signal, model);
  return catalog?.get(model.id);
}

export default function modelDiscovery(pi: ExtensionAPI, agentDir = getAgentDir()) {
  const controller = new AbortController();
  const { signal } = controller;
  let restore: (() => void) | undefined;

  function apply(model: Model, metadata: Capabilities, temporary: boolean) {
    const detected = mergeCapabilities(model, metadata, model.api);
    // Pi may retain the selected object across registry refreshes. Updating it
    // in place avoids recording another model switch or resetting thinking.
    if (temporary) {
      const keys = Object.keys(detected) as (keyof Capabilities)[];
      const original = Object.fromEntries(keys.map(key => [key, model[key]]));
      restore = () => { Object.assign(model, original); };
    }
    Object.assign(model, detected);
    if (detected.reasoning === false && pi.getThinkingLevel() !== "off") pi.setThinkingLevel("off");
  }

  async function select(ctx: ExtensionContext, replacement: Model) {
    if (await pi.setModel(replacement) && ctx.hasUI) {
      ctx.ui.notify(`Model sync selected ${replacement.provider}/${replacement.id}.`, "info");
    }
  }

  async function start(ctx: ExtensionContext) {
    // Pi's agent core uses an "unknown" placeholder when no model is available yet.
    const initial = ctx.model;
    const model = initial?.api === "unknown" ? undefined : initial;
    const config = await readConfig(agentDir).catch(() => undefined);
    if (!config || signal.aborted) return;
    const [catalogs, temporary] = await Promise.all([
      syncProviders(config, ctx, signal),
      model && detectSelected(config, ctx, model, signal).catch(() => undefined),
    ]);
    // A manual selection made while the catalogs were loading always wins.
    if (signal.aborted || ctx.model !== initial) return;
    if (model && temporary) return apply(model, temporary, true);

    const preferred = pi.getSettings().defaultProvider;
    const provider = model?.provider ?? (preferred && catalogs.has(preferred) ? preferred : catalogs.keys().next().value);
    if (!provider) return;
    const catalog = catalogs.get(provider);
    const settings = config.providers[provider];
    if (!catalog || (model && !managed(settings, model))) return;
    const detected = model && catalog.get(model.id);
    if (model && detected) return apply(model, detected, false);

    for (const id of catalog.keys()) {
      const replacement = ctx.modelRegistry.find(provider, id);
      if (!replacement || !managed(settings, replacement)) continue;
      if (ctx.isIdle()) return select(ctx, replacement);
      // Never change models in the middle of a prompt that beat discovery.
      const off = pi.on("agent_settled", (_, current) => {
        off();
        if (!signal.aborted && current.model === initial) return select(current, replacement);
      });
      break;
    }
  }

  let work: Promise<void>;
  pi.on("session_start", (_, ctx) => {
    work = start(ctx).catch(() => {
      if (!signal.aborted && ctx.hasUI) ctx.ui.notify("Could not sync models.json. Run /reload to retry.", "warning");
    }).finally(() => {
      if (!signal.aborted) pi.events.emit("model-discovery:ready", {});
    });
  });
  pi.on("session_shutdown", async () => {
    controller.abort();
    await work;
    restore?.();
  });
}
