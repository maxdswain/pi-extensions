import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  createBashToolDefinition, createPowerShellToolDefinition, defineTool, getPowerShellConfig,
} from "@earendil-works/pi-coding-agent";
import { activeTool, type SessionOptions, startSession } from "../../../test/session.ts";
import shellExtension from "../src/index.ts";

type Options = SessionOptions & { executable?: string; host?: Parameters<typeof shellExtension>[1] };

function start(t: TestContext, { executable, settings, host, ...options }: Options = {}) {
  return startSession(t, (cwd) => {
    const shellPath = executable && join(cwd, executable);
    if (shellPath) writeFileSync(shellPath, "", { mode: 0o700 });
    return { ...options, settings: { shellPath, ...settings }, extension: (pi) => shellExtension(pi, host) };
  });
}

const versions = [["PowerShell.EXE", "Windows PowerShell 5.1"], ["pwsh.exe", "PowerShell 7"]] as const;
for (const [executable, name] of [["bash", "Bash"], ["zsh", "Zsh"], ...versions]) {
  test(`describes ${name} without changing Pi's tool schema`, async (t) => {
    const session = await start(t, { executable });
    const tool = activeTool(session, "bash");
    const original = createBashToolDefinition(process.cwd());
    assert.equal(tool.description, original.description.replace("bash", name));
    assert.ok(session.systemPrompt.includes(`- bash: Execute ${name} commands`));
    assert.deepEqual(tool.parameters, original.parameters);
    assert.deepEqual(tool.outputSchema, original.outputSchema);
  });
}

test("leaves unknown or missing executables alone and detects changes on reload", async (t) => {
  const session = await start(t, { executable: "not-bash" });
  const source = () => session.getAllTools().find(({ name }) => name === "bash")?.sourceInfo.source;
  assert.equal(source(), "builtin");
  const path = join(session.sessionManager.getCwd(), "zsh");
  session.settingsManager.setShellPath(path);
  await session.settingsManager.flush();
  await session.reload();
  assert.equal(source(), "builtin");
  writeFileSync(path, "");
  await session.reload();
  assert.match(activeTool(session, "bash").description, /Zsh/);
});

function missing(): never { throw new Error("No shell found"); }
const windows = {
  platform: "win32", argv: [], getShellConfig: missing,
  getPowerShellConfig: () => ({ shell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe", args: [] }),
} satisfies Options["host"];

for (const [file, name] of versions) {
  test(`missing default Bash switches to ${name} across reloads`, async (t) => {
    const host = { ...windows, getPowerShellConfig: () => ({ shell: `C:\\Shells\\${file}`, args: [] }) };
    const session = await start(t, { host, settings: { defaultTools: ["+grep"] } });
    const active = ["read", "edit", "write", "grep", "powershell"];
    assert.deepEqual(session.getActiveToolNames(), active);
    assert.ok(session.systemPrompt.includes(`- powershell: Execute ${name} commands`));
    await session.reload();
    assert.deepEqual(session.getActiveToolNames(), active);
    assert.ok(activeTool(session, "powershell").description.includes(name));
    assert.deepEqual(session.settingsManager.getSettings().defaultTools, ["+grep"]);
  });
}

for (const [reason, options] of [
  ["explicit shell path", { settings: { shellPath: "missing" } }],
  ["command prefix", { settings: { shellCommandPrefix: "export CI=1" } }],
  ["explicit Bash", { settings: { defaultTools: ["bash"] } }],
  ["disabled PowerShell", { settings: { defaultTools: ["-powershell"] } }],
  ["excluded PowerShell", { excludeTools: ["powershell"] }],
  ["custom Bash", { customTools: [defineTool(createBashToolDefinition(process.cwd()))] }],
  ["custom PowerShell", { customTools: [defineTool({ ...createPowerShellToolDefinition(process.cwd()), defaultActive: false })] }],
  ["CLI opt-out", { host: { ...windows, argv: ["--tools", "-powershell"] } }],
  ["non-Windows host", { host: { ...windows, platform: "linux" } }],
  ["missing PowerShell", { host: { ...windows, getPowerShellConfig: missing } }],
  ["available Git Bash", { host: { ...windows, getShellConfig: () => ({ shell: "C:\\Git\\bin\\bash.exe", args: [] }) } }],
] satisfies [string, Options][]) {
  test(`no fallback: ${reason}`, async (t) => {
    const session = await start(t, { host: windows, ...options });
    assert.ok(session.getActiveToolNames().includes("bash"));
    assert.ok(!session.getActiveToolNames().includes("powershell"));
  });
}

test("native PowerShell resolves independently of the disabled Bash tool", async (t) => {
  const session = await start(t, { host: windows, executable: "zsh", settings: { defaultTools: ["powershell"] } });
  assert.deepEqual(session.getActiveToolNames(), ["powershell"]);
  assert.match(activeTool(session, "powershell").description, /PowerShell 7/);
});

test("native fallback executes PowerShell on Windows", { skip: process.platform !== "win32" }, async (t) => {
  const session = await start(t, { host: { ...windows, getPowerShellConfig } });
  const tool = activeTool(session, "powershell");
  const result = await tool.execute("test", { command: "$PSVersionTable.PSVersion.Major" });
  assert.equal(result.content[0].type, "text");
  assert.ok(tool.description.includes(`PowerShell ${result.content[0].text.trim()}`));
});

test("preserves the shell path, command prefix and session environment", { skip: process.platform === "win32" }, async (t) => {
  const session = await start(t, { executable: "bash", settings: { shellCommandPrefix: "export PREFIX=hello" } });
  const shellPath = session.settingsManager.getShellPath();
  assert.ok(shellPath);
  writeFileSync(shellPath, '#!/bin/sh\nprintf "wrapper:"\nexec /bin/sh "$@"\n');
  const result = await activeTool(session, "bash").execute("test", { command: 'printf "%s:%s" "$PREFIX" "$PI_SESSION_ID"' });
  assert.equal(result.content[0].type, "text");
  assert.equal(result.content[0].text, `wrapper:hello:${session.sessionManager.getSessionId()}`);
});
