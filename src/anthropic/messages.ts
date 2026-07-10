// /v1/messages — Anthropic Messages API compatible endpoint.
// Supports both non-streaming JSON and streaming SSE.

import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { randomUUID } from "node:crypto";
import type { ChatMessage, ContentPart, Role, Tool, ToolCall } from "../openai/types.js";
import { appendRecord } from "../storage/jsonl.js";
import { buildMockReply, buildMockSummary } from "../analysis/mock.js";
import type {
  AnthropicContentBlock,
  AnthropicMessage,
  AnthropicMessagesRequest,
  AnthropicMessageResponse,
  AnthropicStreamEvent,
  AnthropicSystemContent,
} from "./types.js";

function isTextBlock(block: AnthropicContentBlock): block is { type: "text"; text: string } {
  return typeof block === "object" && block !== null && block.type === "text" && typeof block.text === "string";
}

function extractTextFromContent(content: AnthropicMessage["content"]): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (isTextBlock(block)) return block.text;
      if (typeof block === "object" && block !== null && block.type === "image") return "[image]";
      if (typeof block === "object" && block !== null && block.type === "tool_use") {
        const tool = block as Record<string, unknown>;
        return `[tool_use: ${tool.name ?? "unknown"}]`;
      }
      if (typeof block === "object" && block !== null && block.type === "tool_result") {
        const tool = block as Record<string, unknown>;
        if (typeof tool.content === "string") return tool.content;
        if (Array.isArray(tool.content)) return extractTextFromContent(tool.content as AnthropicContentBlock[]);
      }
      return "";
    })
    .join("");
}

function normalizeSystem(system: AnthropicSystemContent | undefined): ChatMessage[] {
  if (system == null) return [];
  if (typeof system === "string") return [{ role: "system", content: system }];
  if (Array.isArray(system)) {
    return system
      .filter(isTextBlock)
      .map((block) => ({ role: "system", content: block.text }));
  }
  if (isTextBlock(system)) return [{ role: "system", content: system.text }];
  return [];
}

function toolUseToOpenAI(block: AnthropicContentBlock): ToolCall | null {
  const b = block as Record<string, unknown>;
  if (b.type !== "tool_use") return null;
  const id = typeof b.id === "string" ? b.id : `toolu_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
  const name = typeof b.name === "string" ? b.name : "unknown";
  const input = typeof b.input === "object" && b.input !== null ? b.input : {};
  return {
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(input) },
  };
}

function toolResultToOpenAI(block: AnthropicContentBlock): ChatMessage | null {
  const b = block as Record<string, unknown>;
  if (b.type !== "tool_result") return null;
  const callId = typeof b.tool_use_id === "string" ? b.tool_use_id : "";
  let text = "";
  if (typeof b.content === "string") {
    text = b.content;
  } else if (Array.isArray(b.content)) {
    text = extractTextFromContent(b.content as AnthropicContentBlock[]);
  }
  return { role: "tool", tool_call_id: callId, content: text };
}

function normalizeMessage(msg: AnthropicMessage): ChatMessage[] {
  const role: Role = msg.role === "assistant" ? "assistant" : msg.role === "system" ? "system" : "user";

  if (typeof msg.content === "string") {
    return [{ role, content: msg.content }];
  }
  if (!Array.isArray(msg.content)) {
    return [{ role, content: "" }];
  }

  const toolCalls: ToolCall[] = [];
  const toolResults: ChatMessage[] = [];
  const textParts: ContentPart[] = [];

  for (const block of msg.content) {
    if (isTextBlock(block)) {
      textParts.push({ type: "text", text: block.text });
      continue;
    }
    const b = block as Record<string, unknown>;
    if (b.type === "image") {
      const src = typeof b.source === "object" && b.source !== null ? (b.source as Record<string, unknown>) : {};
      const url = typeof src.url === "string" ? src.url : "";
      textParts.push({ type: "image_url", image_url: { url } });
      continue;
    }
    const tc = toolUseToOpenAI(block);
    if (tc) {
      toolCalls.push(tc);
      continue;
    }
    const tr = toolResultToOpenAI(block);
    if (tr) {
      toolResults.push(tr);
    }
  }

  const out: ChatMessage[] = [];
  if (textParts.length > 0 || toolCalls.length > 0) {
    out.push({
      role,
      content: textParts.length > 0 ? textParts : null,
      tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
    });
  }
  out.push(...toolResults);
  return out;
}

function normalizeMessages(
  body: AnthropicMessagesRequest,
): ChatMessage[] {
  const out: ChatMessage[] = [];
  out.push(...normalizeSystem(body.system));
  for (const msg of body.messages ?? []) {
    out.push(...normalizeMessage(msg));
  }
  return out;
}

function summarizeRoles(messages: ChatMessage[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of messages) out[m.role] = (out[m.role] ?? 0) + 1;
  return out;
}

async function captureRequest(
  endpoint: string,
  body: AnthropicMessagesRequest,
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

function mapTools(tools?: AnthropicMessagesRequest["tools"]): Tool[] | undefined {
  if (!tools) return undefined;
  return tools.map((t) => ({
    type: "function" as const,
    function: {
      name: t.name,
      description: t.description,
      parameters: t.input_schema,
    },
  }));
}

function buildMessageResponse(
  body: AnthropicMessagesRequest,
  reply: string,
): AnthropicMessageResponse {
  return {
    id: "msg_" + randomUUID().replace(/-/g, ""),
    type: "message",
    role: "assistant",
    model: body.model,
    content: [{ type: "text", text: reply }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: body.messages
        ? body.messages.reduce((s, m) => s + extractTextFromContent(m.content).length, 0)
        : 0,
      output_tokens: reply.length,
    },
  };
}

export async function handleAnthropicMessages(c: Context): Promise<Response> {
  let body: AnthropicMessagesRequest;
  try {
    body = (await c.req.json()) as AnthropicMessagesRequest;
  } catch {
    return c.json(
      {
        type: "error",
        error: { type: "invalid_request_error", message: "invalid JSON body" },
      },
      400,
    );
  }

  if (!body.model) {
    return c.json(
      {
        type: "error",
        error: { type: "invalid_request_error", message: "missing required field: model" },
      },
      400,
    );
  }
  if (typeof body.max_tokens !== "number") {
    return c.json(
      {
        type: "error",
        error: { type: "invalid_request_error", message: "missing required field: max_tokens" },
      },
      400,
    );
  }
  if (!Array.isArray(body.messages)) {
    return c.json(
      {
        type: "error",
        error: { type: "invalid_request_error", message: "missing required field: messages" },
      },
      400,
    );
  }

  const messages = normalizeMessages(body);
  await captureRequest("/v1/messages", body, messages);

  const summary = buildMockSummary(body.model, messages, { tools: mapTools(body.tools) });
  const reply = buildMockReply(summary);

  if (body.stream) {
    const id = "msg_" + randomUUID().replace(/-/g, "");
    const response = buildMessageResponse(body, reply);
    response.id = id;

    return streamSSE(c, async (stream) => {
      const startEvent: AnthropicStreamEvent = {
        type: "message_start",
        message: {
          id,
          type: "message",
          role: "assistant",
          model: response.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: response.usage.input_tokens,
            output_tokens: 0,
          },
        },
      };
      await stream.writeSSE({ event: "message_start", data: JSON.stringify(startEvent) });

      const blockStart: AnthropicStreamEvent = {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      };
      await stream.writeSSE({ event: "content_block_start", data: JSON.stringify(blockStart) });

      const chunkSize = Math.max(8, Math.ceil(reply.length / 12));
      for (let i = 0; i < reply.length; i += chunkSize) {
        const piece = reply.slice(i, i + chunkSize);
        const deltaEvent: AnthropicStreamEvent = {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: piece },
        };
        await stream.writeSSE({ event: "content_block_delta", data: JSON.stringify(deltaEvent) });
        await stream.sleep(15);
      }

      const blockStop: AnthropicStreamEvent = { type: "content_block_stop", index: 0 };
      await stream.writeSSE({ event: "content_block_stop", data: JSON.stringify(blockStop) });

      const messageDelta: AnthropicStreamEvent = {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: reply.length },
      };
      await stream.writeSSE({ event: "message_delta", data: JSON.stringify(messageDelta) });

      const messageStop: AnthropicStreamEvent = { type: "message_stop" };
      await stream.writeSSE({ event: "message_stop", data: JSON.stringify(messageStop) });
    });
  }

  return c.json(buildMessageResponse(body, reply));
}
