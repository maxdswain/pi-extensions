# Pi extensions

| Package | Description |
| --- | --- |
| [@maxdswain/pi-browser](./packages/pi-browser/) | Drive Chromium from Pi, inspect console and network activity, and take screenshots. |
| [@maxdswain/pi-model-discovery](./packages/pi-model-discovery/) | Discover self-hosted model capabilities and optionally sync provider catalogs to `models.json`. |
| [@maxdswain/pi-shell](./packages/pi-shell/) | Identify Bash, Zsh, Windows PowerShell 5.1, or PowerShell 7 and fall back to PowerShell on Windows when Bash is missing. |

## Install

```sh
pi install git:github.com/maxdswain/pi-extensions
```

Pi's default npm installer installs Playwright and downloads its matching Chromium build. Restart Pi or run `/reload`. Shell detection runs automatically. Model detection runs in the background on startup and `/reload`. Set `"syncModels": true` on a custom OpenAI-compatible provider in `models.json` to [sync its model list](./packages/pi-model-discovery/), including removing stale entries without a backup. Use `/browser on` to enable the browser tools. If you already load the browser extension from `pi-config`, disable that copy first to avoid duplicate tools.

## Development

Use Node.js 22.19 or newer and npm. From the repository root:

```sh
npm ci
npm run hooks:install
npm run check
npm test
pi -e ./packages/pi-browser
pi -e ./packages/pi-model-discovery
pi -e ./packages/pi-shell
```

Run `npm run hooks:install` once per clone to install [prek](https://prek.j178.dev/)'s `commit-msg` hook. It checks [Conventional Commits](https://www.conventionalcommits.org/) before Git creates the commit, for example `fix(browser): handle stale element refs`. See `committed.toml` for allowed types.

Pi loads local paths in place without installing dependencies, so run `npm ci` before using a local checkout. Each workspace declares its own Pi entry point and runtime dependencies. The root manifest lists the entry points loaded by a Git install.
