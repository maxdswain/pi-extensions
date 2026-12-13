import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aborted } from "node:util";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { BrowserContext, Frame, Page } from "playwright-chromium";
import { type Static, type TSchema, Type } from "typebox";
import { Diagnostics, logsSchema } from "./diagnostics.ts";
import { actionsFor, includeRefs, interact, interactSchema } from "./interact.ts";
import { ACTION_MS, clip, message, NAVIGATION_MS, output } from "./output.ts";
import { captureSnapshot, snapshotSchema } from "./snapshot.ts";

const ENABLED_ENTRY_TYPE = "browser-enabled";
const navigateSchema = Type.Object({
  action: Type.Enum(["goto", "back", "forward", "reload"], { type: "string" }),
  url: Type.Optional(Type.String({ minLength: 1, description: "Required for goto only" })),
  waitUntil: Type.Optional(Type.Enum(["load", "domcontentloaded", "networkidle", "commit"], { type: "string" })),
  timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: NAVIGATION_MS })),
  includeRefs,
}, { additionalProperties: false });

export type NavigateParams = Static<typeof navigateSchema>;

async function navigate(page: Page, params: NavigateParams, signal?: AbortSignal) {
  const { action, waitUntil = "domcontentloaded", timeoutMs = NAVIGATION_MS } = params;
  const options = { waitUntil, timeout: timeoutMs, signal };
  if (action === "goto") {
    const url = params.url?.trim();
    if (!url) throw new Error("goto requires a URL.");
    return page.goto(url, options);
  }
  if (params.url !== undefined) throw new Error("Only goto accepts a URL.");
  if (action === "reload") return page.reload(options);

  // Both a same-document history move and an empty history return a null HTTP response.
  let moved = false;
  const onNavigation = (frame: Frame) => { if (frame === page.mainFrame()) moved = true; };
  page.on("framenavigated", onNavigation);
  try {
    const response = await (action === "back" ? page.goBack(options) : page.goForward(options));
    if (!response && !moved) throw new Error(`Cannot go ${action}: no history entry in that direction.`);
    return response;
  } finally {
    page.off("framenavigated", onNavigation);
  }
}

export default function browserExtension(pi: ExtensionAPI) {
  const profile = process.env.PI_BROWSER_PROFILE ?? join(getAgentDir(), "extensions", "browser", ".profile");
  const headless = !process.env.PI_BROWSER_HEADFUL;
  const tools: string[] = [];
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  let diagnostics = new Diagnostics();
  let lifetime = new AbortController();
  let pending = Promise.resolve();

  async function ensurePage() {
    if (page && !page.isClosed()) return page;
    if (!context || context.isClosed()) {
      const { chromium } = await import("playwright-chromium");
      context = await chromium.launchPersistentContext(profile, { headless, viewport: { width: 1280, height: 800 } });
      context.setDefaultTimeout(ACTION_MS);
      context.setDefaultNavigationTimeout(NAVIGATION_MS);
    }
    page = context.pages()[0] ?? await context.newPage();
    diagnostics.attach(page);
    return page;
  }

  async function teardown() {
    lifetime.abort();
    await pending;
    await context?.close().catch(() => {});
    context = undefined;
    page = undefined;
    diagnostics = new Diagnostics();
    lifetime = new AbortController();
  }

  // Native sequential mode orders model calls. Direct calls also share the same page.
  function register<T extends TSchema>(
    tool: string, parameters: T, description: string,
    run: (params: Static<T>, signal: AbortSignal) => Promise<ReturnType<typeof output>>,
  ) {
    const name = `browser_${tool}`;
    tools.push(name);
    pi.registerTool({
      name, label: `Browser ${tool.charAt(0).toUpperCase()}${tool.slice(1)}`, parameters, description,
      promptSnippet: description.split(". ")[0],
      defaultActive: false,
      executionMode: "sequential",
      execute(_id, params, abort) {
        const signal = abort ? AbortSignal.any([lifetime.signal, abort]) : lifetime.signal;
        const result = pending.then(() => {
          signal.throwIfAborted();
          return run(params, signal);
        }).catch((error) => output(message(error), {}, true));
        pending = result.then(() => {});
        return result;
      },
    });
  }

  function startReport(p: Page, refs?: boolean, signal?: AbortSignal) {
    const summarize = diagnostics.startSummary();
    return async (label: string, details: Record<string, unknown>, error?: string) => {
      const { text, data } = await summarize();
      const finalUrl = clip(p.url(), 2048);
      const lines = [label, `URL: ${finalUrl}`, text];
      if (error) lines.push(clip(error, 2048));
      // A failed inspection must not make a completed action look retryable.
      if (refs && !signal?.aborted) {
        const tree = await p.ariaSnapshot({ mode: "ai", depth: 8, signal }).catch((e) => `Refs unavailable: ${message(e)}`);
        lines.push(tree);
      }
      return output(lines.join("\n"), { ...details, finalUrl, summary: data }, error !== undefined);
    };
  }

  register("navigate", navigateSchema, "Navigate and report the final URL, HTTP status and errors.", async (params, signal) => {
    const { action } = params;
    const p = await ensurePage();
    const report = startReport(p, params.includeRefs, signal);
    try {
      const status = (await navigate(p, params, signal))?.status();
      return report(`Status: ${status ?? "n/a"}`, { action, status });
    } catch (e) {
      return report("Navigation failed", { action }, message(e));
    }
  });

  register("interact", interactSchema,
    "Run one action or a batch in order. Use selector or ref, value for fill/select, key for press and pixels for scroll. Stops on failure.",
    async (params, signal) => {
      const actions = actionsFor(params);
      const p = await ensurePage();
      const report = startReport(p, params.includeRefs, signal);
      const completed: string[] = [];
      for (const step of actions) {
        try {
          await interact(p, step, params.timeoutMs, signal);
          completed.push(step.action);
        } catch (e) {
          const failedStep = completed.length + 1;
          const label = `Step ${failedStep}/${actions.length} (${step.action}) failed. Completed: ${completed.join(", ") || "none"}.`;
          return report(label, { completed, failedStep }, message(e));
        }
      }
      return report(`Completed: ${completed.join(", ")}`, { completed });
    });

  register("eval", Type.Object({ expression: Type.String({ minLength: 1 }) }),
    "Evaluate a JS expression or function in the page. Return JSON-serializable data (16 KB max).",
    async ({ expression }, signal) => {
      const p = await ensurePage();
      // page.evaluate has no cancellation API. Bound the wait, not the page's JavaScript.
      const stop = AbortSignal.any([signal, AbortSignal.timeout(ACTION_MS)]);
      stop.throwIfAborted();
      const evaluation = p.evaluate(`((v) => typeof v === 'function' ? v() : v)((${expression}))`);
      const result = await Promise.race([evaluation, aborted(stop, evaluation)]);
      stop.throwIfAborted();
      const text = typeof result === "string" ? result : JSON.stringify(result, null, 2) ?? String(result);
      return output(text, { result });
    });

  register("logs", logsSchema, "Read console and network events. Oldest first, or use requestId for details.",
    (params) => diagnostics.read(params));

  register("snapshot", snapshotSchema, "Get page content and refs for browser_interact. Refresh after UI changes.",
    async (params, signal) => captureSnapshot(await ensurePage(), params, signal));

  register("screenshot", Type.Object({ fullPage: Type.Optional(Type.Boolean()) }),
    "Save a PNG and return its path. Use read to view it.", async ({ fullPage }, signal) => {
      const p = await ensurePage();
      const dir = await mkdtemp(join(tmpdir(), "pi-browser-"));
      const path = join(dir, "screenshot.png");
      try {
        await p.screenshot({ path, fullPage, signal });
        return output(path, { path });
      } catch (error) {
        await rm(dir, { recursive: true, force: true });
        throw error;
      }
    });

  async function setEnabled(on: boolean) {
    const active = new Set(pi.getActiveTools());
    for (const name of tools) {
      if (on) active.add(name);
      else active.delete(name);
    }
    pi.setActiveTools([...active]);
    if (!on) await teardown();
  }

  function restore(ctx: ExtensionContext, treeChange = false) {
    const entry = ctx.sessionManager.getBranch().findLast((e) => e.type === "custom" && e.customType === ENABLED_ENTRY_TYPE);
    // Respect Pi's explicit --tools/defaultTools selection on fresh sessions.
    if (!entry && !treeChange) return;
    const data = entry?.type === "custom" ? entry.data : undefined;
    return setEnabled(typeof data === "object" && data !== null && "on" in data && data.on === true);
  }
  pi.on("session_start", (_, ctx) => restore(ctx));
  pi.on("session_tree", (_, ctx) => restore(ctx, true));
  pi.on("session_shutdown", teardown);

  pi.registerCommand("browser", {
    description: "Show status, enable (on), or disable and close (off)",
    handler: async (args, ctx) => {
      const cmd = args.trim().toLowerCase();
      const on = cmd === "on" || cmd === "enable";
      if (on || ["off", "disable", "close", "kill"].includes(cmd)) {
        await setEnabled(on);
        pi.appendEntry(ENABLED_ENTRY_TYPE, { on });
      }
      const active = pi.getActiveTools();
      const state = tools.some((name) => active.includes(name)) ? "enabled" : "disabled (run /browser on)";
      const location = page && !page.isClosed() ? `, open at ${clip(page.url(), 512)}` : "";
      ctx.ui.notify(`Browser tools: ${state}${location}`, "info");
    },
  });
}
