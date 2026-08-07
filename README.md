# debug-provider

OpenAI-compatible mock server for inspecting the prompts an agent actually sends.
Pretends to support the Chat Completions API and the Responses API, captures every
incoming request, and surfaces the structure of the prompt in a built-in web UI.

Use it to:

- See exactly what `system` / `developer` / `user` strings an agent constructs before a call.
- Count tokens (o200k_base by default, cl100k_base optional) for each message segment.
- Diff two captured requests to see what changed in the system prompt between runs.
- Inspect multimodal content (text + image parts) without paying for real inference.

The server returns a deterministic mock response and never calls an upstream provider.

## Requirements

- Node.js ≥ 20
- npm

## Install & run

```bash
npm install
npm start          # listens on http://0.0.0.0:8787
PORT=9000 npm start
```

Hot-reload dev mode:

```bash
npm run dev
```

Type-check only:

```bash
npm run typecheck
```

## Endpoints

### OpenAI-compatible

| Method | Path                    | Notes                                              |
| ------ | ----------------------- | -------------------------------------------------- |
| POST   | `/v1/chat/completions`  | Streaming (SSE) and non-streaming both supported   |
| POST   | `/v1/responses`         | Responses API; `input` may be string or item list  |
| GET    | `/v1/models`            | Stub list so SDK probes do not error               |

### Anthropic-compatible

| Method | Path             | Notes                                              |
| ------ | ---------------- | -------------------------------------------------- |
| POST   | `/v1/messages`   | Messages API; streaming (SSE) and non-streaming    |
| GET    | `/v1/models`     | Returns Anthropic-format models when the request   |
|        |                  | includes an `anthropic-version` header             |

All OpenAI endpoints validate the request body and return OpenAI-style error envelopes:

```json
{ "error": { "message": "missing required field: model", "type": "invalid_request_error" } }
```

Anthropic endpoints return Anthropic-style error envelopes:

```json
{ "type": "error", "error": { "type": "invalid_request_error", "message": "missing required field: model" } }
```

### Debug

| Method | Path                                  | Notes                                  |
| ------ | ------------------------------------- | -------------------------------------- |
| GET    | `/debug/requests`                     | List captured requests (newest first)  |
| GET    | `/debug/requests/:id`                 | Full record including raw body         |
| GET    | `/debug/requests/:id/analysis`        | Token + structural breakdown           |
| GET    | `/debug/diff?a=:id1&b=:id2`           | System prompt diff between two ids     |
| GET    | `/debug/stats`                        | Aggregate counts by endpoint / model   |
| POST   | `/debug/clear`                        | Wipe the JSONL store                   |

### UI

| Method | Path | Notes                              |
| ------ | ---- | ---------------------------------- |
| GET    | `/`  | Single-file web UI (no build step) |

## Captured data shape

Each captured request is appended as a JSON object to `data/requests.jsonl`:

```jsonc
{
  "id": "uuid",
  "timestamp": "2026-07-04T11:00:54.123Z",
  "endpoint": "/v1/chat/completions",
  "method": "POST",
  "model": "gpt-4o",
  "stream": false,
  "raw_body": { /* the original request body */ },
  "messages": [
    { "role": "system", "content": "..." },
    { "role": "user", "content": "..." }
  ],
  "analysis_summary": {
    "total_messages": 3,
    "by_role": { "system": 1, "developer": 1, "user": 1 }
  }
}
```

The file is append-only; rotate or archive it manually. The default location can be
overridden by editing `src/storage/jsonl.ts` (`DEFAULT_PATH`).

## Web UI

`http://localhost:8787/`

- **Requests** tab — list with endpoint, model, role histogram. Click any row to see the
  per-message breakdown, token distribution bar, and full raw JSON.
- **Diff** tab — pick two requests and view line + word level diff of their system
  prompts, plus a per-role delta table.
- Auto-refreshes every 5 seconds. Use the **Clear all** button to wipe the store, or
  click **Select** in the top bar to enter multi-select mode for bulk delete (rows
  get checkboxes, a bottom action bar offers *Select all* / *Delete (N)* with the
  same two-step inline confirm as the per-record Delete button).

## Pointing an agent at the server

Anywhere an agent accepts an OpenAI-compatible `base_url`, point it at:

```
http://localhost:8787/v1
```

The agent will see our `/v1/models` response and call `/v1/chat/completions` (or
`/v1/responses`) as usual. The mock response is short and clearly marked
`[debug-provider] mock response` so it is obvious when the agent is talking to this
server instead of the real API.

### Example with the OpenAI SDK

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:8787/v1",
    api_key="not-used",          # mock does not validate the key
)

resp = client.chat.completions.create(
    model="gpt-4o",
    messages=[
        {"role": "system", "content": "You are a senior backend engineer."},
        {"role": "user", "content": "Explain connection pooling."},
    ],
)
print(resp.choices[0].message.content)
```

### Example with the Anthropic SDK

```python
from anthropic import Anthropic

client = Anthropic(
    base_url="http://localhost:8787",
    api_key="not-used",          # mock does not validate the key
)

resp = client.messages.create(
    model="claude-3-5-sonnet-20241022",
    max_tokens=1024,
    messages=[
        {"role": "user", "content": "Explain connection pooling."},
    ],
)
print(resp.content[0].text)
```

Then open `http://localhost:8787/` to see the captured request.

## opencode integration

This project ships an `opencode.jsonc` that registers the mock as a custom provider.
Inside a workspace that includes this directory (or one that uses `references` to
pull it in), you can select models like:

```
debug/gpt-4o
debug/gpt-4o-mini
debug/o3-mini
```

The model id sent in the request body is whatever you select, so the capture UI
will show the model name you typed. Adjust the `models` block in `opencode.jsonc`
to register additional ids — they will all be accepted by the mock.

## Layout

```
src/
├── server.ts                  Hono bootstrap
├── openai/
│   ├── types.ts               Chat + Responses types
│   ├── chat.ts                /v1/chat/completions handler
│   └── responses.ts           /v1/responses handler
├── anthropic/
│   ├── types.ts               Messages API types
│   └── messages.ts            /v1/messages handler
├── analysis/
│   ├── tokens.ts              gpt-tokenizer wrappers
│   ├── structure.ts           Per-message breakdown
│   ├── structure-adapter.ts   Shared extractText re-export
│   ├── diff.ts                Line + word level diff
│   └── mock.ts                Mock response builder
├── storage/
│   └── jsonl.ts               Append-only capture store
└── debug/
    └── api.ts                 Debug REST endpoints
public/
└── index.html                 Web UI (single file, no build)
data/
└── requests.jsonl              Captured requests (gitignored)
```

## Docker test environment

A `Dockerfile` and `docker-compose.yml` are included for testing multiple agents against
this server without installing them on the host.

```bash
# Build and start the container (server runs on port 8787)
docker compose up -d

# Open an interactive shell inside the container
docker compose exec -it debug-test bash

# Inside the container you can run any of the pre-installed agents:
opencode              # v1 stable — uses /app/opencode.jsonc
opencode2             # v2 beta (https://v2.opencode.ai/) — reads the same config
pi                    # uses ~/.pi/agent/models.json copied from .pi/agent/models.json
claude                # uses /app/.claude/settings.json
codex                 # uses ~/.codex/config.toml written by entrypoint.sh
```

The container mounts the project directory at `/app`, so code changes on the host are
reflected immediately. Native `node_modules` come from the image, not the host mount.

## Limitations

- The mock response is static — it does not actually answer the prompt. Anything that
  parses the response JSON shape will work; anything that needs a real answer will not.
- Token counts use the BPE tables from `gpt-tokenizer`. They are accurate to within the
  usual few-percent variance you would see against tiktoken, but are not a guaranteed
  match for OpenAI's or Anthropic's server-side tokenizer.
- There is no auth. Bind only to localhost unless you are behind something that
  authenticates for you.