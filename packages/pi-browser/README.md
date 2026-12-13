# @maxdswain/pi-browser

Use Playwright to drive a persistent Chromium page from Pi, inspect JavaScript and network failures, and capture screenshots.

## Install

```sh
pi install git:github.com/maxdswain/pi-extensions
```

Pi's default npm installer installs `playwright-chromium`, which downloads matching Chromium and headless binaries into Playwright's cache (about 340 MiB on Linux). Restart Pi or run `/reload`.

If install scripts were disabled or `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD` was set, run `npm exec -- playwright install chromium` from the installed repository root. Minimal Linux systems may also need [system libraries](https://playwright.dev/docs/browsers#install-system-dependencies).

## Enable for a session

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

Pass one action to `browser_navigate` per call. Only `goto` takes a `url`.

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

`browser_interact` replaces the separate click and fill tools. Pass a single action:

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

Use a dedicated test profile. URLs, form inputs, logs, headers, response bodies and page data may contain secrets and be recorded in Pi session history. Clearing a log does not erase earlier tool results.
