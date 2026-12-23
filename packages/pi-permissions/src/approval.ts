import { randomUUID } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Config } from "./config.ts";
import type { Request } from "./rules.ts";

type Approval = NonNullable<Config["approval"]>;
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type Review = { allowed: true } | { allowed: false; reason?: string };
const approved = { allowed: true } as const;
const denied = { allowed: false } as const;

function rejection(value: unknown): Review {
  if (typeof value !== "string") return denied;
  // Feedback is untrusted text. Keep it short and on one line, without terminal or bidi controls.
  const reason = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, " ").trim().slice(0, 512);
  return reason ? { allowed: false, reason } : denied;
}

function a2aReview(result: Record<string, unknown>, id: string): Review {
  let parts: unknown;
  if (record(result.message) && !("task" in result) && result.message.role === "ROLE_AGENT") {
    parts = result.message.parts;
  } else if (record(result.task) && !("message" in result)) {
    const { status, artifacts } = result.task;
    if (!record(status) || status.state !== "TASK_STATE_COMPLETED" || !Array.isArray(artifacts) ||
      artifacts.length !== 1 || !record(artifacts[0])) return denied;
    parts = artifacts[0].parts;
  }
  if (!Array.isArray(parts) || parts.length !== 1 || !record(parts[0])) return denied;
  const { data, text, raw, url } = parts[0];
  if (text !== undefined || raw !== undefined || url !== undefined || !record(data) || data.requestId !== id) return denied;
  if (data.decision === "allow") return approved;
  return data.decision === "deny" ? rejection(data.reason) : denied;
}

export async function approve(config: Approval, request: Request, ctx: Pick<ExtensionContext, "hasUI" | "ui">,
  signal: AbortSignal): Promise<Review> {
  if (config.type === "human") {
    if (!ctx.hasUI) return denied;
    // Escape terminal and bidirectional controls in untrusted tool input.
    const text = JSON.stringify(request, null, 2).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
    const options = { signal, blockedKind: "permission" } as const;
    const choice = await ctx.ui.select(`Allow this tool call once?\n${text}`,
      ["Deny", "Deny with reason", "Allow once"], options);
    if (choice === "Allow once") return approved;
    if (choice !== "Deny with reason" || signal.aborted) return denied;
    return rejection(await ctx.ui.input("Reason for denial (shared with the agent)", "Leave blank to skip", options));
  }

  const id = randomUUID();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.tokenEnv) {
    const token = process.env[config.tokenEnv];
    if (!token) return denied;
    headers.Authorization = `Bearer ${token}`;
  }
  if (config.type === "a2a") headers["A2A-Version"] = "1.0";
  const rpc = config.type === "acp" ? {
    method: "session/request_permission",
    params: {
      sessionId: config.sessionId,
      toolCall: { toolCallId: request.id, title: request.tool, rawInput: request.input, status: "pending" },
      options: [
        { optionId: "deny", name: "Deny", kind: "reject_once" },
        { optionId: "allow", name: "Allow once", kind: "allow_once" },
      ],
    },
  } : {
    method: "SendMessage",
    params: {
      message: { messageId: id, role: "ROLE_USER", parts: [
        { text: "Review this tool call. Return one data part with requestId and decision: allow or deny. For deny, you may include a short reason string." },
        { data: { requestId: id, request }, mediaType: "application/json" },
      ] },
      configuration: { returnImmediately: false },
    },
  };
  const response = await fetch(config.url, {
    method: "POST", headers, redirect: "error", signal, body: JSON.stringify({ jsonrpc: "2.0", id, ...rpc }),
  });
  if (!response.ok) return denied;
  const body: unknown = await response.json();
  if (!record(body) || body.jsonrpc !== "2.0" || body.id !== id || "error" in body || !record(body.result)) return denied;
  if (config.type === "a2a") return a2aReview(body.result, id);
  const outcome = body.result.outcome;
  if (!record(outcome) || outcome.outcome !== "selected") return denied;
  if (outcome.optionId === "allow") return approved;
  // ACP has no standard reason field; use a namespaced extension on the selected outcome.
  return outcome.optionId === "deny" && record(outcome._meta)
    ? rejection(outcome._meta["io.github.maxdswain/denialReason"]) : denied;
}
