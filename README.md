# Pi extensions

| Package | Description |
| --- | --- |
| [@maxdswain/pi-browser](./packages/pi-browser/) | Drive Chromium from Pi, inspect console and network activity, and take screenshots. |
| [@maxdswain/pi-model-discovery](./packages/pi-model-discovery/) | Discover self-hosted model capabilities and optionally sync provider catalogs to `models.json`. |
| [@maxdswain/pi-permissions](./packages/pi-permissions/) | Check tool calls against local rules, with optional model review and one-time human, ACP or A2A approval. |
| [@maxdswain/pi-shell](./packages/pi-shell/) | Identify Bash, Zsh, Windows PowerShell 5.1, or PowerShell 7 and fall back to PowerShell on Windows when Bash is missing. |

## Install

Each extension is a separate package. Run only the commands for the packages you want:

```sh
pi install npm:@maxdswain/pi-browser
pi install npm:@maxdswain/pi-model-discovery
pi install npm:@maxdswain/pi-permissions
pi install npm:@maxdswain/pi-shell
```

Restart Pi or run `/reload`. If you previously installed the bundle, remove it with `pi remove git:github.com/maxdswain/pi-extensions` first. The root no longer exposes any extensions.

### From Git (including unreleased packages)

```sh
git clone https://github.com/maxdswain/pi-extensions.git
cd pi-extensions
npm install --workspace packages/pi-shell
pi install ./packages/pi-shell
```

Replace `pi-shell` with the desired package. Keep the checkout: Pi loads local paths in place.

## Development

Use Node.js 22.19 or newer and npm. From the repository root:

```sh
npm ci
npm run hooks:install
npm run check
npm test
pi -e ./packages/pi-browser
pi -e ./packages/pi-model-discovery
pi -e ./packages/pi-permissions
pi -e ./packages/pi-shell
```

Run `npm run hooks:install` once per clone (or again if you only installed the commit message hook) to install both [prek](https://prek.j178.dev/) hooks:

- `pre-commit` runs [markdownlint-cli2](https://github.com/DavidAnson/markdownlint-cli2) on staged `README.md` files at any depth, using the rules in the root `package.json`. Run `npm exec -- prek run markdownlint-cli2 --all-files` to check every tracked README.
- `commit-msg` checks [Conventional Commits](https://www.conventionalcommits.org/), for example `fix(browser): handle stale element refs`. See `committed.toml` for allowed types.

Each workspace declares its own Pi entry point and runtime dependencies. Running `npm ci` without a workspace filter installs dependencies for every package, including Chromium.

## Releases

[Release setup and recovery](./RELEASING.md) covers npm account setup and trusted publishing. GitHub Actions uses Conventional Commits to prepare per-package changelogs and versions. Merging the release PR triggers GitHub Releases and public npm publishing.
