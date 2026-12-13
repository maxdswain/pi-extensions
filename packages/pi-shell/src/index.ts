import { win32 } from "node:path";
import {
  createBashToolDefinition, createPowerShellToolDefinition, type ExtensionAPI,
  getPowerShellConfig, getShellConfig, parseArgs, SettingsManager,
} from "@earendil-works/pi-coding-agent";

const shells = new Map([
  ["bash", "Bash"], ["zsh", "Zsh"],
  ["powershell", "Windows PowerShell 5.1"], ["pwsh", "PowerShell 7"],
]);

function detect(resolve: typeof getShellConfig, path?: string) {
  try {
    // win32.basename accepts both Windows and POSIX paths.
    const name = win32.basename(resolve(path).shell).toLowerCase();
    return shells.get(name.replace(/\.exe$/, ""));
  } catch {
    return null; // Pi throws for missing executables. Unknown shells return undefined.
  }
}

const system = { platform: process.platform, argv: process.argv.slice(2), getShellConfig, getPowerShellConfig };

export default function shellExtension(pi: ExtensionAPI, host = system) {
  pi.on("session_start", (_, { cwd }) => {
    const active = pi.getActiveTools();
    const tools = pi.getAllTools();
    const builtin = (name: "bash" | "powershell") =>
      tools.some((tool) => tool.name === name && tool.sourceInfo.source === "builtin");
    let fallback = false;

    if (active.includes("bash") && builtin("bash")) {
      const { shellPath, shellCommandPrefix: commandPrefix, defaultTools } = pi.getSettings();
      // Normalize ~ like Pi without rereading settings from disk.
      const path = shellPath && SettingsManager.inMemory({ shellPath }).getShellPath();
      const shell = detect(host.getShellConfig, path);
      if (shell) register(createBashToolDefinition(cwd, { shellPath: path, commandPrefix }), shell);
      if (shell === null && host.platform === "win32" && !path && !commandPrefix) {
        // A disabled tool can still be registered, e.g. --tools -powershell.
        const explicit = (name: string) => /^[+-]?(bash|powershell)$/.test(name);
        fallback = !active.includes("powershell") && !defaultTools?.some(explicit) &&
          !parseArgs(host.argv).tools?.some(explicit);
      }
    }

    if ((fallback || active.includes("powershell")) && builtin("powershell")) {
      const shell = detect(host.getPowerShellConfig);
      if (!shell) return;
      register(createPowerShellToolDefinition(cwd), shell);
      if (fallback) pi.setActiveTools(active.map((name) => name === "bash" ? "powershell" : name));
    }

    function register(tool: ReturnType<typeof createBashToolDefinition>, shell: string) {
      pi.registerTool({
        ...tool,
        description: tool.description.replace(tool.name === "bash" ? "bash" : "PowerShell", shell),
        promptSnippet: `Execute ${shell} commands`,
      });
    }
  });
}
