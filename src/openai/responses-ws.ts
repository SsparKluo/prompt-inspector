// WebSocket transport for /v1/responses.
// Codex prefers WebSocket for streaming Responses API calls; this handler lets
// the mock server accept the upgrade, capture the request, and emit the same
// response events as the HTTP/SSE path.

import type { WSContext } from "hono/ws";
import { buildResponseEvents, normalizeInput, captureRequest } from "./responses.js";
import type { ResponsesRequest, ResponseInputItem, Tool } from "./types.js";

// Minimal shape of the JSON request Codex sends over the WebSocket.
interface ResponsesWsRequest {
  model?: string;
  input?: unknown;
  instructions?: unknown;
  tools?: unknown[];
  stream?: boolean;
}

function parseRequest(text: string): ResponsesWsRequest | { error: string } {
  try {
    return JSON.parse(text) as ResponsesWsRequest;
  } catch {
    return { error: "invalid JSON body" };
  }
}

export function handleResponsesWebSocket(event: { data: unknown }, ws: WSContext) {
  const text = typeof event.data === "string" ? event.data : "";
  const body = parseRequest(text);
  if ("error" in body) {
    ws.send(JSON.stringify({ type: "error", error: { message: body.error, type: "invalid_request_error" } }));
    ws.close();
    return;
  }

  if (!body.model) {
    ws.send(JSON.stringify({ type: "error", error: { message: "missing required field: model", type: "invalid_request_error" } }));
    ws.close();
    return;
  }
  if (body.input == null) {
    ws.send(JSON.stringify({ type: "error", error: { message: "missing required field: input", type: "invalid_request_error" } }));
    ws.close();
    return;
  }

  const messages = normalizeInput(
    body.input as string | ResponseInputItem[],
    body.instructions as string | ResponseInputItem[] | undefined,
  );
  captureRequest("/v1/responses", {
    model: body.model,
    stream: !!body.stream,
    input: body.input,
    instructions: body.instructions,
    tools: body.tools as Tool[] | undefined,
  } as ResponsesRequest, messages).catch((err) => console.error("[responses-ws] capture error", err));

  const { events } = buildResponseEvents(body.model, messages, body.tools as Tool[] | undefined);
  for (const ev of events) {
    ws.send(JSON.stringify(ev));
  }
  ws.close();
}
