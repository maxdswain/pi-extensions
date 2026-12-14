# ![pi-browser — Chromium tools for Pi](https://raw.githubusercontent.com/maxdswain/pi-extensions/main/packages/pi-browser/preview.png)

[![npm version](https://img.shields.io/npm/v/@maxdswain/pi-browser?color=61dbb5&label=npm)](https://www.npmjs.com/package/@maxdswain/pi-browser) [![Node.js](https://img.shields.io/node/v/@maxdswain/pi-browser)](https://nodejs.org/) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/maxdswain/pi-extensions/blob/main/LICENSE)

Give [Pi](https://pi.dev/) a local Chromium page it can drive with [Playwright](https://playwright.dev/). Reproduce a bug, see which request failed after a click, and capture the result without switching between the terminal and DevTools.

## Install

```sh
pi install npm:@maxdswain/pi-browser
```

Restart Pi or run `/reload`. If npm reports a blocked `playwright-chromium` install script, install the matching browser with this command for Pi’s default npm directory:

```sh
node ~/.pi/agent/npm/node_modules/playwright-chromium/cli.js install chromium
```

The download includes Chromium and its headless shell (about 340 MiB on Linux). If you use a custom agent directory, check `pi list` for the install path. Minimal Linux systems may also need [system libraries](https://playwright.dev/docs/browsers#install-system-dependencies).

## Try it first

In Pi, run `/browser on`, then ask:

```text
Open https://example.com, tell me the page heading and where the
link points, and take a screenshot. Don't follow the link.
```

You should see the heading **Example Domain**. Ask Pi to read the saved PNG to inspect the layout. The page stays open for follow-up questions.

For a local app, try this against your own test account:

```text
Open http://localhost:3000/settings. Take a snapshot, change the display
name to Max and click Save once. Compare the page before and after.
If it fails, report the HTTP status and console error. Don't retry.
```

**Use a test profile.** The browser remembers cookies between sessions. Form submissions have real effects, and tool results can enter Pi’s session history.

## Session controls

```text
/browser on        enable browser tools
/browser           show status and current URL
/browser off       disable tools, close Chromium and discard in-memory logs
```

The six tools are inactive by default. Pi restores the choice for the current branch on reload, resume and `/tree`. A fresh session honors Pi's `--tools` and `defaultTools` settings. `close` and `kill` are aliases for `off`. Playwright loads only when a tool needs a page.

| Tool | Purpose |
| --- | --- |
| `browser_navigate` | Open a URL, go back or forward, or reload the current page. |
| `browser_interact` | Perform one action or an ordered batch and return progress and diagnostics. |
| `browser_eval` | Evaluate a JavaScript expression, function or IIFE in the page. Return JSON-serializable values, not DOM nodes. |
| `browser_logs` | Correlate console messages, page errors and completed requests, or inspect a response by ID. |
| `browser_snapshot` | Read the accessibility tree, find element refs or compare page changes. |
| `browser_screenshot` | Write a PNG to a temporary file. Use `fullPage: true` for the whole page and Pi's `read` tool to view it. |

## Navigation

The examples below are **tool arguments** for Pi, not slash commands. Pass one action to `browser_navigate` per call. Only `goto` takes a `url`.

| Action | Example |
| --- | --- |
| Open a page | `{ "action": "goto", "url": "http://localhost:3000", "includeRefs": true }` |
| Go back | `{ "action": "back" }` |
| Go forward | `{ "action": "forward" }` |
| Reload | `{ "action": "reload", "waitUntil": "load" }` |

All four actions accept `waitUntil`, `timeoutMs` and `includeRefs`. They return the final URL, diagnostics and HTTP status when available. Same-page history changes can succeed without an HTTP response. Trying to move beyond either end of the history returns an error and the current URL.

## Semantic snapshots

Call `browser_snapshot` with `{}` to inspect the current page without navigating or taking a screenshot. The text shows roles, accessible names, state and temporary references:

```text
- heading "Settings" [level=1] [ref=e3]
- textbox "Name" [ref=e5]: "Max"
- button "Save" [ref=e6]
```

Use `{ "action": "click", "ref": "e6" }` with `browser_interact`. Refresh the snapshot after the page changes. Use `browser_screenshot` instead when you need to see the layout or visual styling.

| Snapshot option | Effect |
| --- | --- |
| `selector` | Scope the tree to a single matching element, e.g. `"#settings"`. |
| `depth` | Limit tree depth (1–32, default 8). |
| `interactive` | List only controls and clickable elements with refs. |
| `compact` | Remove anonymous wrappers and refs on non-interactive elements. |
| `search` | Show lines matching a case-insensitive substring. |
| `diff` | Show only removed (`-`) and added (`+`) lines since the last explicit snapshot. Use refs from the current page, not removed lines. |

For example, take `{ "selector": "#settings", "interactive": true }`, interact, then request `{ "diff": true }`. A diff with no other options reuses the last snapshot's filters. Each call updates the baseline; inline `includeRefs` results do not. A missing or incompatible baseline returns the current snapshot instead. Narrow large snapshots with `selector` or `search`.

## Interactions

Pass `browser_interact` a single action:

```json
{ "action": "click", "selector": "text=Save" }
```

Or send an `actions` array of up to 20 steps. Calls run in order on one shared page; other browser tools cannot interrupt a batch. The first failure stops execution and reports the one-based step number and completed actions. Earlier actions are **not** rolled back.

```json
{
  "actions": [
    { "action": "fill", "selector": "#name", "value": "Max" },
    { "action": "select", "selector": "#theme", "value": "dark" },
    { "action": "check", "selector": "#notifications" },
    { "action": "click", "selector": "text=Save" }
  ]
}
```

| Action | Arguments |
| --- | --- |
| `click`, `hover`, `check`, `uncheck` | Target element. |
| `fill`, `select` | Target and `value` (text or option value). |
| `press` | `key` such as `Enter` or `Control+A`. Omit the target to use the focused element. |
| `scroll` | `deltaX` and/or `deltaY` in pixels. Without deltas, bring the target into view or scroll the page down 600 px. |

Use a CSS or Playwright `selector`, or a `ref`, not both. Set `includeRefs: true` on `browser_navigate` or `browser_interact` to append a depth-8 accessibility tree. For `button "Save" [ref=e5]`, use `{ "action": "click", "ref": "e5" }`. Request fresh refs after navigation or UI changes. Refs are not permanent selectors.

## Inspect page data and layout

Use `browser_eval` for values the accessibility tree doesn’t show. For example, find links and their resolved destinations without clicking them:

```json
{ "expression": "Array.from(document.links, a => ({ text: a.innerText, url: a.href }))" }
```

Use `browser_screenshot` with `{}` for the 1280 × 800 viewport or `{ "fullPage": true }` for the whole page. The result is a local PNG path, not the image itself. Ask Pi to `read` the path with an image-capable model.

## Diagnostics

Navigation and interactions return a short summary, not the full logs. For example:

```text
Completed: fill, click
URL: http://localhost:3000/settings
Console errors: 1 | Network: 2 requests, 1 failed, 0 pending
#42 401 POST http://localhost:3000/api/settings 86ms
```

Each summary counts new console errors and requests started during that operation, showing up to three recent failures. It allows up to about 250 ms for immediate requests to finish. Pending requests appear in `browser_logs` when they finish, not as failures of the next action. This is not a guarantee that the app has finished updating.

### Correlate console and network events

`browser_logs` shows an oldest-first timeline. Set `source` to `"console"`, `"network"` or `"all"` (default). Use `errorsOnly` for console errors, uncaught exceptions, HTTP 4xx/5xx and transport failures. `filter` matches a substring in a message, location or request URL.

```json
{ "source": "all", "errorsOnly": true }
```

```text
2026-01-01T12:30:01.102Z NETWORK #42 401 POST http://localhost:3000/api/settings 86ms
2026-01-01T12:30:01.108Z CONSOLE #43 error: Save failed
```

### Inspect a request

The `urlFilter`, `status`, `resourceType` and `failedOnly` filters restrict results to network events:

```json
{ "source": "network", "failedOnly": true, "resourceType": "fetch", "urlFilter": "/api/" }
```

Then use the numeric ID from a summary or list:

```json
{ "source": "network", "requestId": 42, "includeHeaders": ["cache-control"] }
```

- Lists never fetch response bodies. A `requestId` lookup previews up to 8 KiB of text, JSON, XML or JavaScript. Set `includeBody: false` for metadata only. Binary, unknown, expired and over-1-MiB transfer bodies are skipped.
- `verbose: true` includes selected headers such as content type, origin and location. `includeHeaders` adds header names case-insensitively and implies verbose. Authorization and API key headers require explicit names. Playwright may omit security-sensitive headers.
- Request IDs are assigned in completion order. Expired or cleared IDs return an error.

### Pagination and limits

`browser_logs` retains the last 1,000 entries per source. Reads are **non-destructive** by default. Use:

- `limit` (1–50, default 50) and `offset` (zero-based, after filtering). Follow the continuation notice for the next page.
- `sinceId` to read events after an ID. Both sources share one sequence, so a cursor works across the combined timeline.
- `clear: true` to erase the **entire selected source** after listing, including rows omitted by filters or pagination. With `source: "all"` or no source, both buffers are cleared. Clearing is not allowed with `requestId`.

Text results and stored details each have a 16,000-byte limit (roughly 4,000 tokens of English). Text also follows Pi's 2,000-line limit. Oversized results are marked as truncated. Narrow an evaluation or slice the return value to inspect more. PNGs stay on disk.

`timeoutMs` can shorten the default 10-second per-action or 30-second navigation timeout. Navigation waits for `domcontentloaded` unless `waitUntil` is specified. Cancelling a batch stops later steps without undoing completed ones. Cancelling an evaluation or reaching its 10-second timeout stops the wait, not JavaScript already running in the page.

## Browser state and privacy

Chromium launches headless on first use. Set `PI_BROWSER_HEADFUL=1` for a visible window. The persistent profile lives at `extensions/browser/.profile` under Pi's agent directory (normally `~/.pi/agent`). It follows `--agent-dir` and `PI_CODING_AGENT_DIR`. Set `PI_BROWSER_PROFILE` to use a different directory or keep using an existing profile. Cookies and local storage survive `/browser off` and Pi restarts. Use separate directories for concurrent sessions.

For a visible browser with a separate profile on macOS or Linux:

```sh
PI_BROWSER_HEADFUL=1 PI_BROWSER_PROFILE="$HOME/.pi/browser-test" pi
```

URLs, form inputs, logs, headers, response bodies and page data may contain secrets and be recorded in Pi session history. Clearing a log does not erase earlier tool results.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| Pi can’t see the tools | Run `/browser` to check status, then `/browser on`. |
| Playwright can’t find Chromium | Run the browser install command above, including if you set `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD` during installation. |
| The profile is locked | Close the other session with `/browser off` or use a separate `PI_BROWSER_PROFILE`. |
| A click no longer finds its target | Ask for a fresh snapshot and use a current ref. Check for a completed action before retrying. |

To remove the extension, run `/browser off` in Pi, then `pi remove npm:@maxdswain/pi-browser` in your terminal. The profile and saved screenshots are separate from the package.

[Source](https://github.com/maxdswain/pi-extensions/tree/main/packages/pi-browser) · [Changelog](https://github.com/maxdswain/pi-extensions/blob/main/packages/pi-browser/CHANGELOG.md) · [Report an issue](https://github.com/maxdswain/pi-extensions/issues/new) · [Other Pi extensions](https://github.com/maxdswain/pi-extensions#readme)
