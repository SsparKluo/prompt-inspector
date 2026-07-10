// Structural breakdown of a request's prompt.
// Extracts a human-readable view of:
//   - per-role groups (system / developer / user / assistant / tool)
//   - per-message stats (chars, tokens)
//   - tool definitions, tool_calls, tool results — all token-counted separately
//   - a flattened "concatenated system prompt" preview

import type { ChatMessage, Tool, ToolCall } from "../openai/types.js";
import {
  flattenAllTools,
  flattenFunctionTools,
  normalizeTools,
  type NormalizedTool,
} from "../openai/tools.js";
import { countTokens, type TokenBreakdown, type SegmentTokenInfo } from "./tokens.js";

export type ContentKind =
  | "text"
  | "parts"
  | "empty"
  | "tool_calls"
  | "tool_result";

export interface ToolCallSegment {
  id: string;
  name: string;
  arguments: string;
  args_tokens: number;
}

export interface MessageSegment extends SegmentTokenInfo {
  preview: string;
  content_kind: ContentKind;
  tool_calls?: ToolCallSegment[];
  tool_call_id?: string;
}

export type ToolDefinitionKind = "function" | "namespace" | "builtin";

export interface ToolDefinitionInfo {
  kind: ToolDefinitionKind;
  name: string;
  description: string;
  parameters: string; // JSON-stringified schema or raw config
  description_tokens: number;
  parameters_tokens: number;
  total_tokens: number;
  namespace?: string; // set for functions that live inside a namespace
}

export interface ToolCallInfo {
  id: string;
  name: string;
  arguments: string;
  args_tokens: number;
  message_index: number;
}

export interface ToolResultInfo {
  tool_call_id: string;
  content: string;
  content_tokens: number;
  message_index: number;
  matched_call: boolean;
}

export interface ToolBreakdown {
  definitions: ToolDefinitionInfo[];
  calls: ToolCallInfo[];
  results: ToolResultInfo[];
  stats: {
    definitions_count: number;
    calls_count: number;
    results_count: number;
    definition_total_tokens: number;
    call_total_tokens: number;
    result_total_tokens: number;
    unique_tools_called: string[];
    unlinked_results: number;
  };
}

export interface PromptStructure {
  total_messages: number;
  total_chars: number;
  total_tokens: number;
  by_role: Array<{
    role: string;
    count: number;
    chars: number;
    tokens: number;
    pct_of_total: number;
  }>;
  segments: MessageSegment[];
  system_prompt_preview: string;
  tools: ToolBreakdown;
}

export function extractText(content: ChatMessage["content"]): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part !== "object" || part == null) return "";
      const p = part as Record<string, unknown>;
      if (typeof p.text === "string") return p.text;
      if (typeof p.image_url === "object") return "[image]";
      return "";
    })
    .join("");
}

function toolCallsToText(toolCalls: ToolCall[] | undefined): string {
  if (!toolCalls || toolCalls.length === 0) return "";
  return toolCalls
    .map((tc) => `${tc.function.name}(${tc.function.arguments})`)
    .join("\n");
}

function toolCallsTokens(toolCalls: ToolCall[] | undefined): number {
  if (!toolCalls || toolCalls.length === 0) return 0;
  let total = 0;
  for (const tc of toolCalls) {
    total += countTokens(`${tc.function.name}(${tc.function.arguments})`);
  }
  return total;
}

function previewOf(text: string, max = 160): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= max) return collapsed;
  return collapsed.slice(0, max) + "...";
}

function definitionTokens(name: string, description: string, parametersJson: string): number {
  return countTokens(description) + countTokens(parametersJson) + countTokens(name);
}

function analyzeToolDefinitions(tools: Tool[] | undefined): {
  info: ToolDefinitionInfo[];
  totalTokens: number;
} {
  if (!tools || tools.length === 0) return { info: [], totalTokens: 0 };
  const normalized = normalizeTools(tools as unknown[]);
  const all = flattenAllTools(normalized);

  const info: ToolDefinitionInfo[] = [];
  let total = 0;

  for (const tool of all) {
    if (tool.kind === "function") {
      const fn = tool.function;
      const description = fn.description ?? "";
      const parametersJson = JSON.stringify(fn.parameters ?? {});
      const tot = definitionTokens(fn.name, description, parametersJson);
      info.push({
        kind: "function",
        name: fn.name,
        description,
        parameters: parametersJson,
        description_tokens: countTokens(description),
        parameters_tokens: countTokens(parametersJson),
        total_tokens: tot,
        namespace: tool.namespace,
      });
      total += tot;
      continue;
    }

    if (tool.kind === "namespace") {
      const description = tool.description ?? "";
      const parametersJson = JSON.stringify(tool.tools.map((t) => (t.kind === "function" ? t.function.name : t.type)));
      const tot = definitionTokens(tool.name, description, parametersJson);
      info.push({
        kind: "namespace",
        name: tool.name,
        description,
        parameters: parametersJson,
        description_tokens: countTokens(description),
        parameters_tokens: countTokens(parametersJson),
        total_tokens: tot,
      });
      total += tot;
      continue;
    }

    // Built-in / hosted tool (web_search, file_search, etc.)
    const rawJson = JSON.stringify(tool.raw);
    const tot = definitionTokens(tool.type, "", rawJson);
    info.push({
      kind: "builtin",
      name: tool.type,
      description: "",
      parameters: rawJson,
      description_tokens: 0,
      parameters_tokens: countTokens(rawJson),
      total_tokens: tot,
    });
    total += tot;
  }

  return { info, totalTokens: total };
}

export function analyzeStructure(
  messages: ChatMessage[],
  options?: { tools?: Tool[] },
): PromptStructure {
  const definitions = analyzeToolDefinitions(options?.tools);

  // Pass 1: segments with tool awareness
  const segments: MessageSegment[] = messages.map((msg, index) => {
    const toolCalls = msg.tool_calls;
    const hasToolCalls = !!toolCalls && toolCalls.length > 0;
    const isToolResult = msg.role === "tool";

    let text = "";
    let kind: ContentKind;
    let toolCallsSeg: ToolCallSegment[] | undefined;
    let toolCallId: string | undefined;

    if (hasToolCalls) {
      text = toolCallsToText(toolCalls);
      kind = "tool_calls";
      toolCallsSeg = toolCalls!.map((tc) => ({
        id: tc.id,
        name: tc.function.name,
        arguments: tc.function.arguments,
        args_tokens: countTokens(`${tc.function.name}(${tc.function.arguments})`),
      }));
    } else if (isToolResult) {
      text = extractText(msg.content);
      kind = "tool_result";
      toolCallId = msg.tool_call_id;
    } else {
      text = extractText(msg.content);
      kind =
        text.length === 0
          ? "empty"
          : Array.isArray(msg.content)
            ? "parts"
            : "text";
    }

    const tokens = hasToolCalls
      ? toolCallsTokens(toolCalls)
      : countTokens(text);

    return {
      index,
      role: msg.role,
      chars: text.length,
      tokens,
      text,
      preview: previewOf(text || (hasToolCalls ? "(tool calls)" : "(empty)")),
      content_kind: kind,
      tool_calls: toolCallsSeg,
      tool_call_id: toolCallId,
    };
  });

  const totalChars = segments.reduce((s, x) => s + x.chars, 0);
  let totalTokens = segments.reduce((s, x) => s + x.tokens, 0);
  totalTokens += definitions.totalTokens;

  // Role histogram (tool definitions aren't in messages, so don't bias the role bar)
  const roleMap = new Map<string, { count: number; chars: number; tokens: number }>();
  for (const seg of segments) {
    const cur = roleMap.get(seg.role) ?? { count: 0, chars: 0, tokens: 0 };
    cur.count += 1;
    cur.chars += seg.chars;
    cur.tokens += seg.tokens;
    roleMap.set(seg.role, cur);
  }

  const byRole = Array.from(roleMap.entries())
    .map(([role, v]) => ({
      role,
      ...v,
      pct_of_total: totalTokens > 0 ? (v.tokens / totalTokens) * 100 : 0,
    }))
    .sort((a, b) => b.tokens - a.tokens);

  // Add tool definitions as a "tools" pseudo-role so the role bar and
  // percentages reflect the full prompt cost (messages + tool definitions).
  if (definitions.totalTokens > 0) {
    byRole.push({
      role: "tools",
      count: definitions.info.length,
      chars: 0,
      tokens: definitions.totalTokens,
      pct_of_total: totalTokens > 0 ? (definitions.totalTokens / totalTokens) * 100 : 0,
    });
    byRole.sort((a, b) => b.tokens - a.tokens);
  }

  // System / developer preview
  const sysSegments = segments.filter((s) => s.role === "system" || s.role === "developer");
  const systemPromptPreview = sysSegments
    .map((s) => `[${s.role}] ${previewOf(s.text, 240)}`)
    .join("\n\n");

  // Tool calls / results cross-link
  const callIds = new Set<string>();
  for (const tc of segments) {
    if (tc.tool_calls) {
      for (const c of tc.tool_calls) callIds.add(c.id);
    }
  }

  const callsInfo: ToolCallInfo[] = [];
  for (const seg of segments) {
    if (!seg.tool_calls) continue;
    for (const tc of seg.tool_calls) {
      callsInfo.push({
        id: tc.id,
        name: tc.name,
        arguments: tc.arguments,
        args_tokens: tc.args_tokens,
        message_index: seg.index,
      });
    }
  }

  const resultsInfo: ToolResultInfo[] = [];
  for (const seg of segments) {
    if (seg.content_kind !== "tool_result" || !seg.tool_call_id) continue;
    resultsInfo.push({
      tool_call_id: seg.tool_call_id,
      content: seg.text,
      content_tokens: seg.tokens,
      message_index: seg.index,
      matched_call: callIds.has(seg.tool_call_id),
    });
  }

  const callTotalTokens = callsInfo.reduce((s, c) => s + c.args_tokens, 0);
  const resultTotalTokens = resultsInfo.reduce((s, r) => s + r.content_tokens, 0);

  const uniqueToolsCalled = Array.from(new Set(callsInfo.map((c) => c.name))).sort();
  const unlinkedResults = resultsInfo.filter((r) => !r.matched_call).length;

  return {
    total_messages: messages.length,
    total_chars: totalChars,
    total_tokens: totalTokens,
    by_role: byRole,
    segments,
    system_prompt_preview: systemPromptPreview,
    tools: {
      definitions: definitions.info,
      calls: callsInfo,
      results: resultsInfo,
      stats: {
        definitions_count: definitions.info.length,
        calls_count: callsInfo.length,
        results_count: resultsInfo.length,
        definition_total_tokens: definitions.totalTokens,
        call_total_tokens: callTotalTokens,
        result_total_tokens: resultTotalTokens,
        unique_tools_called: uniqueToolsCalled,
        unlinked_results: unlinkedResults,
      },
    },
  };
}

// Adapt TokenBreakdown output from the segments above so debug API can return a single shape.
export function toTokenBreakdown(
  structure: PromptStructure,
  encoding: "o200k_base" | "cl100k_base" = "o200k_base",
): TokenBreakdown {
  return {
    encoding,
    total: { chars: structure.total_chars, tokens: structure.total_tokens },
    by_role: structure.by_role,
    segments: structure.segments.map((s) => ({
      index: s.index,
      role: s.role,
      chars: s.chars,
      tokens: s.tokens,
      text: s.text,
    })),
  };
}