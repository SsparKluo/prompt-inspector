// Mock response generation.
// Echoes back a short summary derived from the request so callers see the server is alive
// AND get useful info about what they sent.

import type { ChatMessage, Role, Tool, ToolCall } from "../openai/types.js";
import {
  flattenAllTools,
  flattenFunctionTools,
  normalizeTools,
  type NormalizedTool,
} from "../openai/tools.js";
import { countTokens } from "./tokens.js";

function extractText(content: ChatMessage["content"]): string {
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

function findSystem(messages: ChatMessage[]): string {
  const sysMsgs = messages.filter((m) => m.role === "system" || m.role === "developer");
  if (sysMsgs.length === 0) return "(no system prompt)";
  return sysMsgs.map((m) => extractText(m.content)).join("\n\n---\n\n");
}

function lastUserText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      return extractText(messages[i].content);
    }
  }
  return "";
}

function countCalls(messages: ChatMessage[]): ToolCall[] {
  const out: ToolCall[] = [];
  for (const m of messages) {
    if (m.tool_calls) out.push(...m.tool_calls);
  }
  return out;
}

export interface MockSummary {
  model: string;
  system_preview: string;
  system_tokens: number;
  last_user_preview: string;
  total_messages: number;
  by_role: Record<Role, number>;
  tool_definitions: Tool[];
  tool_calls: ToolCall[];
  tool_results_count: number;
}

export function buildMockSummary(
  model: string,
  messages: ChatMessage[],
  options?: { tools?: Tool[] },
): MockSummary {
  const byRole: Record<string, number> = {};
  for (const m of messages) byRole[m.role] = (byRole[m.role] ?? 0) + 1;

  const system = findSystem(messages);
  const user = lastUserText(messages);
  const sysTokens = countTokens(system);

  const calls = countCalls(messages);
  const results = messages.filter((m) => m.role === "tool").length;

  return {
    model,
    system_preview: system.length > 600 ? system.slice(0, 600) + "..." : system,
    system_tokens: sysTokens,
    last_user_preview: user.length > 200 ? user.slice(0, 200) + "..." : user,
    total_messages: messages.length,
    by_role: byRole as Record<Role, number>,
    tool_definitions: options?.tools ?? [],
    tool_calls: calls,
    tool_results_count: results,
  };
}

export function buildMockReply(summary: MockSummary): string {
  const lines: string[] = [
    "[debug-provider] mock response",
    ``,
    `model: ${summary.model}`,
    `total messages: ${summary.total_messages}`,
    `roles: ${JSON.stringify(summary.by_role)}`,
    `system prompt tokens (o200k_base): ${summary.system_tokens}`,
  ];

  const normalizedTools = normalizeTools(summary.tool_definitions as unknown[]);
  if (normalizedTools.length > 0) {
    const functions = flattenFunctionTools(normalizedTools);
    const all = flattenAllTools(normalizedTools);
    lines.push(``, `--- tools (${all.length}) ---`);
    for (const t of all) {
      if (t.kind === "function") {
        const nsPrefix = t.namespace ? `[${t.namespace}] ` : "";
        lines.push(`  · ${nsPrefix}${t.function.name}`);
      } else if (t.kind === "namespace") {
        lines.push(`  · [namespace] ${t.name} (${t.tools.length} inner)`);
      } else {
        lines.push(`  · [builtin] ${t.type}`);
      }
    }
    if (functions.length !== all.length) {
      lines.push(`  (${functions.length} functions across ${all.length} tool entries)`);
    }
  }

  if (summary.tool_calls.length > 0) {
    lines.push(
      ``,
      `--- tool_calls (${summary.tool_calls.length}) ---`,
      ...summary.tool_calls.map(
        (tc) => `  · ${tc.function.name}(${tc.function.arguments.slice(0, 80)})`,
      ),
    );
  }

  if (summary.tool_results_count > 0) {
    lines.push(``, `tool results returned: ${summary.tool_results_count}`);
  }

  lines.push(
    ``,
    `--- system prompt preview ---`,
    summary.system_preview,
    ``,
    `--- last user message ---`,
    summary.last_user_preview || "(no user message)",
    ``,
    `(this is a debug mock — replace with real upstream or call /debug/requests/:id for full analysis)`,
  );

  return lines.join("\n");
}