// /v1/responses — OpenAI Responses API compatible endpoint.
// Accepts both `input: string` and `input: Item[]`. Also accepts `instructions`.

import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { randomUUID } from "node:crypto";
import type {
  ChatMessage,
  ContentPart,
  ResponseInputItem,
  ResponsesRequest,
  ResponsesResponse,
} from "./types.js";
import { appendRecord } from "../storage/jsonl.js";
import { buildMockReply, buildMockSummary } from "../analysis/mock.js";

function extractText(content: unknown): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as ContentPart[])
    .map((p) => {
      const obj = p as Record<string, unknown>;
      if (typeof obj.text === "string") return obj.text;
      if (typeof obj.image_url === "object") return "[image]";
      return "";
    })
    .join("");
}

export function normalizeInput(
  input: string | ResponseInputItem[],
  instructions?: string | ResponseInputItem[],
): ChatMessage[] {
  const out: ChatMessage[] = [];

  if (typeof instructions === "string") {
    out.push({ role: "system", content: instructions });
  } else if (Array.isArray(instructions)) {
    for (const it of instructions) {
      out.push(...normalizeItem(it, "system"));
    }
  }

  if (typeof input === "string") {
    out.push({ role: "user", content: input });
    return out;
  }
  if (Array.isArray(input)) {
    for (const it of input) {
      out.push(...normalizeItem(it, "user"));
    }
  }
  return out;
}

// Convert a Responses API item into ChatMessage(s) the rest of the pipeline understands.
// Handles:
//   - { type: "message", role, content }                  → standard chat message
//   - { type: "function_call", call_id| id, name, arguments } → assistant message with tool_calls
//   - { type: "function_call_output", call_id, output }   → tool role message
//   - anything else                                        → user-role text fallback
function normalizeItem(item: ResponseInputItem, defaultRole: ChatMessage["role"]): ChatMessage[] {
  const it = item as Record<string, unknown>;
  const type = typeof it.type === "string" ? it.type : undefined;

  if (type === "function_call") {
    const id =
      (typeof it.call_id === "string" && it.call_id) ||
      (typeof it.id === "string" && it.id) ||
      `call_${Math.random().toString(36).slice(2, 10)}`;
    const name = typeof it.name === "string" ? it.name : "unknown";
    const args = typeof it.arguments === "string" ? it.arguments : JSON.stringify(it.arguments ?? {});
    return [
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id, type: "function", function: { name, arguments: args } },
        ],
      },
    ];
  }

  if (type === "function_call_output") {
    const callId = typeof it.call_id === "string" ? it.call_id : "";
    const output = typeof it.output === "string" ? it.output : JSON.stringify(it.output ?? "");
    return [{ role: "tool", tool_call_id: callId, content: output }];
  }

  // Default: regular message
  const role = (it.role as ChatMessage["role"]) ?? defaultRole;
  return [{ role, content: (it.content ?? "") as ChatMessage["content"] }];
}

function summarizeRoles(messages: ChatMessage[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of messages) out[m.role] = (out[m.role] ?? 0) + 1;
  return out;
}

export async function captureRequest(
  endpoint: string,
  body: ResponsesRequest,
  messages: ChatMessage[],
): Promise<void> {
  const record = {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    endpoint,
    method: "POST",
    model: body.model,
    stream: !!body.stream,
    raw_body: body,
    messages,
    analysis_summary: {
      total_messages: messages.length,
      by_role: summarizeRoles(messages),
    },
  };
  await appendRecord(record);
}

function buildResponsesResponse(
  body: ResponsesRequest,
  reply: string,
): ResponsesResponse {
  return {
    id: "resp_" + randomUUID().replace(/-/g, ""),
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    model: body.model,
    status: "completed",
    output: [
      {
        type: "message",
        id: "msg_" + randomUUID().replace(/-/g, ""),
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: reply }],
      },
    ],
    usage: {
      input_tokens: 0,
      output_tokens: reply.length,
      total_tokens: reply.length,
    },
  };
}

// Shared response events used by both HTTP/SSE and WebSocket transports.
export type ResponseStreamEvent = Record<string, unknown>;

export function buildResponseEvents(
  model: string,
  messages: ChatMessage[],
  tools?: ResponsesRequest["tools"],
): { id: string; messageId: string; reply: string; events: ResponseStreamEvent[] } {
  const id = "resp_" + randomUUID().replace(/-/g, "");
  const messageId = "msg_" + randomUUID().replace(/-/g, "");
  const summary = buildMockSummary(model, messages, { tools });
  const reply = buildMockReply(summary);

  const events: ResponseStreamEvent[] = [
    {
      type: "response.created",
      response: { id, object: "response", status: "in_progress" },
    },
    {
      type: "response.output_item.done",
      item: {
        type: "message",
        id: messageId,
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: reply }],
      },
    },
    {
      type: "response.completed",
      response: {
        id,
        object: "response",
        status: "completed",
        output: [
          {
            type: "message",
            id: messageId,
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: reply }],
          },
        ],
      },
    },
  ];

  return { id, messageId, reply, events };
}

export async function handleResponses(c: Context): Promise<Response> {
  let body: ResponsesRequest;
  try {
    body = (await c.req.json()) as ResponsesRequest;
  } catch {
    return c.json({ error: { message: "invalid JSON body", type: "invalid_request_error" } }, 400);
  }

  if (!body.model) {
    return c.json(
      { error: { message: "missing required field: model", type: "invalid_request_error" } },
      400,
    );
  }
  if (body.input == null) {
    return c.json(
      { error: { message: "missing required field: input", type: "invalid_request_error" } },
      400,
    );
  }

  const messages = normalizeInput(body.input, body.instructions);
  await captureRequest("/v1/responses", body, messages);

  if (body.stream) {
    const { events } = buildResponseEvents(body.model, messages, body.tools);
    return streamSSE(c, async (stream) => {
      for (const event of events) {
        await stream.writeSSE({
          event: event.type as string,
          data: JSON.stringify(event),
        });
      }
      await stream.writeSSE({ data: "[DONE]" });
    });
  }

  const summary = buildMockSummary(body.model, messages, { tools: body.tools });
  const reply = buildMockReply(summary);
  return c.json(buildResponsesResponse(body, reply));
}