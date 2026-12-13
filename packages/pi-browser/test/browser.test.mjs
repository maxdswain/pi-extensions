import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { Value } from "typebox/value";
import browserExtension from "../src/index.ts";
import { Diagnostics } from "../src/diagnostics.ts";
import { MAX_BYTES } from "../src/output.ts";

function setup(entries = []) {
  const tools = new Map();
  const events = new Map();
  const commands = new Map();
  let active = ["read"];
  const ctx = { sessionManager: { getBranch: () => entries }, ui: { notify() {} } };
  browserExtension({
    registerTool(tool) {
      tools.set(tool.name, tool);
      if (tool.defaultActive !== false) active.push(tool.name);
    },
    registerCommand: (name, command) => commands.set(name, command),
    on: (name, handler) => events.set(name, handler),
    getActiveTools: () => active,
    setActiveTools: (names) => { active = names; },
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
  });
  return {
    active: () => active,
    tools,
    event: (name) => events.get(name)({}, ctx),
    command: (args) => commands.get("browser").handler(args, ctx),
    async run(name, params = {}, signal) {
      const result = await tools.get(name).execute("test", params, signal);
      assert.ok(Buffer.byteLength(result.content[0].text) <= MAX_BYTES);
      assert.ok(Buffer.byteLength(JSON.stringify(result.details)) <= MAX_BYTES);
      return result;
    },
  };
}

async function browser(t) {
  const profile = mkdtempSync(join(tmpdir(), "pi-browser-test-"));
  const env = process.env;
  process.env = { ...env, PI_BROWSER_PROFILE: profile, PI_BROWSER_HEADFUL: "" };
  const pi = setup();
  process.env = env;
  t.after(async () => {
    await pi.event("session_shutdown");
    rmSync(profile, { recursive: true, force: true });
  });
  await pi.event("session_start");
  await pi.command("on");
  return pi;
}

test("Pi registrations use compact enums and validate both interaction forms", () => {
  const { tools, active } = setup();
  assert.deepEqual(active(), ["read"]);
  for (const tool of tools.values()) {
    assert.equal(tool.defaultActive, false);
    assert.equal(tool.executionMode, "sequential");
    assert.ok(tool.promptSnippet);
    assert.doesNotMatch(JSON.stringify(tool.parameters), /"anyOf"/);
  }
  const schema = tools.get("browser_interact").parameters;
  const step = { action: "click", ref: "e5" };
  assert.ok(Value.Check(schema, step));
  assert.ok(Value.Check(schema, { actions: [step] }));
  assert.ok(!Value.Check(schema, { action: "bad" }));
  assert.ok(!Value.Check(schema, { actions: Array(21).fill(step) }));
  assert.ok(!Value.Check(schema, { actions: [{ selector: "button" }] }));
});

test("the six tools are opt-in and follow the active branch on reload and tree changes", async () => {
  const entries = [];
  const pi = setup(entries);
  await pi.event("session_start");
  assert.deepEqual(pi.active(), ["read"]);
  await pi.command("on");
  assert.deepEqual(pi.active(), ["read", "browser_navigate", "browser_interact", "browser_eval",
    "browser_logs", "browser_snapshot", "browser_screenshot"]);
  const reloaded = setup(entries);
  await reloaded.event("session_start");
  assert.deepEqual(reloaded.active(), pi.active());
  await reloaded.command("off");
  assert.deepEqual(reloaded.active(), ["read"]);
  entries.pop(); // Navigate to the branch before /browser off.
  await reloaded.event("session_tree");
  assert.deepEqual(reloaded.active(), pi.active());
  entries.length = 0;
  await reloaded.event("session_tree");
  assert.deepEqual(reloaded.active(), ["read"]);
});

test("navigation traverses document and same-page history, reloads, and reports history boundaries", async (t) => {
  const pi = await browser(t);
  const navigate = (action, options) => pi.run("browser_navigate", { action, ...options });
  assert.equal((await navigate("goto")).isError, true);
  assert.equal((await navigate("reload", { url: "https://example.test" })).isError, true);
  assert.match((await navigate("back")).content[0].text, /no history entry/);

  const server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<button>${req.url === "/first" ? "First" : "Second"}</button>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const first = `${origin}/first`;
  const second = `${origin}/second`;
  await navigate("goto", { url: first });
  await navigate("goto", { url: second });
  const back = await navigate("back", { includeRefs: true });
  assert.equal(back.details.finalUrl, first);
  assert.match(back.content[0].text, /button "First" \[ref=/);
  const forward = await navigate("forward");
  assert.equal(forward.details.finalUrl, second);
  assert.equal(forward.details.summary.failedRequests, 0);
  const boundary = await navigate("forward");
  assert.equal(boundary.isError, true);
  assert.equal(boundary.details.finalUrl, second);

  const push = await pi.run("browser_eval", {
    expression: "() => { history.pushState({}, '', '#next'); document.title = 'changed'; return location.href; }",
  });
  assert.equal(push.details.result, `${second}#next`);
  const samePage = await navigate("back");
  assert.equal(samePage.isError, undefined, samePage.content[0].text);
  assert.equal(samePage.details.finalUrl, second);
  assert.equal(samePage.details.status, undefined);
  assert.equal((await navigate("forward")).details.finalUrl, `${second}#next`);
  const reload = await navigate("reload", { waitUntil: "load", timeoutMs: 5000 });
  assert.equal(reload.isError, undefined, reload.content[0].text);
  assert.equal(reload.details.status, 200);
  assert.equal(reload.details.finalUrl, `${second}#next`);
  assert.equal((await pi.run("browser_eval", { expression: "document.title" })).details.result, "");
});

test("single and batched interactions use refs and selectors in order", async (t) => {
  const pi = await browser(t);
  const html = `<input id="name"><input type="checkbox"><select><option>a</option><option>b</option></select>
    <button onmouseenter="this.dataset.hovered='yes'" onclick="console.log(document.querySelector('input').value)">Go</button>
    <div style="height:2000px"></div>`;
  const nav = await pi.run("browser_navigate", { action: "goto", url: `data:text/html,${encodeURIComponent(html)}`, includeRefs: true });
  const ref = nav.content[0].text.match(/textbox .*?\[ref=(\w+)\]/)?.[1];
  assert.ok(ref, nav.content[0].text);
  const actions = [
    { action: "fill", ref, value: "hello" },
    { action: "press", ref, key: "End" },
    { action: "press", key: "!" },
    { action: "check", selector: "[type=checkbox]" },
    { action: "select", selector: "select", value: "b" },
    { action: "hover", selector: "button" },
    { action: "click", selector: "text=Go" },
  ];
  const batch = await pi.run("browser_interact", { actions });
  assert.deepEqual(batch.details.completed, actions.map((step) => step.action), batch.content[0].text);
  const log = await pi.run("browser_logs", { source: "console" });
  assert.equal(log.details.entries[0].text, "hello!");
  const result = await pi.run("browser_eval", {
    expression: `() => [document.querySelector('select').value, document.querySelector('button').dataset.hovered, document.querySelector('[type=checkbox]').checked]`,
  });
  assert.deepEqual(result.details.result, ["b", "yes", true]);
  const [uncheck, scroll] = await Promise.all([
    pi.run("browser_interact", { action: "uncheck", selector: "[type=checkbox]" }),
    pi.run("browser_interact", { action: "scroll", deltaY: 123 }),
  ]);
  assert.equal(uncheck.isError, undefined);
  assert.equal(scroll.isError, undefined);
  assert.equal((await pi.run("browser_eval", { expression: "window.scrollY" })).details.result, 123);
  const { details: { path } } = await pi.run("browser_screenshot");
  t.after(() => rmSync(dirname(path), { recursive: true, force: true }));
  assert.equal(readFileSync(path).toString("ascii", 1, 4), "PNG");
  await pi.command("off");
});

test("snapshot scopes, filters and compares live accessibility trees with usable refs", async (t) => {
  const pi = await browser(t);
  const snapshot = (params) => pi.run("browser_snapshot", params);
  const html = `<main><h1>Home</h1><div id="settings"><label>Name<input></label>
    <button onclick="this.textContent='Saved'">Save</button><p>Description</p></div></main>`;
  await pi.run("browser_navigate", { action: "goto", url: `data:text/html,${encodeURIComponent(html)}` });
  const first = await snapshot({ diff: true });
  assert.match(first.content[0].text, /No matching baseline/);
  assert.match(first.content[0].text, /heading "Home"/);
  assert.match(first.content[0].text, /Description/);
  assert.equal((await snapshot({ diff: true })).content[0].text, "(no changes)");
  const shallow = await snapshot({ depth: 1 });
  assert.doesNotMatch(shallow.content[0].text, /textbox/);
  const compact = await snapshot({ compact: true });
  assert.doesNotMatch(compact.content[0].text, /generic|heading "Home".*ref=/);
  assert.match(compact.content[0].text, /button "Save" \[ref=/);
  const scoped = await snapshot({ selector: "#settings" });
  assert.doesNotMatch(scoped.content[0].text, /Home/);
  assert.match(scoped.content[0].text, /Description/);
  const search = await snapshot({ search: "nAmE" });
  assert.match(search.content[0].text, /textbox "Name"/);
  assert.doesNotMatch(search.content[0].text, /Save|Description/);
  const controls = await snapshot({ selector: "#settings", interactive: true });
  assert.equal(controls.details.lines, 2, controls.content[0].text);
  const ref = controls.content[0].text.match(/button "Save" \[ref=(\w+)\]/)?.[1];
  assert.ok(ref, controls.content[0].text);
  const click = await pi.run("browser_interact", { action: "click", ref, includeRefs: true });
  assert.equal(click.isError, undefined, click.content[0].text);
  const delta = await snapshot({ diff: true });
  assert.equal(delta.details.diff, true, delta.content[0].text);
  assert.match(delta.content[0].text, /^- .*button "Save"/m);
  assert.match(delta.content[0].text, /^\+ .*button "Saved"/m);
  assert.doesNotMatch(delta.content[0].text, /textbox|Description|heading/);
  assert.equal((await snapshot({ diff: true })).details.changedLines, 0);
  assert.equal((await snapshot({ diff: true, search: "Home" })).details.diff, false);
  const large = await pi.run("browser_eval", { expression: "() => { document.body.textContent = 'X'.repeat(30000) }" });
  assert.equal(large.isError, undefined);
  assert.equal((await snapshot()).details.truncated, true);
});

test("a failing batch reports the first failed step and does not run later steps", async (t) => {
  const pi = await browser(t);
  await pi.run("browser_navigate", { action: "goto", url: "data:text/html,<input>" });
  const failure = await pi.run("browser_interact", { timeoutMs: 200, actions: [
    { action: "fill", selector: "input", value: "first" },
    { action: "click", selector: "#missing" },
    { action: "fill", selector: "input", value: "last" },
  ] });
  assert.equal(failure.isError, true);
  assert.equal(failure.details.failedStep, 2);
  assert.deepEqual(failure.details.completed, ["fill"]);
  const value = await pi.run("browser_eval", { expression: "document.querySelector('input').value" });
  assert.equal(value.details.result, "first");
  for (const params of [{}, { actions: [] }, { action: "click", actions: [{ action: "scroll" }] },
    { action: "press" }, { action: "click", ref: "e2", selector: "input" }]) {
    assert.equal((await pi.run("browser_interact", params)).isError, true);
  }
});

test("cancelling a pending action stops its batch and releases the shared page", async (t) => {
  const pi = await browser(t);
  await pi.run("browser_navigate", { action: "goto", url: "data:text/html,<input>" });
  const failure = await pi.run("browser_interact", { actions: [
    { action: "click", selector: "#missing" },
    { action: "fill", selector: "input", value: "too late" },
  ] }, AbortSignal.timeout(100));
  assert.equal(failure.isError, true);
  assert.equal(failure.details.failedStep, 1);
  assert.match(failure.content[0].text, /abort|cancel/i);
  const value = await pi.run("browser_eval", { expression: "document.querySelector('input').value" });
  assert.equal(value.details.result, "");
  const evaluation = pi.run("browser_eval", { expression: "new Promise(() => {})" }, AbortSignal.timeout(100));
  assert.equal((await evaluation).isError, true);
});

test("diagnostics are scoped to actions; request IDs support non-destructive inspection", async (t) => {
  const server = createServer((req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<link rel="icon" href="data:,"><script>console.error('initial')</script>
        <button onclick="fetch('/api').then(r => r.text())">Try</button>`);
    } else if (req.url === "/abort") {
      req.socket.destroy();
    } else {
      res.writeHead(401, { "Content-Type": "application/json", "X-Test": "private-value" });
      res.end(JSON.stringify({ error: "invalid", data: "a".repeat(9000) }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  const pi = await browser(t);
  const url = `http://127.0.0.1:${server.address().port}/`;
  const nav = await pi.run("browser_navigate", { action: "goto", url });
  assert.equal(nav.details.status, 200);
  assert.equal(nav.details.summary.consoleErrors, 1);
  assert.equal(nav.details.summary.failedRequests, 0);
  const click = await pi.run("browser_interact", { action: "click", selector: "button" });
  assert.equal(click.details.summary.failedRequests, 1, click.content[0].text);
  const [requestId] = click.details.summary.failedIds;
  assert.match(click.content[0].text, new RegExp(`#${requestId} 401 GET`));
  assert.doesNotMatch(click.content[0].text, /private-value|invalid/);
  const next = await pi.run("browser_interact", { action: "scroll" });
  assert.equal(next.details.summary.failedRequests, 0);
  assert.equal(next.details.summary.consoleErrors, 0);

  const logs = (params) => pi.run("browser_logs", params);
  const network = (params) => logs({ source: "network", ...params });
  const timeline = await logs();
  const rows = timeline.details.entries;
  assert.ok(rows.some((e) => e.source === "network" && e.id === requestId));
  assert.ok(rows.some((e) => e.source === "console" && e.text === "initial"));
  assert.ok(rows.every((e, i) => !i || e.id > rows[i - 1].id));
  assert.match(timeline.content[0].text, /NETWORK #\d+ 401 GET/);
  assert.match(timeline.content[0].text, /CONSOLE #\d+ error: initial/);
  const errors = await logs({ source: "all", errorsOnly: true });
  assert.ok(errors.details.entries.some((e) => e.text === "initial"));
  assert.ok(errors.details.entries.some((e) => e.id === requestId));
  assert.ok(!errors.details.entries.some((e) => e.status === 200));
  assert.deepEqual((await logs({ sinceId: rows[0].id })).details.entries, rows.slice(1));
  assert.equal((await logs({ source: "console", requestId })).isError, true);
  assert.equal((await logs({ requestId, clear: true })).isError, true);
  const filtered = await network({ failedOnly: true, status: 401, urlFilter: "/api", resourceType: "fetch" });
  assert.equal(filtered.details.entries.length, 1);
  assert.equal(filtered.details.entries[0].id, requestId);
  assert.ok(filtered.details.entries[0].durationMs >= 0);
  assert.doesNotMatch(JSON.stringify(filtered), /private-value|invalid/);
  const detail = await network({ requestId, includeHeaders: ["X-Test"] });
  assert.equal(detail.details.responseHeaders["x-test"], "private-value");
  assert.match(detail.details.body, /invalid/);
  assert.match(detail.details.body, /truncated/);
  assert.ok(Buffer.byteLength(detail.details.body) <= 8192);
  assert.doesNotMatch(JSON.stringify(await network({ requestId, includeBody: false })), /invalid|private-value/);
  const first = await network({ limit: 1 });
  assert.equal(first.details.nextOffset, 1);
  assert.equal((await network({ offset: 1 })).details.entries[0].id, requestId);
  assert.equal((await network({ sinceId: requestId })).details.total, 0);
  await pi.run("browser_eval", { expression: "fetch('/abort').catch(() => null)" });
  const transport = await network({ failedOnly: true, sinceId: requestId });
  assert.ok(transport.details.entries[0].failure);
  await network({ clear: true });
  assert.equal((await network()).details.total, 0);
  assert.equal((await network({ requestId })).isError, true);
  assert.equal((await logs({ filter: "initial" })).details.total, 1);
  await logs({ source: "all", clear: true });
  assert.equal((await logs()).details.total, 0);
  const more = await pi.run("browser_interact", { action: "click", selector: "button" });
  assert.ok(more.details.summary.failedIds[0] > requestId);
});

test("binary and large response bodies are never read, even on lookup", async () => {
  const d = new Diagnostics();
  const page = new EventEmitter();
  d.attach(page);
  let reads = 0;
  for (const [mime, size] of [["image/png", 100], ["text/plain", 2_000_000]]) {
    const request = {
      timing: () => ({ responseEnd: 10 }), failure: () => null,
      method: () => "GET", url: () => "https://example.test/", resourceType: () => "fetch",
      sizes: async () => ({ responseBodySize: size }),
      existingResponse: () => ({
        status: () => 200, statusText: () => "OK",
        headers: () => ({ "content-type": mime }),
        body: async () => { reads++; return Buffer.alloc(0); },
      }),
    };
    page.emit("request", request);
    page.emit("requestfinished", request);
  }
  const list = await d.read({ source: "network" });
  assert.equal(list.details.total, 2);
  for (const { id } of list.details.entries) {
    const detail = await d.read({ requestId: id });
    assert.match(detail.details.body, /omitted/);
  }
  assert.equal(reads, 0);
});

test("late request completion remains inspectable without polluting the next summary", async () => {
  const d = new Diagnostics();
  const page = new EventEmitter();
  d.attach(page);
  const request = {
    timing: () => ({ responseEnd: 500 }), failure: () => ({ errorText: "aborted" }), existingResponse: () => null,
    method: () => "GET", url: () => "https://example.test/", resourceType: () => "fetch",
  };
  const first = d.startSummary();
  page.emit("request", request);
  assert.equal((await first()).data.pending, 1);
  const next = d.startSummary();
  page.emit("requestfailed", request);
  assert.equal((await next()).data.failedRequests, 0);
  assert.equal((await d.read({ failedOnly: true })).details.total, 1);
});

test("console pagination, retention and byte budgets also apply to stored details and errors", async (t) => {
  const pi = await browser(t);
  const evaluate = (expression) => pi.run("browser_eval", { expression });
  await evaluate("() => { for (let i=0; i<1003; i++) console.log('event-' + i) }");
  const logs = (params) => pi.run("browser_logs", { source: "console", ...params });
  const first = await logs();
  assert.equal(first.details.total, 1000);
  assert.equal(first.details.entries.length, 50);
  assert.equal(first.details.entries[0].id, 4);
  assert.match(first.content[0].text, /offset=50/);
  assert.equal((await logs({ offset: 50 })).details.entries[0].id, 54);
  assert.equal((await logs({ sinceId: 1001 })).details.total, 2);
  assert.equal((await logs({ filter: "event-1002" })).details.total, 1);
  await logs({ clear: true });
  assert.equal((await logs()).details.total, 0);
  await evaluate(`() => { console.log('🌱'.repeat(10000)); console.log('second') }`);
  const huge = await logs();
  assert.equal(huge.details.nextOffset, 1);
  assert.match(huge.content[0].text, /truncated/);
  assert.equal((await logs({ offset: 1 })).details.entries[0].text, "second");
  const manyLines = await evaluate("'a\\n'.repeat(4000)");
  assert.ok(manyLines.content[0].text.split("\n").length <= 2000);
  assert.equal(manyLines.details.truncated, true);
  const large = await evaluate("'🌱'.repeat(20000)");
  assert.equal(large.details.truncated, true);
  assert.match(large.content[0].text, /truncated/);
  assert.doesNotMatch(large.content[0].text, /�/);
  const error = await evaluate(`() => { throw new Error('x'.repeat(30000)) }`);
  assert.equal(error.isError, true);
  assert.match(error.content[0].text, /truncated/);
});
