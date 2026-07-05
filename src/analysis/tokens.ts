// Token counting utilities using gpt-tokenizer.
// Per-encoding subpath imports — o200k_base for gpt-4o/o-series, cl100k_base for older models.

import { encode as encodeO200k, decode as decodeO200k } from "gpt-tokenizer/encoding/o200k_base";
import { encode as encodeCl100k, decode as decodeCl100k } from "gpt-tokenizer/encoding/cl100k_base";

export type Encoding = "o200k_base" | "cl100k_base";

const ENCODERS = {
  o200k_base: { encode: encodeO200k, decode: decodeO200k },
  cl100k_base: { encode: encodeCl100k, decode: decodeCl100k },
} as const;

export function countTokens(text: string, encoding: Encoding = "o200k_base"): number {
  if (!text) return 0;
  try {
    return ENCODERS[encoding].encode(text).length;
  } catch {
    // Fallback rough estimate if encoding somehow fails
    return Math.ceil(text.length / 4);
  }
}

export function tokensToText(tokens: number[], encoding: Encoding = "o200k_base"): string {
  return ENCODERS[encoding].decode(tokens);
}

export interface SegmentTokenInfo {
  index: number;
  role: string;
  chars: number;
  tokens: number;
  text: string;
}

export interface TokenBreakdown {
  encoding: Encoding;
  total: {
    chars: number;
    tokens: number;
  };
  by_role: Array<{
    role: string;
    count: number;
    chars: number;
    tokens: number;
    pct_of_total: number;
  }>;
  segments: SegmentTokenInfo[];
}