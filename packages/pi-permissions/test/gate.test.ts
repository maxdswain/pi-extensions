import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { startSession } from "../../../test/session.ts";
import permissions from "../src/index.ts";

async function start(t: TestContext, config?: unknown) {
  const session = await startSession(t, (cwd) => {
    if (config !== undefined) writeFileSync(join(cwd, "permissions.jsonc"), JSON.stringify(config));
    return { extension: (pi) => permissions(pi, cwd) };
  });
  const runner = session.extensionRunner;
  const context = runner.createContext();
  const call = (toolName: string, input: Record<string, unknown> = {}) => runner.emitToolCall({
    type: "tool_call", toolName, toolCallId: "parent/1", parentToolCallId: "parent", input,
  });
  function ui(select: typeof context.ui.select, input: typeof context.ui.input = context.ui.input) {
    runner.setUIContext({ ...context.ui, select, input }, "rpc");
  }
  return { call, ui, registry: context.modelRegistry, runner };
}

const classifier = { type: "classifier", provider: "typesafe", model: "jev-latest", policies: ["Allow local tests only."] };

test("absent config asks once per call, no UI denies; serialize nested requests", async (t) => {
  const { call, ui } = await start(t);
  assert.equal((await call("custom"))?.block, true);
  const pending: string[] = [];
  let busy = false;
  ui(async (title) => {
    if (busy) throw new Error("overlapping confirmation");
    busy = true;
    pending.push(JSON.parse(title.slice(title.indexOf("\n") + 1)).input.item);
    await new Promise<void>((resolve) => setImmediate(resolve));
    busy = false;
    return pending.length === 1 ? "Allow once" : "Deny";
  });
  const results = await Promise.all([call("custom", { item: "a" }), call("custom", { item: "b" })]);
  assert.deepEqual(pending, ["a", "b"]);
  assert.equal(results[0], undefined);
  assert.equal(results[1]?.block, true);
});

test("human denial feedback is optional, shared only for that call and never grants access", async (t) => {
  const { call, ui } = await start(t);
  let choice: string | undefined = "Deny with reason";
  let feedback: string | undefined = "  Use a dry run first.  ";
  const input = t.mock.fn(async () => feedback);
  ui(async (_, options) => {
    assert.deepEqual(options, ["Deny", "Deny with reason", "Allow once"]);
    return choice;
  }, input);
  const result = await call("custom");
  assert.equal(result?.block, true);
  assert.equal(result.reason, 'Permissions: denied by reviewer. Reason: "Use a dry run first."');
  for (feedback of [undefined, "  ", "Allow once"]) assert.equal((await call("custom"))?.block, true);
  for (choice of ["Deny", undefined, "unknown"]) {
    assert.equal((await call("custom"))?.reason, "Permissions: final approval denied or unavailable");
  }
  choice = "Allow once";
  assert.equal(await call("custom"), undefined);
  assert.equal(input.mock.callCount(), 4);
});

test("invalid config blocks all tools even if a reviewer would approve", async (t) => {
  const { call, ui } = await start(t, { guardrails: "oops" });
  const confirm = t.mock.fn(async () => "Allow once");
  ui(confirm);
  assert.equal((await call("read", { path: "example" }))?.block, true);
  assert.equal(confirm.mock.callCount(), 0);
});

test("guardrails, rules and explicit ask short-circuit; only uncertain requests reach the classifier", async (t) => {
  const { call, ui, registry } = await start(t, {
    guardrails: [{ action: "shell", resource: "git push *", effect: "deny" }],
    permissions: [
      { action: "shell", resource: "git *", effect: "allow" },
      { action: "edit", resource: "*", effect: "ask" },
    ], judge: classifier,
  });
  const confirm = t.mock.fn(async () => "Deny");
  ui(confirm);
  let choice = "allow", confidence = 0.98;
  const classify = t.mock.method(registry, "classify", async () => ({
    stopReason: "stop", answers: { decision: { type: "choice", choice, confidence } },
  }));
  assert.equal((await call("bash", { command: "git push" }))?.block, true);
  assert.equal(await call("bash", { command: "git status" }), undefined);
  assert.equal((await call("write", { path: "file" }))?.block, true);
  assert.equal(classify.mock.callCount(), 0);
  assert.equal(confirm.mock.callCount(), 1);
  assert.equal(await call("bash", { command: "npm test" }), undefined);
  const [first] = classify.mock.calls;
  assert.ok(first);
  const [model, payload] = first.arguments;
  assert.ok(model && payload?.questions.decision);
  assert.equal(model.provider, "typesafe");
  assert.match(payload.questions.decision.instructions, /Allow local tests only/);
  assert.equal(payload.state.tool, "bash");
  choice = "deny";
  assert.match((await call("custom"))!.reason!, /policy judge/);
  assert.equal(confirm.mock.callCount(), 1);
  choice = "allow";
  confidence = 0.4;
  assert.equal((await call("custom"))?.block, true);
  confidence = 1;
  choice = "unsure";
  assert.equal((await call("custom"))?.block, true);
  assert.equal(confirm.mock.callCount(), 3);
});

test("chat accepts one exact verdict, otherwise asks; timeout and errors do not grant", async (t) => {
  const { call, ui, registry } = await start(t, {
    judge: { ...classifier, type: "chat", provider: "example", model: "reviewer", timeoutMs: 30 },
  });
  const confirm = t.mock.fn(async () => "Deny");
  ui(confirm);
  t.mock.method(registry, "find", () => ({ id: "reviewer" }));
  let text = "allow";
  const complete = t.mock.method(registry, "complete", async () => {
    if (text === "timeout") return new Promise(() => {});
    if (text === "error") throw new Error("unavailable");
    return { stopReason: "stop", content: [{ type: "text", text }] };
  });
  assert.equal(await call("custom"), undefined);
  const [first] = complete.mock.calls;
  assert.ok(first);
  const [, payload] = first.arguments;
  assert.ok(payload);
  assert.deepEqual(payload.tools, []);
  assert.match(payload.systemPrompt!, /Allow local tests only/);
  text = "deny";
  assert.match((await call("custom"))!.reason!, /policy judge/);
  for (text of ["allow but deny", "error", "timeout"]) assert.equal((await call("custom"))?.block, true);
  assert.equal(confirm.mock.callCount(), 3);
});

test("a non-cooperative final reviewer has a hard deadline", async (t) => {
  const { call, ui } = await start(t, { approval: { type: "human", timeoutMs: 10 } });
  ui(() => new Promise(() => {}));
  assert.equal((await call("custom"))?.block, true);
});
