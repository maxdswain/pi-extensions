# @maxdswain/pi-shell

At startup and on `/reload`, this extension tells the model which shell Pi uses. It updates the tool description and system prompt snippet for Bash, Zsh, Windows PowerShell 5.1 (`powershell.exe`), or PowerShell 7 (`pwsh.exe`). It uses Pi’s shell resolvers, not the terminal that launched Pi, and does not run version probes.

For example, set `"shellPath": "/bin/zsh"` in Pi’s `settings.json` and run `/reload`. The tool is still named `bash`, but the model sees `Execute a Zsh command in the current working directory.`

## Windows

If Pi cannot find its default Bash executable, the extension switches the model’s `bash` tool to Pi’s native `powershell` tool. Pi prefers PowerShell 7, then Windows PowerShell 5.1. If neither is available, the tool selection stays unchanged.

The fallback respects `shellPath`, `shellCommandPrefix`, explicit shell choices in `defaultTools` or `--tools`, tool exclusions, and third-party shell tools. It does not edit settings or change Pi’s `!` and `!!` commands, which still require Bash by default.

To prefer PowerShell even when Bash is installed, add `"defaultTools": ["-bash", "+powershell"]` to `settings.json`.

## Install

```sh
pi install npm:@maxdswain/pi-shell
```

## Try from a checkout

```sh
pi -e ./packages/pi-shell
```
