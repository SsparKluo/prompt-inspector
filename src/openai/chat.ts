// /v1/chat/completions — OpenAI Chat Completions compatible endpoint.
// Supports both non-streaming JSON and streaming SSE.

import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { randomUUID } from "node:crypto";
import type {
  ChatCompletionChunk,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatMessage,
  ContentPart,
} from "./types.js";
import { appendRecord } from "../storage/jsonl.js";
import { buildMockReply, buildMockSummary } from "../analysis/mock.js";

// Env-gated tool-call mode for end-to-end testing of tool execution against
// this mock. Set MOCK_TOOL_CALL to a JSON object { name, arguments } and the
// first request of a turn (one without prior `tool` result messages) will be
// answered with that single tool_call instead of the text reply. Subsequent
// requests fall through to the normal mock reply. This lets us verify that an
// agent's tool actually runs (and that arg-name translation works).
interface ForcedToolCall {
  name: string;
  arguments: Record<string, unknown>;
}
function parseForcedToolCall(): ForcedToolCall | null {
  const raw = process.env.MOCK_TOOL_CALL;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.name === "string") {
      return { name: parsed.name, arguments: parsed.arguments ?? {} };
    }
  } catch {
    // ignore malformed value
  }
  return null;
}
function hasToolResult(messages: ChatMessage[]): boolean {
  return messages.some((m) => m.role === "tool");
}

function extractText(content: ChatMessage["content"]): string {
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

function summarizeRoles(messages: ChatMessage[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of messages) out[m.role] = (out[m.role] ?? 0) + 1;
  return out;
}

async function captureRequest(
  endpoint: string,
  body: ChatCompletionRequest,
): Promise<void> {
  const record = {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    endpoint,
    method: "POST",
    model: body.model,
    stream: !!body.stream,
    raw_body: body,
    messages: body.messages ?? [],
    analysis_summary: {
      total_messages: (body.messages ?? []).length,
      by_role: summarizeRoles(body.messages ?? []),
    },
  };
  await appendRecord(record);
}

function buildChatResponse(
  body: ChatCompletionRequest,
  reply: string,
): ChatCompletionResponse {
  return {
    id: "chatcmpl-" + randomUUID(),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: body.model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: reply },
        finish_reason: "stop",
        logprobs: null,
      },
    ],
    usage: {
      prompt_tokens: body.messages
        ? body.messages.reduce((s, m) => s + extractText(m.content).length, 0)
        : 0,
      completion_tokens: reply.length,
      total_tokens: 0,
    },
  };
}

function buildToolCallResponse(body: ChatCompletionRequest, call: ForcedToolCall): ChatCompletionResponse {
  const callId = "call_" + randomUUID();
  return {
    id: "chatcmpl-" + randomUUID(),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: body.model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: callId,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.arguments) },
            },
          ],
        },
        finish_reason: "tool_calls",
        logprobs: null,
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

function buildChatChunk(
  body: ChatCompletionRequest,
  id: string,
  delta: string | null,
  finishReason: string | null,
): ChatCompletionChunk {
  return {
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: body.model,
    choices: [
      {
        index: 0,
        delta: delta == null ? {} : { content: delta },
        finish_reason: finishReason,
      },
    ],
  };
}

export async function handleChatCompletions(c: Context): Promise<Response> {
  let body: ChatCompletionRequest;
  try {
    body = (await c.req.json()) as ChatCompletionRequest;
  } catch {
    return c.json({ error: { message: "invalid JSON body", type: "invalid_request_error" } }, 400);
  }

  if (!body.model) {
    return c.json(
      { error: { message: "missing required field: model", type: "invalid_request_error" } },
      400,
    );
  }
  if (!Array.isArray(body.messages)) {
    return c.json(
      { error: { message: "missing required field: messages", type: "invalid_request_error" } },
      400,
    );
  }

  await captureRequest("/v1/chat/completions", body);

  const forcedToolCall = parseForcedToolCall();
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
  const useToolCall = forcedToolCall && hasTools && !hasToolResult(body.messages);

  if (useToolCall && forcedToolCall) {
    if (body.stream) {
      const id = "chatcmpl-" + randomUUID();
      const callId = "call_" + randomUUID();
      return streamSSE(c, async (stream) => {
        // role delta
        await stream.writeSSE({ data: JSON.stringify(buildChatChunk(body, id, null, null)) });
        // tool_call delta (full call in one chunk)
        await stream.writeSSE({
          data: JSON.stringify({
            id,
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: body.model,
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: callId,
                      type: "function",
                      function: {
                        name: forcedToolCall.name,
                        arguments: JSON.stringify(forcedToolCall.arguments),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          }),
        });
        // final chunk
        await stream.writeSSE({
          data: JSON.stringify(buildChatChunk(body, id, "", "tool_calls")),
        });
        await stream.writeSSE({ data: "[DONE]" });
      });
    }
    return c.json(buildToolCallResponse(body, forcedToolCall));
  }

  const summary = buildMockSummary(body.model, body.messages, { tools: body.tools });
  const reply = buildMockReply(summary);

  if (body.stream) {
    const id = "chatcmpl-" + randomUUID();
    return streamSSE(c, async (stream) => {
      // role chunk
      await stream.writeSSE({
        data: JSON.stringify(buildChatChunk(body, id, null, null)),
      });
      // stream the reply in ~10 chunks
      const chunkSize = Math.max(8, Math.ceil(reply.length / 12));
      for (let i = 0; i < reply.length; i += chunkSize) {
        const piece = reply.slice(i, i + chunkSize);
        await stream.writeSSE({
          data: JSON.stringify(buildChatChunk(body, id, piece, null)),
        });
        await stream.sleep(15);
      }
      // final chunk with finish_reason
      await stream.writeSSE({
        data: JSON.stringify(buildChatChunk(body, id, "", "stop")),
      });
      await stream.writeSSE({ data: "[DONE]" });
    });
  }

  const response = buildChatResponse(body, reply);
  response.usage.total_tokens = response.usage.prompt_tokens + response.usage.completion_tokens;
  return c.json(response);
}