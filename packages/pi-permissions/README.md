# @maxdswain/pi-permissions

[![npm version](https://img.shields.io/npm/v/@maxdswain/pi-permissions)](https://www.npmjs.com/package/@maxdswain/pi-permissions) [![Node.js](https://img.shields.io/node/v/@maxdswain/pi-permissions)](https://nodejs.org/) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/maxdswain/pi-extensions/blob/main/LICENSE)

Control which tools [Pi](https://pi.dev/) can run. Allow routine calls like `git status`, block access to `.env` files, and require approval before edits. Optionally send undecided calls to a model that applies policies written in plain language.

The extension checks each agent `tool_call` before execution, including nested calls through Pi. **Approvals apply once.** No model or remote reviewer is enabled by default.

[Quick start](#quick-start) · [Decision flow](#decision-flow) · [Rule formats](#rule-formats) · [Model judge](#model-judge) · [Final approval](#final-approval) · [Security](#security)

## Install

```sh
pi install npm:@maxdswain/pi-permissions
```

Restart Pi or run `/reload`. To try a local checkout instead, run `npm install --workspace packages/pi-permissions` and `pi -e ./packages/pi-permissions` from the repository root.

## Quick start

With no configuration file, Pi asks you to approve each call. If there’s no terminal or RPC approval UI, the call is denied.

To try local rules, create `permissions.jsonc` in your Pi agent directory (normally `~/.pi/agent/permissions.jsonc`), paste the following example, then run `/reload`. If you use `--agent-dir` or `PI_CODING_AGENT_DIR`, put the file in that directory instead. The extension doesn’t import project settings automatically.

```jsonc
{
  "guardrails": [
    { "action": "path", "resource": "*.env", "effect": "deny" },
    { "action": "path", "resource": "*.env.*", "effect": "deny" },
    { "action": "external_directory", "resource": "*", "effect": "deny" }
  ],
  "policies": [
    { "action": "tool.use", "resource": "shell:git push *", "effect": "deny" }
  ],
  "permissions": [
    { "action": "read", "resource": "src/*", "effect": "allow" },
    { "action": "shell", "resource": "git status", "effect": "allow" },
    { "action": "edit", "resource": "*", "effect": "ask" }
  ]
}
```

In a Git checkout, ask Pi: **“Run `git status`, then read `README.md`.”** The first call should run without a prompt. The second should ask for approval. Decline it to check that Pi blocks the read.

| Proposed tool call | Result with this config | Why |
| --- | --- | --- |
| Read `src/index.ts` | Allow | Matches the read rule. |
| Read `src/.env` | Deny | The path guardrail overrides the read rule. |
| Run `git push origin main` | Deny | The `tool.use` policy blocks pushes. |
| Edit `src/index.ts` | Ask | Explicit `ask` always skips the judge. |
| Read `README.md` | Ask | No rule matches and no judge is configured. |

## Decision flow

```mermaid
flowchart LR
    Call[Tool call] --> Rules[Guardrails and rules]
    Rules -->|Unsure| Judge[Optional model judge]
    Rules -->|Ask| Review[Human, ACP or A2A]
    Judge -->|Undecided or skipped| Review
    Rules -->|Allow or deny| Result[Run or block]
    Judge -->|Allow or deny| Result
    Review --> Result
```

1. **Local rules first.** Guardrails and tool policies can veto a call. Neither a judge nor a reviewer can override a veto. A permission `allow` or `deny` ends evaluation. An explicit `ask` goes straight to the final reviewer.
2. **Optional model judge.** Only undecided calls reach the judge. It can allow, deny or return `unsure`. If the judge is absent, times out, fails or returns an invalid answer, the final reviewer decides.
3. **Final approval.** Choose one reviewer: a human, an ACP client or an A2A agent. Only an explicit approval lets the call run. Rejection, cancellation, timeout, an invalid reply or an unavailable reviewer blocks it.

Invalid configuration or a rule evaluation error blocks the call. Cancelling the Pi turn stops evaluation rather than starting another review.

## Rule formats

Copy the supported sections into `permissions.jsonc`, not an entire settings file. The extension evaluates the rules locally. It doesn’t invoke another harness or inherit its defaults.

### OpenCode-style rules

The quick start uses the [OpenCode V2 permissions](https://opencode.ai/docs/permissions/) array and [tool policies](https://opencode.ai/docs/policies/).

| Field | Matching behavior |
| --- | --- |
| `guardrails` | Deny-only rules. Any match blocks the call, regardless of order. |
| `policies` | `tool.use` rules match `action:resource`. The last match per action wins. A policy `allow` lifts a policy veto but never grants permission on its own. |
| `permissions` | The last matching rule wins for each resource. Put broad rules first and exceptions last. |

`*` matches any sequence, including path separators. `?` matches one character. A shell pattern ending in a space followed by `*` also matches the bare command: `git push *` covers `git push` and `git push origin main`.

For multiple paths or commands, the most restrictive result wins: `deny` → `ask` → `unsure` → `allow`. Every resource must be allowed for a silent rule-based approval.

### Claude Code-style rules

Alternatively, use a [Claude Code permissions](https://code.claude.com/docs/en/permissions) object **instead of** the array. Here `deny` takes precedence over `ask`, then `allow`, regardless of group order.

```json
{
  "permissions": {
    "deny": ["Read(**/.env)", "Bash(git push *)"],
    "ask": ["Edit"],
    "allow": ["Read(./src/**)", "Bash(git status)", "mcp__docs__search"]
  }
}
```

- Supported names: `Bash`, `PowerShell`, `Read`, `Edit`, `Write`, `mcp__server` and `mcp__server__tool`. MCP names can contain wildcards.
- Shell `prefix:*` maps to `prefix *`.
- File globs use `*` within a segment and `**` across directories, including dotfiles. `./` and `/` anchor at the working directory, `//` denotes an absolute path, and `~/` denotes home. Extglobs, negation and brace expansion aren’t supported.

### Actions and resources

| Action | Resource checked |
| --- | --- |
| `shell` | Commands passed to `bash` or `powershell`. Use the individual tool name to target just one. |
| `read`, `edit`, `write` | File path. `edit` also covers `write`. |
| `path` | Additional restriction on paths, including possible literal shell operands. |
| `external_directory` | Additional restriction on paths outside the working directory. |
| Other Pi tool names | `path` or `file_path`, otherwise a string `url` if present. Use `*` to cover all inputs. |

**Files.** Use forward slashes. Relative paths start at the working directory; `~/` and `$HOME/` expand to your home directory. Pi checks both the named path and the symlink-resolved destination, including existing parents of new files. `grep`, `ls` and `find` default to the working directory. The built-in edit and write tools cannot directly change the active config.

**Shell.** The checker splits simple pipelines and command lists, normalizes spaces and inspects literal operands such as `--option=path` for path restrictions. Quoting, expansions, redirects, path-qualified executables and common wrappers can hide what will run. Such commands are denied when they could hide a relevant shell or path deny; otherwise they cannot receive a silent rule-based grant. This can block benign commands.

`path` and `external_directory` can restrict a tool but cannot authorize it. The design also draws on [Codex command rules](https://developers.openai.com/codex/rules/) and [gotgenes’ path checks](https://github.com/gotgenes/pi-packages/tree/main/packages/pi-permission-system). It doesn’t interpret Starlark, OpenCode V1 maps or arbitrary shell programs.

## Model judge

Add one `judge` object alongside your local rules. `judge.policies` contains natural-language instructions, distinct from the deterministic top-level `policies`. Leave unmatched calls undecided: a catch-all `ask` bypasses the judge.

**Privacy:** the judge receives the tool name, full arguments and working directory. Use local guardrails to block sensitive calls before sending them to any model.

```json
{
  "judge": {
    "type": "classifier",
    "provider": "openai",
    "model": "gpt-6-luna",
    "policies": [
      "Allow local unit tests that do not access the network.",
      "Deny uploads of private files. Otherwise choose unsure."
    ],
    "minConfidence": 0.9,
    "timeoutMs": 15000
  }
}
```

Pi’s model registry supplies credentials, transports and provider overrides. The judge deadline defaults to 15 seconds.

| Judge | Configuration |
| --- | --- |
| [OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions) | Use the example above. Set the `OPENAI_API_KEY` environment variable to your OpenAI API key for `/v1/decisions`. |
| [TypeSafe](https://docs.typesafe.ai/introduction) | Set `provider` to `typesafe` and `model` to `jev-latest`. Configure `TYPESAFE_API_KEY`. |
| Other registered classifiers | Use `type: "classifier"` with the provider and model IDs. The three-way `choice` must meet `minConfidence` (default `0.9`). |
| Registered chat models | Set `type` to `chat` and omit `minConfidence`. The judge receives no tools or conversation history. Only a single exact text verdict (`allow`, `deny` or `unsure`) is recognized. |

### Custom classifier base URL

To route only permission checks through a trusted proxy, set `judge.baseUrl` (or `judge.base_url`) in `permissions.jsonc` and run `/reload`. Omit it to use Pi’s configured endpoint. This doesn’t change the shared model or other Pi requests.

```json
{
  "judge": {
    "type": "classifier",
    "provider": "typesafe",
    "model": "jev-latest",
    "baseUrl": "http://127.0.0.1:8080/v1",
    "policies": ["Allow local unit tests. Otherwise choose unsure."]
  }
}
```

Include the API version or proxy prefix, **not** the final endpoint. With the example base URL, TypeSafe calls `/v1/systemone`. For OpenAI Decisions, change `provider` to `openai` and `model` to `gpt-6-luna`; Pi calls `/v1/decisions`.

**Only use a proxy you trust.** It receives the provider’s API key, policies and tool arguments. Pi still supplies the credentials. Use HTTPS, or HTTP on loopback only. Embedded credentials, query strings, fragments and redirects aren’t supported.

## Final approval

Choose **one** `approval` method. The default is a human reviewer with a 120-second deadline. Set `timeoutMs` on any reviewer to change it.

All three reviewers can explain a denial. Pi includes the reason in the blocked tool result so the agent can adjust its next step. For example: `Permissions: denied by reviewer. Reason: "Run the tests without network access."` Feedback is optional, limited to 512 characters and never grants access. Don’t include secrets.

### Human in the loop

In the terminal or RPC UI, choose **Allow once**, **Deny**, or **Deny with reason**. The last option opens a text prompt. Leaving it blank or cancelling still denies the call. Both prompts share the same deadline. Concurrent requests queue. Without an interactive UI, any call that needs human approval is denied.

```json
{
  "approval": { "type": "human", "timeoutMs": 120000 }
}
```

### Agent Client Protocol (ACP)

[ACP v1](https://agentclientprotocol.com/protocol/v1/tool-calls) requires an HTTP endpoint connected to an **existing** client session. The extension doesn’t own the editor’s stdio transport.

```json
{
  "approval": {
    "type": "acp",
    "url": "http://127.0.0.1:9000/rpc",
    "sessionId": "existing-acp-session",
    "tokenEnv": "APPROVAL_TOKEN"
  }
}
```

The extension sends `session/request_permission` with the tool call and two options. Only `result.outcome` equal to `{ "outcome": "selected", "optionId": "allow" }` grants the call.

To explain a rejection, the bridge can return this `result.outcome` object. The `_meta` key is specific to this extension, not a standard ACP field for rejection reasons.

```json
{
  "outcome": "selected",
  "optionId": "deny",
  "_meta": { "io.github.maxdswain/denialReason": "Review the diff before pushing." }
}
```

### Agent2Agent (A2A)

[A2A v1.0](https://a2a-protocol.org/latest/specification/) sends `SendMessage` with a data part containing `{ requestId, request }`.

```json
{
  "approval": {
    "type": "a2a",
    "url": "https://reviewer.example.org/rpc",
    "tokenEnv": "APPROVAL_TOKEN"
  }
}
```

The reviewer must return one structured part `{ "data": { "requestId": "<same id>", "decision": "allow" } }` in `result.message` from `ROLE_AGENT` or the sole artifact of a completed `result.task`. There’s no free-text approval, discovery, polling or persistent grant.

For a rejection, set `decision` to `deny` and optionally include `reason` in the same data part:

```json
{
  "data": {
    "requestId": "<same id>",
    "decision": "deny",
    "reason": "Use the local fixture instead of the production service."
  }
}
```

Both remote reviewers use JSON-RPC 2.0 over HTTPS POST, with HTTP allowed only on loopback. Requests have fresh IDs and never follow redirects. Optional `tokenEnv` names an environment variable holding a bearer token. Missing configured credentials block approval.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Every call is blocked after `/reload` | Check `permissions.jsonc` for invalid JSON, duplicate keys, unknown fields or unsupported rules. Correct the file and reload again. |
| The judge never runs | Only `unsure` reaches the judge. Check for a matching `ask`, `allow`, `deny` or guardrail. |
| Pi asks despite a configured judge | Check the provider, credentials, model ID, deadline and classifier confidence. Errors and uncertain verdicts go to final review. |
| Unattended runs stop at approval | Human approval needs a TUI or RPC UI. Configure an ACP or A2A reviewer if no person is available. |

## Codemode and MCP

A `codemode` call and each nested `tools.*` call go through separate permission checks. Allowing the script does not authorize its reads, writes or MCP calls. Match the tool name that Pi registers, such as `mcp__docs__search`. If an adapter exposes only a proxy tool, rules see the proxy name instead.

Calls to `models.classify()` and `models.generateImages()` inside a script are not separate tool calls. Require review of `codemode` itself if those calls matter to your policy. The extension does not handle MCP elicitation (a server asking for additional input during a call).

## Security

This is an agent tool gate, **not a sandbox**. It cannot inspect implicit reads by programs, every file traversed by a directory search, hard-link aliases, races after a path check, custom tool semantics, shell startup scripts or later changes by other extensions. User `!` and `!!` commands, direct extension code and subprocesses don’t pass through agent `tool_call`.

Judges and remote reviewers can receive full tool arguments, including file contents, commands and secrets. The judge and A2A reviewer also receive the working directory. Models can be fooled by prompt injection. Use guardrails for absolute prohibitions and `ask` where the judge must not decide.

Load only trusted extensions, place this gate after hooks that rewrite arguments, and use OS-level isolation to constrain files, processes and network access.

## Remove

For a local install, run `pi remove ./packages/pi-permissions` from the checkout. For an npm install, run:

```sh
pi remove npm:@maxdswain/pi-permissions
```

Restart Pi or run `/reload`. Removing the extension stops enforcement; it doesn’t delete `permissions.jsonc`.

[Source](https://github.com/maxdswain/pi-extensions/tree/main/packages/pi-permissions) · [Changelog](https://github.com/maxdswain/pi-extensions/blob/main/packages/pi-permissions/CHANGELOG.md) · [Report an issue](https://github.com/maxdswain/pi-extensions/issues/new) · [Other Pi extensions](https://github.com/maxdswain/pi-extensions#readme) · [MIT license](https://github.com/maxdswain/pi-extensions/blob/main/LICENSE)
