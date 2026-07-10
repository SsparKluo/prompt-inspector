// Main entry point — wires OpenAI-compatible surface, debug API, and web UI together.

import { serve, upgradeWebSocket } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { WebSocketServer } from "ws";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Hono } from "hono";
import { handleChatCompletions } from "./openai/chat.js";
import { handleResponses } from "./openai/responses.js";
import { handleResponsesWebSocket } from "./openai/responses-ws.js";
import { handleAnthropicMessages } from "./anthropic/messages.js";
import { debugApp } from "./debug/api.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT ?? "8787", 10);
const HOST = process.env.HOST ?? "0.0.0.0";

const app = new Hono();

// Request logging for the debug server.
app.use("*", async (c, next) => {
  const start = Date.now();
  await next();
  const ms = Date.now() - start;
  console.log(`[${new Date().toISOString()}] ${c.req.method} ${c.req.path} -> ${c.res.status} (${ms}ms)`);
});

// --- OpenAI-compatible surface ---
app.post("/v1/chat/completions", handleChatCompletions);
app.post("/v1/responses", handleResponses);
app.get(
  "/v1/responses",
  upgradeWebSocket((_c) => ({
    onMessage: (event, ws) => handleResponsesWebSocket(event, ws),
  })),
);

// --- Anthropic-compatible surface ---
app.post("/v1/messages", handleAnthropicMessages);

// Model ids discovered from the Claude Code v2.1.201 linux binary so the client
// can pick a default model without "model does not exist" errors.
const ANTHROPIC_MODEL_IDS = [
  // Claude 4 family (Claude Code defaults live here)
  "claude-4-opus-20250514",
  "claude-sonnet-4-20250514",
  "claude-sonnet-4-20250514-v1",
  "claude-sonnet-4-5",
  "claude-sonnet-4-5-20250929",
  "claude-sonnet-4-5-20250929-v1",
  "claude-sonnet-4-6",
  "claude-sonnet-4-6-20251114",
  "claude-sonnet-4.6",
  "claude-sonnet-4-0",
  "claude-sonnet-5",
  "claude-opus-4",
  "claude-opus-4-0",
  "claude-opus-4-1",
  "claude-opus-4-1-20250805",
  "claude-opus-4-1-20250805-v1",
  "claude-opus-4-20250514",
  "claude-opus-4-20250514-v1",
  "claude-opus-4-5",
  "claude-opus-4-5-20251101",
  "claude-opus-4-5-20251101-v1",
  "claude-opus-4-6",
  "claude-opus-4-6-20251101",
  "claude-opus-4-6-fast",
  "claude-opus-4-6-v1",
  "claude-opus-4-7",
  "claude-opus-4-7-fast",
  "claude-opus-4-8",
  "claude-haiku-4",
  "claude-haiku-4-5",
  "claude-haiku-4-5-20251001",
  "claude-haiku-4-5-20251001-v1",
  // Claude 3.7 / 3.5 family
  "claude-3-7-sonnet-20250219",
  "claude-3-7-sonnet-20250219-v1",
  "claude-3-7-sonnet-latest",
  "claude-3-5-sonnet-20241022",
  "claude-3-5-sonnet-20241022-v2",
  "claude-3-5-sonnet-20240620",
  "claude-3-5-haiku-20241022",
  "claude-3-5-haiku-20241022-v1",
  "claude-3-5-haiku-latest",
  // Claude 3 family
  "claude-3-opus-20240229",
  "claude-3-sonnet-20240229",
  "claude-3-haiku-20240307",
  // Legacy
  "claude-2.1",
  "claude-2.0",
  "claude-1.3",
  "claude-1.3-100k",
  // Debug fallback
  "mock",
];

// Lightweight models endpoint so clients (and SDKs) that probe /v1/models don't error out.
// Returns Anthropic-format models when the `anthropic-version` header is present.
app.get("/v1/models", (c) => {
  if (c.req.header("anthropic-version")) {
    return c.json({
      data: ANTHROPIC_MODEL_IDS.map((id) => ({
        type: "model" as const,
        id,
        display_name: id,
        created_at: "2024-01-01T00:00:00Z",
      })),
    });
  }

  return c.json({
    object: "list",
    data: [
      { id: "gpt-4o", object: "model", created: 1700000000, owned_by: "debug-provider" },
      { id: "gpt-4o-mini", object: "model", created: 1700000000, owned_by: "debug-provider" },
      { id: "o1", object: "model", created: 1700000000, owned_by: "debug-provider" },
      { id: "o3-mini", object: "model", created: 1700000000, owned_by: "debug-provider" },
      { id: "mock", object: "model", created: 1700000000, owned_by: "debug-provider" },
    ],
  });
});

// Anthropic SDKs (and Claude Code) validate a model by calling GET /v1/models/:id.
app.get("/v1/models/:id", (c) => {
  if (!c.req.header("anthropic-version")) {
    return c.json(
      { error: { message: "Not Found", type: "not_found_error" } },
      404,
    );
  }
  const id = c.req.param("id");
  if (!ANTHROPIC_MODEL_IDS.includes(id)) {
    return c.json(
      {
        type: "error",
        error: {
          type: "not_found_error",
          message: `model: ${id}`,
        },
      },
      404,
    );
  }
  return c.json({
    type: "model",
    id,
    display_name: id,
    created_at: "2024-01-01T00:00:00Z",
  });
});

// --- Debug API ---
app.route("/debug", debugApp);

// --- Web UI ---
// Serve static assets from /public
app.use("/static/*", serveStatic({ root: "./public" }));

// Root — return the single-page UI
app.get("/", async (c) => {
  const html = await readFile(join(__dirname, "..", "public", "index.html"), "utf8");
  return c.html(html);
});

// Health
app.get("/healthz", (c) => c.json({ ok: true }));

// --- Start ---
const banner = `
┌──────────────────────────────────────────────┐
│  debug-provider                              │
│                                              │
│  OpenAI UI:    http://${HOST}:${PORT}/       
│  Debug API:    http://${HOST}:${PORT}/debug  
│  Chat comps:   POST /v1/chat/completions     │
│  Responses:    POST /v1/responses            │
│  Responses WS: GET  /v1/responses            │
│  Messages:     POST /v1/messages             │
│                                              │
│  Point any agent's base_url at this server   │
│  to capture + analyze its prompts.           │
└──────────────────────────────────────────────┘
`;

const wss = new WebSocketServer({ noServer: true });
const server = serve(
  {
    fetch: app.fetch,
    port: PORT,
    hostname: HOST,
    websocket: { server: wss },
  },
  (info) => {
    console.log(banner);
    console.log(`Listening on http://${info.address}:${info.port}`);
  },
);