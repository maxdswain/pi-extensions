import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { startSession } from "../../../test/session.ts";
import permissions from "../src/index.ts";

async function reviewer(t: TestContext, type: "acp" | "a2a") {
  let response: (id: string) => unknown;
  const messages: { body: string; version: string | string[] | undefined }[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    messages.push({ body, version: req.headers["a2a-version"] });
    const { id } = JSON.parse(body);
    res.end(JSON.stringify({ jsonrpc: "2.0", id, ...response(id) as object }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}`;
  const session = await startSession(t, (cwd) => {
    const approval = type === "acp" ? { type, url, sessionId: "client-session" } : { type, url };
    writeFileSync(join(cwd, "permissions.jsonc"), JSON.stringify({ approval }));
    return { extension: (pi) => permissions(pi, cwd) };
  });
  async function review(reply: typeof response) {
    response = reply;
    return session.extensionRunner.emitToolCall({
      type: "tool_call", toolName: "bash", toolCallId: "op", input: { command: "git status" },
    });
  }
  return { messages, review, allowed: async (reply: typeof response) => !(await review(reply))?.block };
}

test("ACP requires a correlated allow-once selection from the client bridge", async (t) => {
  const { messages, allowed } = await reviewer(t, "acp");
  const result = { outcome: { outcome: "selected", optionId: "allow" } };
  assert.equal(await allowed(() => ({ result })), true);
  assert.ok(messages[0]);
  const { method, params } = JSON.parse(messages[0].body);
  assert.equal(method, "session/request_permission");
  assert.equal(params.sessionId, "client-session");
  assert.equal(params.toolCall.rawInput.command, "git status");
  assert.equal(params.options[1].kind, "allow_once");
  assert.equal(await allowed(() => ({ result, id: "stale" })), false);
  assert.equal(await allowed(() => ({ result, error: {} })), false);
  assert.equal(await allowed(() => ({ result: { outcome: { outcome: "cancelled" } } })), false);
  assert.equal(await allowed(() => ({ result: { outcome: { outcome: "selected", optionId: "deny" } } })), false);
});

test("ACP only relays namespaced feedback for a matching deny selection", async (t) => {
  const { review } = await reviewer(t, "acp");
  const outcome = { outcome: "selected", optionId: "deny", _meta: { "io.github.maxdswain/denialReason": "Read only." } };
  const result = await review(() => ({ result: { outcome } }));
  assert.equal(result?.block, true);
  assert.match(result.reason!, /Read only\./);
  for (const reply of [
    { id: "stale", result: { outcome } },
    { result: { outcome: { ...outcome, outcome: "cancelled" } } },
    { result: { outcome: { ...outcome, optionId: "unknown" } } },
    { result: { outcome: { ...outcome, _meta: { "io.github.maxdswain/denialReason": {} } } } },
  ]) assert.equal((await review(() => reply))?.reason, "Permissions: final approval denied or unavailable");
});

test("A2A relays only correlated denial reasons and bounds untrusted text", async (t) => {
  const { review } = await reviewer(t, "a2a");
  const parts = (requestId: string, reason: unknown) => [{ data: { requestId, decision: "deny", reason } }];
  const reply = (id: string, reason: unknown) => ({ result: { message: { role: "ROLE_AGENT", parts: parts(id, reason) } } });
  const result = await review((id) => reply(id, `Local only\n\x1b\u202e${"x".repeat(800)}`));
  assert.equal(result?.block, true);
  assert.match(result.reason!, /Local only/);
  assert.doesNotMatch(result.reason!, /[\n\x1b\u202e]/);
  assert.ok(result.reason!.length < 600);
  const task = await review((id) => ({ result: { task: {
    status: { state: "TASK_STATE_COMPLETED" }, artifacts: [{ parts: parts(id, "No network.") }],
  } } }));
  assert.match(task?.reason ?? "", /No network\./);
  assert.equal((await review(() => reply("stale", "Forged")))?.reason, "Permissions: final approval denied or unavailable");
  assert.equal((await review((id) => reply(id, 42)))?.reason, "Permissions: final approval denied or unavailable");
});

test("A2A accepts one matching data decision from an agent or a completed task", async (t) => {
  const { messages, allowed } = await reviewer(t, "a2a");
  const parts = (requestId: string) => [{ data: { requestId, decision: "allow" } }];
  const reply = (id: string) => ({ result: { message: { role: "ROLE_AGENT", parts: parts(id) } } });
  assert.equal(await allowed(reply), true);
  assert.ok(messages[0]);
  const { method, id, params } = JSON.parse(messages[0].body);
  assert.equal(method, "SendMessage");
  assert.equal(messages[0].version, "1.0");
  assert.equal(params.message.parts[1].data.requestId, id);
  assert.equal(await allowed(() => reply(id)), false);
  const task = (state: string) => (id: string) => ({ result: { task: { status: { state }, artifacts: [{ parts: parts(id) }] } } });
  assert.equal(await allowed(task("TASK_STATE_COMPLETED")), true);
  assert.equal(await allowed(task("TASK_STATE_WORKING")), false);
  assert.equal(await allowed(() => ({ result: { message: { role: "ROLE_AGENT", parts: [{ text: "allow" }] } } })), false);
  assert.equal(await allowed((id) => ({ result: { message: { role: "ROLE_AGENT", parts: [...parts(id), ...parts(id)] } } })), false);
});
