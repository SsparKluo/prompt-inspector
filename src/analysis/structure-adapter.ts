// Re-export of message content extraction so `analysis/diff.ts` can stay decoupled
// from the structure module's larger surface.
export { extractText } from "./structure.js";