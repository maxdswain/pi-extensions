# Changelog

## [0.1.2](https://github.com/maxdswain/pi-extensions/compare/pi-permissions-v0.1.1...pi-permissions-v0.1.2) (2026-12-30)


### Features

* **permissions:** gate Pi tool calls with local rules and one-time approvals ([714c1f9](https://github.com/maxdswain/pi-extensions/commit/714c1f9ef5bc267bbb82d60fa8b68d7d0d019761))


### Bug Fixes

* **permissions:** pin the npm diagram to the original left-to-right layout ([72ec072](https://github.com/maxdswain/pi-extensions/commit/72ec07261b7c376947e90479b4996a0c1ab0a33a))
* **permissions:** render the decision flow on npm ([06f13f6](https://github.com/maxdswain/pi-extensions/commit/06f13f672d8f4a3fa6551f771bd3c0c9e78f8012))

## [0.1.1](https://github.com/maxdswain/pi-extensions/compare/pi-permissions-v0.1.0...pi-permissions-v0.1.1) (2026-12-30)


### Bug Fixes

* **permissions:** render the decision flow on npm ([06f13f6](https://github.com/maxdswain/pi-extensions/commit/06f13f672d8f4a3fa6551f771bd3c0c9e78f8012))

## 0.1.0 (2026-12-23)

### Features

- Check Pi tool calls, including nested Codemode tools, against local JSONC rules and deny-only guardrails.
- Reuse OpenCode-style rules or a supported subset of Claude Code permissions.
- Optionally review undecided calls with a classifier or chat model from Pi's registry.
- Request one-time human, ACP or A2A approval with optional denial feedback.

### Getting started

```sh
pi install npm:@maxdswain/pi-permissions
```

Run `/reload`. Without `permissions.jsonc`, every agent tool call requires human approval. This extension is a tool gate, not an OS sandbox.
