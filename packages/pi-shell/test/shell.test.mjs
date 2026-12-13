import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createAgentSession, createBashToolDefinition, createPowerShellToolDefinition,
  DefaultResourceLoader, getPowerShellConfig, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import shellExtension from "../src/index.ts";

async function start(t, { executable, settings, host, ...options } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-shell-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const shellPath = executable && join(cwd, executable);
  if (shellPath) writeFileSync(shellPath, "", { mode: 0o700 });
  const config = { cwd, agentDir: cwd, settingsManager: SettingsManager.inMemory({ shellPath, ...settings }) };
  const resourceLoader = new DefaultResourceLoader({ ...config, extensionFactories: [(pi) => shellExtension(pi, host)] });
  await resourceLoader.reload();
  const { session, extensionsResult } = await createAgentSession({
    ...config, ...options, resourceLoader, sessionManager: SessionManager.inMemory(cwd),
  });
  t.after(() => session.dispose());
  assert.deepEqual(extensionsResult.errors, []);
  await session.bindExtensions({ onError: (error) => assert.fail(error.message) });
  return session;
}

const versions = [["PowerShell.EXE", "Windows PowerShell 5.1"], ["pwsh.exe", "PowerShell 7"]];
for (const [executable, name] of [["bash", "Bash"], ["zsh", "Zsh"], ...versions]) {
  test(`describes ${name} without changing Pi's tool schema`, async (t) => {
    const session = await start(t, { executable });
    const tool = session.agent.state.tools.find((tool) => tool.name === "bash");
    const original = createBashToolDefinition(process.cwd());
    assert.equal(tool.description, original.description.replace("bash", name));
    assert.ok(session.systemPrompt.includes(`- bash: Execute ${name} commands`));
    assert.deepEqual(tool.parameters, original.parameters);
    assert.deepEqual(tool.outputSchema, original.outputSchema);
  });
}

test("leaves unknown or missing executables alone and detects changes on reload", async (t) => {
  const session = await start(t, { executable: "not-bash" });
  const source = () => session.getAllTools().find(({ name }) => name === "bash").sourceInfo.source;
  assert.equal(source(), "builtin");
  const path = join(session.sessionManager.getCwd(), "zsh");
  session.settingsManager.setShellPath(path);
  await session.settingsManager.flush();
  await session.reload();
  assert.equal(source(), "builtin");
  writeFileSync(path, "");
  await session.reload();
  assert.match(session.getToolDefinition("bash").description, /Zsh/);
});

function missing() { throw new Error("No shell found"); }
const windows = {
  platform: "win32", argv: [], getShellConfig: missing,
  getPowerShellConfig: () => ({ shell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe" }),
};

for (const [file, name] of versions) {
  test(`missing default Bash switches to ${name} across reloads`, async (t) => {
    const host = { ...windows, getPowerShellConfig: () => ({ shell: `C:\\Shells\\${file}` }) };
    const session = await start(t, { host, settings: { defaultTools: ["+grep"] } });
    const active = ["read", "edit", "write", "grep", "powershell"];
    assert.deepEqual(session.getActiveToolNames(), active);
    assert.ok(session.systemPrompt.includes(`- powershell: Execute ${name} commands`));
    await session.reload();
    assert.deepEqual(session.getActiveToolNames(), active);
    assert.ok(session.getToolDefinition("powershell").description.includes(name));
    assert.deepEqual(session.settingsManager.getSettings().defaultTools, ["+grep"]);
  });
}

for (const [reason, options] of [
  ["explicit shell path", { settings: { shellPath: "missing" } }],
  ["command prefix", { settings: { shellCommandPrefix: "export CI=1" } }],
  ["explicit Bash", { settings: { defaultTools: ["bash"] } }],
  ["disabled PowerShell", { settings: { defaultTools: ["-powershell"] } }],
  ["excluded PowerShell", { excludeTools: ["powershell"] }],
  ["custom Bash", { customTools: [createBashToolDefinition(process.cwd())] }],
  ["custom PowerShell", { customTools: [{ ...createPowerShellToolDefinition(process.cwd()), defaultActive: false }] }],
  ["CLI opt-out", { host: { ...windows, argv: ["--tools", "-powershell"] } }],
  ["non-Windows host", { host: { ...windows, platform: "linux" } }],
  ["missing PowerShell", { host: { ...windows, getPowerShellConfig: missing } }],
  ["available Git Bash", { host: { ...windows, getShellConfig: () => ({ shell: "C:\\Git\\bin\\bash.exe" }) } }],
]) {
  test(`no fallback: ${reason}`, async (t) => {
    const session = await start(t, { host: windows, ...options });
    assert.ok(session.getActiveToolNames().includes("bash"));
    assert.ok(!session.getActiveToolNames().includes("powershell"));
  });
}

test("native PowerShell resolves independently of the disabled Bash tool", async (t) => {
  const session = await start(t, { host: windows, executable: "zsh", settings: { defaultTools: ["powershell"] } });
  assert.deepEqual(session.getActiveToolNames(), ["powershell"]);
  assert.match(session.getToolDefinition("powershell").description, /PowerShell 7/);
});

test("native fallback executes PowerShell on Windows", { skip: process.platform !== "win32" }, async (t) => {
  const session = await start(t, { host: { ...windows, getPowerShellConfig } });
  const tool = session.agent.state.tools.find(({ name }) => name === "powershell");
  const result = await tool.execute("test", { command: "$PSVersionTable.PSVersion.Major" });
  assert.ok(tool.description.includes(`PowerShell ${result.content[0].text.trim()}`));
});

test("preserves the shell path, command prefix and session environment", { skip: process.platform === "win32" }, async (t) => {
  const session = await start(t, { executable: "bash", settings: { shellCommandPrefix: "export PREFIX=hello" } });
  writeFileSync(session.settingsManager.getShellPath(), '#!/bin/sh\nprintf "wrapper:"\nexec /bin/sh "$@"\n');
  const tool = session.agent.state.tools.find(({ name }) => name === "bash");
  const result = await tool.execute("test", { command: 'printf "%s:%s" "$PREFIX" "$PI_SESSION_ID"' });
  assert.equal(result.content[0].text, `wrapper:hello:${session.sessionManager.getSessionId()}`);
});
