// JSONL append-only storage for captured requests.
// One JSON object per line, easy to grep/parse, append-friendly.

import { promises as fs } from "node:fs";
import { dirname } from "node:path";
import type { CapturedRequest } from "../openai/types.js";

const DEFAULT_PATH = "data/requests.jsonl";

export async function appendRecord(
  record: CapturedRequest,
  path: string = DEFAULT_PATH,
): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true });
  const line = JSON.stringify(record) + "\n";
  await fs.appendFile(path, line, "utf8");
}

export async function readRecords(
  path: string = DEFAULT_PATH,
): Promise<CapturedRequest[]> {
  try {
    const content = await fs.readFile(path, "utf8");
    const lines = content.split("\n").filter((l) => l.trim().length > 0);
    const records: CapturedRequest[] = [];
    for (const line of lines) {
      try {
        records.push(JSON.parse(line));
      } catch {
        // skip malformed lines silently — partial writes shouldn't kill the read path
      }
    }
    return records;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw err;
  }
}

export async function getRecord(
  id: string,
  path: string = DEFAULT_PATH,
): Promise<CapturedRequest | undefined> {
  const records = await readRecords(path);
  return records.find((r) => r.id === id);
}

export async function clearRecords(path: string = DEFAULT_PATH): Promise<void> {
  try {
    await fs.unlink(path);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }
}

// Rewrite the JSONL file atomically: write to a tmp file, then rename.
// Used by mutation paths (update / delete) so observers see either the
// old content or the new content, never a half-written mix.
async function rewrite(
  records: CapturedRequest[],
  path: string = DEFAULT_PATH,
): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true });
  const tmpPath = path + ".tmp";
  const content =
    records.map((r) => JSON.stringify(r)).join("\n") + (records.length > 0 ? "\n" : "");
  await fs.writeFile(tmpPath, content, "utf8");
  await fs.rename(tmpPath, path);
}

// Apply a patch to the record with the given id. Returns the updated record,
// or undefined if no record with that id exists. Other records are preserved.
export async function updateRecord(
  id: string,
  patch: Partial<CapturedRequest>,
  path: string = DEFAULT_PATH,
): Promise<CapturedRequest | undefined> {
  const records = await readRecords(path);
  const idx = records.findIndex((r) => r.id === id);
  if (idx < 0) return undefined;
  const updated = { ...records[idx], ...patch, id }; // never let id be patched
  records[idx] = updated;
  await rewrite(records, path);
  return updated;
}

// Remove a record by id. Returns true if removed, false if not found.
export async function deleteRecord(
  id: string,
  path: string = DEFAULT_PATH,
): Promise<boolean> {
  const records = await readRecords(path);
  const next = records.filter((r) => r.id !== id);
  if (next.length === records.length) return false;
  await rewrite(next, path);
  return true;
}

// Bulk delete. Returns the number of records removed.
export async function deleteRecords(
  ids: string[],
  path: string = DEFAULT_PATH,
): Promise<number> {
  if (ids.length === 0) return 0;
  const set = new Set(ids);
  const records = await readRecords(path);
  const next = records.filter((r) => !set.has(r.id));
  const removed = records.length - next.length;
  if (removed > 0) await rewrite(next, path);
  return removed;
}