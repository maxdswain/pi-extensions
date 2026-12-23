# Changelog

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
