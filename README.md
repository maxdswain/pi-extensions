# Pi extensions

| Package | Description |
| --- | --- |
| [@maxdswain/pi-browser](./packages/pi-browser/) | Drive Chromium from Pi, inspect console and network activity, and take screenshots. |

## Install

```sh
pi install git:github.com/maxdswain/pi-extensions
```

Pi's default npm installer installs Playwright and downloads its matching Chromium build. Restart Pi or run `/reload`, then use `/browser on`. If you already load the browser extension from `pi-config`, disable that copy first to avoid duplicate tools.

## Development

Use Node.js 22.19 or newer and npm. From the repository root:

```sh
npm ci
npm run check
npm test
pi -e ./packages/pi-browser
```

Pi loads local paths in place without installing dependencies, so run `npm ci` before using a local checkout. Each workspace declares its own Pi entry point and runtime dependencies. The root manifest lists the entry points loaded by a Git install.
