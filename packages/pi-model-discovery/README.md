# @maxdswain/pi-model-discovery

Detects context and output limits, image input, and reasoning support for self-hosted OpenAI-compatible models. Checks run in the background on startup and `/reload`, never on model switches.

By default, Pi checks only the active model and leaves `models.json` unchanged.

## Install

```sh
pi install npm:@maxdswain/pi-model-discovery
```

## Sync all models from a provider

Add `"syncModels": true` in `~/.pi/agent/models.json`:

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

Use `"$LOCAL_API_KEY"` instead of `"local"` if authentication is required. Run `/reload`, then open `/model`.

Sync adds new models, updates reported capabilities, and **removes stale entries for that endpoint without a backup**. Empty or failed responses leave the file unchanged.
