// Diff between two captured requests.
// Compares the full "prompt surface" — system prompts, tool definitions,
// tool calls, and tool results — using line and word level diffs.

import type { Change } from "./diff-engine.js";
import { lineDiff, wordStatsFromLineDiff } from "./diff-engine.js";
import type { ChatMessage, Tool } from "../openai/types.js";
import { extractText } from "./structure-adapter.js";

export interface SegmentDiff {
  role: string;
  added: number;
  removed: number;
  changed: boolean;
}

export interface ToolEntry {
  name: string;
  description: string;
  parameters: string;
}

export interface ToolDiff {
  added: ToolEntry[];
  removed: ToolEntry[];
  modified: Array<{ name: string; description_before: string; description_after: string; parameters_before: string; parameters_after: string }>;
  unchanged_count: number;
}

export interface SectionDiff {
  label: string;
  text_a: string;
  text_b: string;
  line_changes: Change[];
  stats: {
    lines_added: number;
    lines_removed: number;
    words_added: number;
    words_removed: number;
  };
}

export interface PromptDiffResult {
  a_id: string;
  b_id: string;
  system_text_a: string;
  system_text_b: string;
  tools_text_a: string;
  tools_text_b: string;
  prompt_text_a: string;
  prompt_text_b: string;
  line_changes: Change[];
  segments: SegmentDiff[];
  tool_diff: ToolDiff;
  sections: SectionDiff[];
  stats: {
    lines_added: number;
    lines_removed: number;
    words_added: number;
    words_removed: number;
  };
}

function collectSystemText(messages: ChatMessage[]): string {
  return messages
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => extractText(m.content))
    .join("\n\n---\n\n");
}

function collectCallsText(messages: ChatMessage[]): string {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.tool_calls) {
      for (const tc of m.tool_calls) {
        lines.push(`tool_call: ${tc.function.name}(${tc.function.arguments})`);
      }
    }
  }
  return lines.join("\n");
}

function collectResultsText(messages: ChatMessage[]): string {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.role === "tool") {
      const text = extractText(m.content);
      lines.push(`tool_result (${m.tool_call_id || "?"}): ${text}`);
    }
  }
  return lines.join("\n");
}

function normalizeTool(raw: unknown): Tool | null {
  if (raw == null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const fn = r.function as Record<string, unknown> | undefined;
  if (!fn || typeof fn.name !== "string") return null;
  return {
    type: "function",
    function: {
      name: fn.name,
      description: typeof fn.description === "string" ? fn.description : "",
      parameters: fn.parameters ?? {},
      strict: typeof fn.strict === "boolean" ? fn.strict : undefined,
    },
  };
}

function collectToolsText(tools: Tool[] | undefined): string {
  if (!tools || tools.length === 0) return "";
  return tools
    .map((raw) => {
      const t = normalizeTool(raw);
      if (!t) return "";
      const fn = t.function;
      const paramsIndented = JSON.stringify(fn.parameters ?? {}, null, 2)
        .split("\n")
        .map((l, i) => (i === 0 ? l : "  " + l))
        .join("\n");
      return `tool: ${fn.name}\n  description: ${fn.description || ""}\n  parameters: ${paramsIndented}`;
    })
    .filter(Boolean)
    .join("\n\n");
}

function toolEntries(tools: Tool[] | undefined): ToolEntry[] {
  if (!tools) return [];
  return tools
    .map((raw) => {
      const t = normalizeTool(raw);
      if (!t) return null;
      return {
        name: t.function.name,
        description: t.function.description ?? "",
        parameters: JSON.stringify(t.function.parameters ?? {}, null, 2),
      };
    })
    .filter((x): x is ToolEntry => x !== null);
}

function diffTools(aTools: ToolEntry[], bTools: ToolEntry[]): ToolDiff {
  const aMap = new Map(aTools.map((t) => [t.name, t]));
  const bMap = new Map(bTools.map((t) => [t.name, t]));
  const added: ToolEntry[] = [];
  const removed: ToolEntry[] = [];
  const modified: ToolDiff["modified"] = [];
  let unchanged = 0;

  for (const [name, t] of bMap) {
    if (!aMap.has(name)) added.push(t);
    else {
      const before = aMap.get(name)!;
      if (before.description !== t.description || before.parameters !== t.parameters) {
        modified.push({
          name,
          description_before: before.description,
          description_after: t.description,
          parameters_before: before.parameters,
          parameters_after: t.parameters,
        });
      } else {
        unchanged++;
      }
    }
  }
  for (const [name, t] of aMap) {
    if (!bMap.has(name)) removed.push(t);
  }
  return { added, removed, modified, unchanged_count: unchanged };
}

function roleCounts(messages: ChatMessage[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const msg of messages) {
    m.set(msg.role, (m.get(msg.role) ?? 0) + 1);
  }
  return m;
}

function lineStatsOf(changes: Change[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const c of changes) {
    const lineCount = c.value.split("\n").length - 1 || 1;
    if (c.added) added += lineCount;
    else if (c.removed) removed += lineCount;
  }
  return { added, removed };
}

function wordStatsOf(changes: Change[]): { added: number; removed: number } {
  return wordStatsFromLineDiff(changes);
}

export function diffPrompts(
  a: { id: string; messages: ChatMessage[]; tools?: Tool[] },
  b: { id: string; messages: ChatMessage[]; tools?: Tool[] },
): PromptDiffResult {
  const systemA = collectSystemText(a.messages);
  const systemB = collectSystemText(b.messages);
  const toolsA = collectToolsText(a.tools);
  const toolsB = collectToolsText(b.tools);
  const callsA = collectCallsText(a.messages);
  const callsB = collectCallsText(b.messages);
  const resultsA = collectResultsText(a.messages);
  const resultsB = collectResultsText(b.messages);

  // Compose a single text stream per side so the line diff covers all sections.
  const compose = (sys: string, tls: string, calls: string, results: string): string => {
    const out: string[] = [];
    if (sys) out.push(`[system]\n${sys}`);
    if (tls) out.push(`[tools]\n${tls}`);
    if (calls) out.push(`[calls]\n${calls}`);
    if (results) out.push(`[results]\n${results}`);
    return out.join("\n\n");
  };

  const textA = compose(systemA, toolsA, callsA, resultsA);
  const textB = compose(systemB, toolsB, callsB, resultsB);

  const lineChanges = lineDiff(textA, textB);

  const lineStats = lineStatsOf(lineChanges);
  const wordStats = wordStatsOf(lineChanges);

  const rolesA = roleCounts(a.messages);
  const rolesB = roleCounts(b.messages);
  const allRoles = new Set([...rolesA.keys(), ...rolesB.keys()]);

  const segments: SegmentDiff[] = [];
  for (const role of allRoles) {
    const av = rolesA.get(role) ?? 0;
    const bv = rolesB.get(role) ?? 0;
    segments.push({
      role,
      added: Math.max(0, bv - av),
      removed: Math.max(0, av - bv),
      changed: av !== bv,
    });
  }

  // Add a synthetic "tool_defs" segment based on the tool diff.
  const aToolsCount = (a.tools ?? []).length;
  const bToolsCount = (b.tools ?? []).length;
  segments.push({
    role: "tool_defs",
    added: Math.max(0, bToolsCount - aToolsCount),
    removed: Math.max(0, aToolsCount - bToolsCount),
    changed: aToolsCount !== bToolsCount,
  });

  segments.sort((x, y) => y.added + y.removed - (x.added + x.removed));

  const toolDiff = diffTools(toolEntries(a.tools), toolEntries(b.tools));

  // Per-section diffs so the UI can render each part as its own collapsible card.
  const buildSection = (label: string, ta: string, tb: string): SectionDiff => {
    const lc = lineDiff(ta, tb);
    const ls = lineStatsOf(lc);
    const ws = wordStatsOf(lc); // cheap: derive from line changes, no Myers word diff
    return {
      label,
      text_a: ta,
      text_b: tb,
      line_changes: lc,
      stats: {
        lines_added: ls.added,
        lines_removed: ls.removed,
        words_added: ws.added,
        words_removed: ws.removed,
      },
    };
  };

  const sections: SectionDiff[] = [
    buildSection("system", systemA, systemB),
    buildSection("tools", toolsA, toolsB),
    buildSection("calls", callsA, callsB),
    buildSection("results", resultsA, resultsB),
  ];

  return {
    a_id: a.id,
    b_id: b.id,
    system_text_a: systemA,
    system_text_b: systemB,
    tools_text_a: toolsA,
    tools_text_b: toolsB,
    prompt_text_a: textA,
    prompt_text_b: textB,
    line_changes: lineChanges,
    segments,
    tool_diff: toolDiff,
    sections,
    stats: {
      lines_added: lineStats.added,
      lines_removed: lineStats.removed,
      words_added: wordStats.added,
      words_removed: wordStats.removed,
    },
  };
}