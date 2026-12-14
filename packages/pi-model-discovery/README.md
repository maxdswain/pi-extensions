# ![pi-model-discovery — Local model catalogs for Pi](https://raw.githubusercontent.com/maxdswain/pi-extensions/main/packages/pi-model-discovery/preview.png)

[![npm version](https://img.shields.io/npm/v/@maxdswain/pi-model-discovery?color=b3a1ff&label=npm)](https://www.npmjs.com/package/@maxdswain/pi-model-discovery) [![Node.js](https://img.shields.io/node/v/@maxdswain/pi-model-discovery)](https://nodejs.org/) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/maxdswain/pi-extensions/blob/main/LICENSE)

Let [Pi](https://pi.dev/) use the limits your self-hosted server actually reports. For example, if you serve a model with a 32,768-token context window, Pi can pick up that limit without you editing the model entry after every server change.

## Install

```sh
pi install npm:@maxdswain/pi-model-discovery
```

Restart Pi or run `/reload`. Discovery runs in the background at session startup and on reload, **not** every time you switch models.

| What you want | Setting | Changes `models.json`? |
| --- | --- | --- |
| Detect capabilities for the active configured model | Default | No |
| Keep a provider’s model list in sync with its server | `"syncModels": true` on that provider | Yes, including removal of stale models |

## Try it without changing your catalog

Already using a custom OpenAI-compatible model? Select it with `/model`, then run `/reload`. The extension looks for the matching model ID and endpoint in your [Pi model configuration](https://docs.pi.dev/latest/models).

For a new local server, start by checking its IDs:

```sh
curl http://127.0.0.1:8000/v1/models
```

If the response contains `{"data":[{"id":"local-chat","max_model_len":32768}]}`, merge this provider into `~/.pi/agent/models.json`. Replace the URL and ID with your server’s values.

```json
{
  "providers": {
    "local": {
      "baseUrl": "http://127.0.0.1:8000/v1",
      "api": "openai-completions",
      "apiKey": "local",
      "models": [{ "id": "local-chat" }]
    }
  }
}
```

Select `local/local-chat` in `/model` and run `/reload`. With the example response, the active model’s `contextWindow` becomes `32768` in memory. The file still contains just the ID in the model entry. Fields the server doesn’t report keep their configured values.

`"local"` is a placeholder for servers that ignore API keys. For authenticated servers, use `"apiKey": "$LOCAL_API_KEY"` and set the variable before starting Pi. Discovery uses Pi’s resolved credentials and headers and does not follow redirects.

## Sync a whole provider

**Back up `models.json` first.** A successful sync treats the server’s catalog as authoritative. It removes managed entries missing from the response without making a backup. Use this only when the endpoint lists all models you want to keep.

Add `syncModels` to the provider, not to an individual model. You can start without a `models` array:

```json
{
  "providers": {
    "local": {
      "baseUrl": "http://127.0.0.1:8000/v1",
      "api": "openai-completions",
      "apiKey": "local",
      "syncModels": true
    }
  }
}
```

Run `/reload`, then open `/model` after discovery finishes. For the sample server, sync writes `{"id":"local-chat","contextWindow":32768}` into the provider’s `models` array.

- Matching IDs keep their order and unrelated settings. New IDs are appended. Entries with their own different endpoint or an unsupported API are left alone.
- An empty, malformed, failed or explicitly paginated catalog is skipped. If the file changes while discovery is running, the extension refuses to overwrite the edit.
- If the selected model disappears, Pi can select another model from that provider when idle. Your saved default is not changed. A manual selection made during discovery takes precedence.

Remove `syncModels` or set it to `false` and run `/reload` to stop future writes. This does not reverse earlier changes.

## What the server can tell Pi

Both `openai-completions` and `openai-responses` providers are supported. Discovery reads the model list, usually `GET /v1/models`. It does not infer capabilities from a model’s name.

| Signal | How Pi uses it |
| --- | --- |
| `max_model_len`, `context_length`, `context_window`, or llama.cpp’s `meta.n_ctx` | Context window |
| `max_output_tokens`, `max_completion_tokens`, or `max_tokens` | Output limit |
| Input modalities, vision flags and image limits | Text or image input and maximum images per request |
| Reasoning flags | Reasoning availability; an explicit negative result turns off thinking for the active model |

When all entries identify the same supported engine, additional checks may run:

- **vLLM:** if image support is unknown, compares `/tokenize` counts with and without a small built-in test image. It does not generate a completion or send your own images.
- **SGLang:** checks `/model_info` for vision and reasoning on the matching base model, not every adapter.
- **vLLM, SGLang and TokenSpeed:** inspect `/openapi.json` for supported chat request fields, such as `max_tokens` versus `max_completion_tokens`. These compatibility settings apply only to `openai-completions`.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Nothing changed after `/model` | Run `/reload` with that model selected. Check that its ID and base URL match the configured entry. |
| “No complete catalog” | Check credentials, the server’s `/models` response and latency. The catalog request has a two-second deadline. |
| A capability is still unknown | An ID-only catalog cannot establish limits or reasoning support. Set missing fields manually in `models.json`. |
| You want to remove the extension | Run `pi remove npm:@maxdswain/pi-model-discovery` and restart Pi. Synced entries remain on disk. |

[Source](https://github.com/maxdswain/pi-extensions/tree/main/packages/pi-model-discovery) · [Changelog](https://github.com/maxdswain/pi-extensions/blob/main/packages/pi-model-discovery/CHANGELOG.md) · [Report an issue](https://github.com/maxdswain/pi-extensions/issues/new) · [Other Pi extensions](https://github.com/maxdswain/pi-extensions#readme)
