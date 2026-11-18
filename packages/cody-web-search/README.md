# cody-web-search

Adds `web_search({ query: string })` to Pi. It returns research findings and cited
sources for the agent to interpret, using the OpenAI TypeScript SDK and Pi's
existing Codex login. Authentication is managed through Pi's `/login`; no Codex
CLI or separate API key is needed.

Only the query and research instructions are sent to OpenAI, not conversation
history or local files. Incomplete searches are flagged, and oversized results
are shortened while keeping retained citations intact.

## Configuration

No configuration is required. These defaults can be overridden in
`~/.config/cody/config/config.json`, or under `$XDG_CONFIG_HOME`:

```json
{
  "extensions": {
    "web-search": {
      "provider": "openai-codex",
      "timeoutMs": 90000,
      "maxOutputBytes": 30000,
      "providers": {
        "openai-codex": {
          "model": "gpt-6.1-sol"
        }
      }
    }
  }
}
```

Only `openai-codex` is supported for now. The model must be available in Pi's
Codex catalog and supported by the authenticated account.
