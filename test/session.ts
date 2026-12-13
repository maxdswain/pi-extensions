import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import {
  type AgentSession, type CreateAgentSessionOptions, type ExtensionFactory,
  createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";

export type SessionOptions = Pick<CreateAgentSessionOptions, "customTools" | "excludeTools"> & {
  settings?: Parameters<typeof SettingsManager.inMemory>[0];
};

export async function startSession(t: TestContext, setup: (cwd: string) => SessionOptions & { extension: ExtensionFactory }) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-test-"));
  let session: AgentSession | undefined;
  t.after(async () => {
    try {
      await session?.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    } finally {
      session?.dispose();
      rmSync(cwd, { recursive: true, force: true });
    }
  });
  const { extension, settings, ...options } = setup(cwd);
  const config = { cwd, agentDir: cwd, settingsManager: SettingsManager.inMemory(settings) };
  const resourceLoader = new DefaultResourceLoader({ ...config, extensionFactories: [extension] });
  await resourceLoader.reload();
  const result = await createAgentSession({ ...config, ...options, resourceLoader, sessionManager: SessionManager.inMemory(cwd) });
  session = result.session;
  assert.deepEqual(result.extensionsResult.errors, []);
  await session.bindExtensions({ onError: ({ event, error }) => assert.fail(`${event}: ${error}`) });
  return session;
}

export function activeTool(session: AgentSession, name: string) {
  const tool = session.agent.state.tools.find((tool) => tool.name === name);
  assert.ok(tool, `Expected active tool: ${name}`);
  return tool;
}
