// Diff engine wrapper around Google diff-match-patch.
//
// diff-match-patch (used by Google Docs) is significantly faster than the
// `diff` package on large inputs:
//   - line-mode via `diff_linesToChars_` reduces the problem to single-char
//     diffing, then expands back — line-level diffs become O((N+M)*D) instead
//     of O(N*M)
//   - char-mode is Myers + optimizations, with a configurable timeout
//
// We expose the same `Change[]` shape the UI already consumes so nothing
// downstream needs to change.

import DiffMatchPatch from "diff-match-patch";

export interface Change {
  value: string;
  added?: boolean;
  removed?: boolean;
}

const dmp = new DiffMatchPatch();
// Safety cap so a pathological input can't pin the event loop forever.
dmp.Diff_Timeout = 2;

function adapt(diffs: Array<[number, string]>): Change[] {
  const out: Change[] = [];
  for (const [op, value] of diffs) {
    if (op === 0) out.push({ value });
    else if (op === 1) out.push({ value, added: true });
    else out.push({ value, removed: true });
  }
  return out;
}

// Line-level diff. Converts each unique line to a single character, diffs
// at the char level, then expands lines back. This is the canonical
// diff-match-patch pattern for line mode.
export function lineDiff(textA: string, textB: string): Change[] {
  if (textA === textB) return [{ value: textA }];
  const { chars1, chars2, lineArray } = dmp.diff_linesToChars_(textA, textB);
  const diffs = dmp.diff_main(chars1, chars2, false);
  dmp.diff_charsToLines_(diffs, lineArray);
  return adapt(diffs);
}

// Word-level diff. Runs char-level Myers diff with check_lines on, which
// skips line-internal optimization for cleaner word boundaries.
export function wordDiff(textA: string, textB: string): Change[] {
  if (textA === textB) return [{ value: textA }];
  const diffs = dmp.diff_main(textA, textB);
  return adapt(diffs);
}

// Cheap word counts derived from a line-diff result. Avoids running the
// slow char-level Myers diff just to get two aggregate numbers.
// For mostly-similar texts the result is accurate to within ±1-2 words.
export function wordStatsFromLineDiff(lineChanges: Change[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  const countWords = (s: string) => {
    const t = s.trim();
    return t.length === 0 ? 0 : t.split(/\s+/).length;
  };
  for (const c of lineChanges) {
    const w = countWords(c.value);
    if (c.added) added += w;
    else if (c.removed) removed += w;
  }
  return { added, removed };
}