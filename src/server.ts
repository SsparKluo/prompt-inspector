// Main entry point — wires OpenAI-compatible surface, debug API, and web UI together.

import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { Hono } from "hono";
import { handleChatCompletions } from "./openai/chat.js";
import { handleResponses } from "./openai/responses.js";
import { debugApp } from "./debug/api.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT ?? "8787", 10);
const HOST = process.env.HOST ?? "0.0.0.0";

const app = new Hono();

// --- OpenAI-compatible surface ---
app.post("/v1/chat/completions", handleChatCompletions);
app.post("/v1/responses", handleResponses);

// Lightweight models endpoint so clients (and SDKs) that probe /v1/models don't error out.
app.get("/v1/models", (c) =>
  c.json({
    object: "list",
    data: [
      { id: "gpt-4o", object: "model", created: 1700000000, owned_by: "debug-provider" },
      { id: "gpt-4o-mini", object: "model", created: 1700000000, owned_by: "debug-provider" },
      { id: "o1", object: "model", created: 1700000000, owned_by: "debug-provider" },
      { id: "o3-mini", object: "model", created: 1700000000, owned_by: "debug-provider" },
      { id: "mock", object: "model", created: 1700000000, owned_by: "debug-provider" },
    ],
  }),
);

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
│                                              │
│  Point any agent's base_url at this server   │
│  to capture + analyze its prompts.           │
└──────────────────────────────────────────────┘
`;

serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
  console.log(banner);
  console.log(`Listening on http://${info.address}:${info.port}`);
});