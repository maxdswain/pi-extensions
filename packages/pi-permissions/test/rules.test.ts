import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { parseConfig } from "../src/config.ts";
import { evaluate } from "../src/rules.ts";

function fixture(t: TestContext, config: unknown) {
  const root = mkdtempSync(join(tmpdir(), "permissions-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "project");
  mkdirSync(cwd);
  const policy = parseConfig(JSON.stringify(config));
  return { cwd, root, check: (tool: string, input: Record<string, unknown>) =>
    evaluate(policy, { tool, input, cwd, id: "1" }, join(cwd, "permissions.jsonc")) };
}

test("OpenCode last match, restrictive guardrails, and separate path checks", (t) => {
  const { check, cwd, root } = fixture(t, {
    permissions: [
      { action: "*", resource: "*", effect: "ask" },
      { action: "external_directory", resource: "*", effect: "deny" },
      { action: "read", resource: "*", effect: "allow" },
      { action: "edit", resource: "*", effect: "allow" },
    ],
    guardrails: [{ action: "path", resource: "*.env", effect: "deny" }],
    policies: [{ action: "tool.use", resource: "edit:private/*", effect: "deny" }],
  });
  assert.equal(check("mcp__server__action", {}), "ask");
  assert.equal(check("read", { path: "src/index.ts" }), "allow");
  assert.equal(check("write", { path: "private/file" }), "deny");
  assert.equal(check("edit", { path: "permissions.jsonc" }), "deny");
  assert.equal(check("read", { path: "../project-other/file" }), "deny");
  assert.equal(check("read", { path: "@src/../.env" }), "deny");
  assert.equal(check("read", { path: pathToFileURL(join(cwd, ".env")).href }), "deny");
  assert.equal(check("custom", { file_path: "nested/.env" }), "deny");
  assert.equal(check("bash", { command: "cat .env" }), "deny");
  assert.equal(check("bash", { command: "cat ../outside" }), "deny");
  assert.equal(check("bash", { command: "cat --file=nested/.env" }), "deny");
  const outside = join(root, "outside");
  mkdirSync(outside);
  symlinkSync(outside, join(cwd, "alias"), "junction");
  assert.equal(check("write", { path: "alias/new/target" }), "deny");
  if (process.platform !== "win32") {
    writeFileSync(join(cwd, ".env"), "secret");
    symlinkSync(".env", join(cwd, "alias-file"));
    assert.equal(check("read", { path: "alias-file" }), "deny");
    symlinkSync("../dangling", join(cwd, "broken"));
    assert.throws(() => check("write", { path: "broken" }));
  }
});

test("shell guardrails cover wildcard actions, literal operands and option values", (t) => {
  const { check } = fixture(t, {
    permissions: [{ action: "shell", resource: "*", effect: "allow" }],
    guardrails: ["secret/*", "@secret", "*.env"].map((resource) => ({ action: "pa*", resource, effect: "deny" })),
  });
  for (const command of ["cat secret/name=1", "cat @secret", "cat .env", "tool --input=secret/data",
    "cat alias/../file", "cat 'secret/data'"]) {
    assert.equal(check("bash", { command }), "deny", command);
  }
  assert.equal(check("bash", { command: "cat public/name=1" }), "allow");
});

test("Claude deny > ask > allow, path globs, shell word boundary and MCP names", (t) => {
  const { check } = fixture(t, { permissions: {
    allow: ["Read(./src/**)", "Edit", "Bash(git:*)", "mcp__docs__*"],
    ask: ["Read(./src/private/**)", "Bash(git push *)"],
    deny: ["Read(**/.env)", "Edit(/lock)", "Bash(git push --force *)"],
  } });
  assert.equal(check("read", { path: "src/private/.env" }), "deny");
  assert.equal(check("read", { path: "src/private/info" }), "ask");
  assert.equal(check("read", { path: "src/other" }), "allow");
  assert.equal(check("read", { path: "other/src/doc" }), "unsure");
  assert.equal(check("write", { path: "lock" }), "deny");
  assert.equal(check("mcp__docs__search", {}), "allow");
  assert.equal(check("bash", { command: "git" }), "allow");
  assert.equal(check("bash", { command: "github" }), "unsure");
  assert.equal(check("bash", { command: "git status && git push" }), "ask");
  assert.equal(check("bash", { command: "git status; git push   --force" }), "deny");
  assert.equal(check("bash", { command: "git status | other" }), "unsure");
  assert.equal(check("bash", { command: "git status $(other)" }), "deny");
});

test("guardrails cannot be overridden and opaque shell calls cannot silently inherit allow", (t) => {
  const { check } = fixture(t, {
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
    guardrails: [{ action: "bash", resource: "git push *", effect: "deny" }],
  });
  assert.equal(check("bash", { command: "git status && git push" }), "deny");
  assert.equal(check("bash", { command: "bash -c 'git push'" }), "deny");
  assert.equal(check("bash", { command: "/usr/bin/git push" }), "deny");
  assert.equal(check("powershell", { command: "Get-Location > file" }), "ask");
  assert.equal(check("bash", { command: "git status && git diff" }), "allow");
});

test("an OpenCode tool.use exception lifts a policy veto but never grants permission", (t) => {
  const { check } = fixture(t, { policies: [
    { action: "tool.use", resource: "shell:*", effect: "deny" },
    { action: "tool.use", resource: "shell:git stat?s *", effect: "allow" },
  ] });
  assert.equal(check("bash", { command: "git status" }), "unsure");
  assert.equal(check("bash", { command: "git status --short" }), "unsure");
  assert.equal(check("bash", { command: "git push" }), "deny");
});

test("reject unsupported rules, duplicate keys, unsafe endpoints, or incomplete judges", () => {
  assert.deepEqual(parseConfig('{/*example*/"permissions":[],}').permissions, []);
  for (const source of [
    '{"permissions":[],"permissions":[]}', '{"guardrails":[], "guardrails":[]}', '{', '{"guardrail":[]}',
    '{"permissions":{"allow":["Read"],"deny":["Unsupported(x)"]}}',
    '{"guardrails":[{"action":"shell","resource":"*","effect":"allow"}]}',
    '{"approval":{"type":"a2a","url":"http://example.com/rpc"}}',
    '{"judge":{"type":"classifier","provider":"typesafe","model":"jev-latest","policies":[]}}',
  ]) assert.throws(() => parseConfig(source), source);
});
