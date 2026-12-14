# ![pi-shell — Shell detection for Pi](https://raw.githubusercontent.com/maxdswain/pi-extensions/main/packages/pi-shell/preview.png)

[![npm version](https://img.shields.io/npm/v/@maxdswain/pi-shell?color=ffbf75&label=npm)](https://www.npmjs.com/package/@maxdswain/pi-shell) [![Node.js](https://img.shields.io/node/v/@maxdswain/pi-shell)](https://nodejs.org/) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/maxdswain/pi-extensions/blob/main/LICENSE)

Tell [Pi](https://pi.dev/) which shell will actually run its commands. If the tool is called `bash` but runs Zsh, the model sees **“Execute Zsh commands”**. On Windows without Bash, Pi can switch to its built-in PowerShell tool.

## Install

```sh
pi install npm:@maxdswain/pi-shell
```

Restart Pi or run `/reload`. No setup command or shell version probes are needed. The extension uses Pi’s executable resolution, not the terminal you launched Pi from.

## Try it

Ask Pi:

```text
Without running any commands, tell me the name of your shell tool
and which shell its description says it uses.
```

Here’s what to expect with each executable:

| Executable Pi resolves | Tool name | Prompt shown to the model |
| --- | --- | --- |
| `bash` or `bash.exe` | `bash` | Execute Bash commands |
| `zsh` | `bash` | Execute Zsh commands |
| `pwsh.exe` | `powershell` | Execute PowerShell 7 commands |
| `powershell.exe` | `powershell` | Execute Windows PowerShell 5.1 commands |

These are the usual tool names. The extension updates the description and prompt snippet, not the name or arguments of a tool. The Windows fallback below changes **which tool is active**.

## Choose a shell

The extension reads Pi’s existing [settings](https://docs.pi.dev/latest/settings). Merge the option you want into `~/.pi/agent/settings.json` for all projects or `.pi/settings.json` for a trusted project.

### Use Zsh on macOS or Linux

```json
{
  "shellPath": "/bin/zsh"
}
```

Use the actual path from `command -v zsh` and run `/reload`. The tool is still called `bash`, but its description now says `Execute a Zsh command in the current working directory.`

### Prefer PowerShell on Windows

```json
{
  "defaultTools": ["-bash", "+powershell"]
}
```

Start a new Pi session. This selects the native PowerShell tool even when Git Bash is installed. Pi looks for PowerShell 7 first, then Windows PowerShell 5.1. If you already customize `defaultTools`, keep your other entries.

## Why didn’t Pi switch to PowerShell?

Automatic fallback is Windows-only. It applies when the built-in `bash` tool is active, Pi cannot find its default Bash executable, and the built-in `powershell` tool is available.

- **Git Bash is installed:** Pi can use it even when your terminal is PowerShell. Choose PowerShell explicitly above if you prefer it.
- **You set `shellPath` or `shellCommandPrefix`:** the extension respects that configuration rather than silently changing interpreters.
- **You selected or excluded a shell** through `--tools` or `defaultTools`: your choice takes precedence.
- **A third-party extension provides the tool, the executable is unrecognized, or no supported alternative is installed:** the extension leaves it alone.

`pi-shell` never edits your settings. Pi’s `!` and `!!` shortcuts run separately from model tool calls and still require Bash by default.

## Remove

```sh
pi remove npm:@maxdswain/pi-shell
```

Restart Pi. Any shell preferences you added to Pi’s settings remain in effect.

[Source](https://github.com/maxdswain/pi-extensions/tree/main/packages/pi-shell) · [Changelog](https://github.com/maxdswain/pi-extensions/blob/main/packages/pi-shell/CHANGELOG.md) · [Report an issue](https://github.com/maxdswain/pi-extensions/issues/new) · [Other Pi extensions](https://github.com/maxdswain/pi-extensions#readme)
