// Tool normalization.
// OpenAI-compatible requests can declare tools in several shapes:
//   - Chat Completions nested: { type: "function", function: { name, description, parameters } }
//   - Responses flat function: { type: "function", name, description, parameters, strict }
//   - Responses namespace:   { type: "namespace", name, description, tools: [...] }
//   - Responses built-in:    { type: "web_search" | "file_search" | ... }
//
// This module collapses all of those into a single normalized tree so the
// analysis pipeline can count tokens, diff tools, and render them uniformly.

import type {
  BuiltinTool,
  FlatFunctionTool,
  NestedFunctionTool,
  NamespaceTool,
  Tool,
  ToolFunctionDef,
} from "./types.js";

export interface NormalizedFunctionTool {
  kind: "function";
  type: "function";
  namespace?: string;
  namespaceDescription?: string;
  function: ToolFunctionDef;
}

export interface NormalizedNamespaceTool {
  kind: "namespace";
  type: "namespace";
  name: string;
  description?: string;
  tools: NormalizedTool[];
}

export interface NormalizedBuiltinTool {
  kind: "builtin";
  type: string;
  raw: Record<string, unknown>;
}

export type NormalizedTool =
  | NormalizedFunctionTool
  | NormalizedNamespaceTool
  | NormalizedBuiltinTool;

export interface NamespaceContext {
  name: string;
  description?: string;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

export function normalizeTool(
  raw: unknown,
  namespaceContext?: NamespaceContext,
): NormalizedTool | null {
  if (!isRecord(raw)) return null;

  const type = typeof raw.type === "string" ? raw.type : undefined;

  // Chat Completions nested function: { type: "function", function: { name, ... } }
  const nestedFn = raw.function;
  if (type === "function" && isRecord(nestedFn)) {
    if (typeof nestedFn.name !== "string") return null;
    return {
      kind: "function",
      type: "function",
      namespace: namespaceContext?.name,
      namespaceDescription: namespaceContext?.description,
      function: {
        name: nestedFn.name,
        description: typeof nestedFn.description === "string" ? nestedFn.description : undefined,
        parameters: nestedFn.parameters,
        strict: typeof nestedFn.strict === "boolean" ? nestedFn.strict : undefined,
      },
    };
  }

  // Responses flat function: { type: "function", name, description, parameters, strict }
  if (type === "function" && typeof raw.name === "string") {
    return {
      kind: "function",
      type: "function",
      namespace: namespaceContext?.name,
      namespaceDescription: namespaceContext?.description,
      function: {
        name: raw.name,
        description: typeof raw.description === "string" ? raw.description : undefined,
        parameters: raw.parameters ?? raw.input_schema,
        strict: typeof raw.strict === "boolean" ? raw.strict : undefined,
      },
    };
  }

  // Namespace: { type: "namespace", name, description, tools: [...] }
  if (type === "namespace" && typeof raw.name === "string") {
    const description = typeof raw.description === "string" ? raw.description : undefined;
    const childNs: NamespaceContext = { name: raw.name, description };
    const inner: NormalizedTool[] = [];
    if (Array.isArray(raw.tools)) {
      for (const child of raw.tools) {
        const n = normalizeTool(child, childNs);
        if (n) inner.push(n);
      }
    }
    return {
      kind: "namespace",
      type: "namespace",
      name: raw.name,
      description,
      tools: inner,
    };
  }

  // Built-in / hosted tools: web_search, file_search, code_interpreter, etc.
  if (type && type !== "function" && type !== "namespace") {
    return {
      kind: "builtin",
      type,
      raw: { ...raw },
    };
  }

  // Fallback: if there's a bare `name` but no recognized type, treat it as a
  // flat function definition (some clients omit `type`).
  if (typeof raw.name === "string") {
    return {
      kind: "function",
      type: "function",
      namespace: namespaceContext?.name,
      namespaceDescription: namespaceContext?.description,
      function: {
        name: raw.name,
        description: typeof raw.description === "string" ? raw.description : undefined,
        parameters: raw.parameters ?? raw.input_schema,
        strict: typeof raw.strict === "boolean" ? raw.strict : undefined,
      },
    };
  }

  return null;
}

export function normalizeTools(tools: unknown[]): NormalizedTool[] {
  const out: NormalizedTool[] = [];
  for (const t of tools) {
    const n = normalizeTool(t);
    if (n) out.push(n);
  }
  return out;
}

/**
 * Recursively collect every function definition, including those nested inside
 * namespaces. Useful for token accounting and mock replies.
 */
export function flattenFunctionTools(
  tools: NormalizedTool[],
): NormalizedFunctionTool[] {
  const out: NormalizedFunctionTool[] = [];
  for (const t of tools) {
    if (t.kind === "function") out.push(t);
    else if (t.kind === "namespace") out.push(...flattenFunctionTools(t.tools));
  }
  return out;
}

/**
 * Collect all tool definitions that should be displayed in the UI. This
 * includes namespaces and built-ins as first-class entries, plus every
 * function (including those inside namespaces).
 */
export function flattenAllTools(tools: NormalizedTool[]): NormalizedTool[] {
  const out: NormalizedTool[] = [];
  for (const t of tools) {
    out.push(t);
    if (t.kind === "namespace") {
      out.push(...flattenAllTools(t.tools));
    }
  }
  return out;
}

export function isNestedFunctionTool(t: Tool): t is NestedFunctionTool {
  return t.type === "function" && "function" in t;
}

export function isFlatFunctionTool(t: Tool): t is FlatFunctionTool {
  return t.type === "function" && "name" in t;
}

export function isNamespaceTool(t: Tool): t is NamespaceTool {
  return t.type === "namespace";
}

export function isBuiltinTool(t: Tool): t is BuiltinTool {
  return t.type !== "function" && t.type !== "namespace";
}
