// Debug API: list / inspect / diff captured requests.
// All under /debug/* — separate from the OpenAI-compatible surface.

import { Hono } from "hono";
import { getRecord, readRecords } from "../storage/jsonl.js";
import { analyzeStructure, toTokenBreakdown } from "../analysis/structure.js";
import { diffPrompts } from "../analysis/diff.js";
import type { Tool } from "../openai/types.js";

export const debugApp = new Hono();

// GET /debug/requests?limit=&offset=&endpoint=
debugApp.get("/requests", async (c) => {
  const limit = Math.min(parseInt(c.req.query("limit") ?? "50", 10) || 50, 500);
  const offset = Math.max(parseInt(c.req.query("offset") ?? "0", 10) || 0, 0);
  const endpoint = c.req.query("endpoint");

  const all = await readRecords();
  const filtered = endpoint ? all.filter((r) => r.endpoint === endpoint) : all;
  // Newest first
  const sorted = [...filtered].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  const page = sorted.slice(offset, offset + limit);

  return c.json({
    total: filtered.length,
    limit,
    offset,
    items: page.map((r) => ({
      id: r.id,
      timestamp: r.timestamp,
      endpoint: r.endpoint,
      model: r.model,
      stream: r.stream,
      total_messages: r.analysis_summary.total_messages,
      by_role: r.analysis_summary.by_role,
      label: r.label ?? null,
    })),
  });
});

// GET /debug/requests/:id
debugApp.get("/requests/:id", async (c) => {
  const id = c.req.param("id");
  const record = await getRecord(id);
  if (!record) return c.json({ error: "not found" }, 404);
  return c.json(record);
});

// GET /debug/requests/:id/analysis
debugApp.get("/requests/:id/analysis", async (c) => {
  const id = c.req.param("id");
  const record = await getRecord(id);
  if (!record) return c.json({ error: "not found" }, 404);

  const tools = extractTools(record.raw_body);
  const structure = analyzeStructure(record.messages, { tools });
  const tokens = toTokenBreakdown(structure);

  return c.json({
    id: record.id,
    timestamp: record.timestamp,
    endpoint: record.endpoint,
    model: record.model,
    stream: record.stream,
    structure,
    tokens,
  });
});

function extractTools(rawBody: unknown): Tool[] | undefined {
  if (rawBody == null || typeof rawBody !== "object") return undefined;
  const tools = (rawBody as Record<string, unknown>).tools;
  if (!Array.isArray(tools) || tools.length === 0) return undefined;
  return tools as Tool[];
}

// GET /debug/diff?a=id1&b=id2
debugApp.get("/diff", async (c) => {
  const aId = c.req.query("a");
  const bId = c.req.query("b");
  if (!aId || !bId) {
    return c.json({ error: "query params `a` and `b` required" }, 400);
  }
  const [a, b] = await Promise.all([getRecord(aId), getRecord(bId)]);
  if (!a || !b) return c.json({ error: "one or both records not found" }, 404);

  const result = diffPrompts(
    {
      id: a.id,
      messages: a.messages,
      tools: extractTools(a.raw_body),
    },
    {
      id: b.id,
      messages: b.messages,
      tools: extractTools(b.raw_body),
    },
  );
  return c.json(result);
});

// GET /debug/stats — aggregate overview
debugApp.get("/stats", async (c) => {
  const all = await readRecords();
  const endpoints: Record<string, number> = {};
  const models: Record<string, number> = {};
  let streamCount = 0;
  for (const r of all) {
    endpoints[r.endpoint] = (endpoints[r.endpoint] ?? 0) + 1;
    models[r.model] = (models[r.model] ?? 0) + 1;
    if (r.stream) streamCount++;
  }
  return c.json({
    total: all.length,
    endpoints,
    models,
    stream_count: streamCount,
    non_stream_count: all.length - streamCount,
  });
});

// POST /debug/clear — wipe the JSONL store. Convenience for testing.
debugApp.post("/clear", async (c) => {
  const { clearRecords } = await import("../storage/jsonl.js");
  await clearRecords();
  return c.json({ ok: true });
});

// PATCH /debug/requests/:id — update mutable fields on a record.
// Currently the only mutable field is `label`. Pass `label: null` or empty
// string to clear it.
debugApp.patch("/requests/:id", async (c) => {
  const id = c.req.param("id");
  let body: { label?: string | null };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid JSON body" }, 400);
  }
  if (typeof body !== "object" || body === null) {
    return c.json({ error: "body must be a JSON object" }, 400);
  }
  const patch: Record<string, unknown> = {};
  if ("label" in body) {
    const v = body.label;
    if (v === null || v === "") {
      patch.label = null;
    } else if (typeof v === "string") {
      patch.label = v.slice(0, 200); // bound length to keep labels sane
    } else {
      return c.json({ error: "label must be a string or null" }, 400);
    }
  }
  const { updateRecord } = await import("../storage/jsonl.js");
  const updated = await updateRecord(id, patch);
  if (!updated) return c.json({ error: "not found" }, 404);
  return c.json(updated);
});

// DELETE /debug/requests/:id — remove a single record.
debugApp.delete("/requests/:id", async (c) => {
  const id = c.req.param("id");
  const { deleteRecord } = await import("../storage/jsonl.js");
  const removed = await deleteRecord(id);
  if (!removed) return c.json({ error: "not found" }, 404);
  return c.json({ ok: true, removed: id });
});

// POST /debug/requests/delete-batch — body { ids: string[] }
debugApp.post("/requests/delete-batch", async (c) => {
  let body: { ids?: string[] };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid JSON body" }, 400);
  }
  if (!Array.isArray(body.ids) || !body.ids.every((x) => typeof x === "string")) {
    return c.json({ error: "body must be { ids: string[] }" }, 400);
  }
  if (body.ids.length === 0) return c.json({ ok: true, removed: 0 });
  if (body.ids.length > 500) return c.json({ error: "too many ids (max 500)" }, 400);
  const { deleteRecords } = await import("../storage/jsonl.js");
  const removed = await deleteRecords(body.ids);
  return c.json({ ok: true, removed });
});