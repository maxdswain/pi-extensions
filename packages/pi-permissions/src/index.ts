import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { approve } from "./approval.ts";
import { type Config, loadConfig } from "./config.ts";
import { judge } from "./judge.ts";
import { evaluate, type Request } from "./rules.ts";

// Providers are not guaranteed to honor abort. Stop waiting and disregard late grants.
async function bounded<T>(parent: AbortSignal | undefined, timeout: number, run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    signal.throwIfAborted();
    const cancelled = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    const result = await Promise.race([cancelled, run(signal)]);
    signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
  }
}

const block = (reason: string) => ({ block: true, reason: `Permissions: ${reason}` });

export default function permissions(pi: ExtensionAPI, agentDir = getAgentDir()) {
  const file = join(agentDir, "permissions.jsonc");
  let config: Config | undefined;
  let dialogs = Promise.resolve();

  pi.on("session_start", (_, ctx) => {
    config = undefined;
    try {
      config = loadConfig(file);
    } catch {
      if (ctx.hasUI) ctx.ui.notify(`Cannot load ${file}. Tool calls blocked until fixed and reloaded.`, "error");
    }
  });

  async function final(config: Config, request: Request, ctx: ExtensionContext, parent?: AbortSignal) {
    const approval = config.approval ?? { type: "human" };
    const run = () => bounded(parent, approval.timeoutMs ?? 120_000, (signal) => approve(approval, request, ctx, signal));
    if (approval.type !== "human") return run();
    // Concurrent nested tools must not replace each other's dialogs.
    const answer = dialogs.then(run);
    dialogs = answer.then(() => {}, () => {});
    return answer;
  }

  pi.on("tool_call", async (event, ctx) => {
    if (!config) return block("invalid configuration; check permissions.jsonc and reload");
    const policy = config;
    try {
      const parent = ctx.signal;
      parent?.throwIfAborted();
      const request: Request = { tool: event.toolName, input: event.input, cwd: ctx.cwd, id: event.toolCallId };
      const decision = evaluate(policy, request, file);
      if (decision === "deny") return block("denied by rule or guardrail");
      if (decision === "allow") return;
      // An explicit ask reserves the decision for the configured final reviewer.
      const model = policy.judge;
      if (decision === "unsure" && model) {
        const verdict = await bounded(parent, model.timeoutMs ?? 15_000,
          (signal) => judge(model, request, ctx.modelRegistry, signal)).catch(() => "unsure");
        parent?.throwIfAborted();
        if (verdict === "deny") return block("denied by policy judge");
        if (verdict === "allow") return;
      }
      const review = await final(policy, request, ctx, parent);
      if (!review.allowed) {
        return block(review.reason
          ? `denied by reviewer. Reason: ${JSON.stringify(review.reason)}`
          : "final approval denied or unavailable");
      }
    } catch {
      return block("evaluation failed or cancelled");
    }
  });
}
