// OpenAI-compatible API types.
// Covers Chat Completions and Responses APIs.
// We define our own types instead of importing the `openai` SDK to avoid version coupling.

export type Role = "system" | "user" | "assistant" | "tool" | "developer";

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: string } }
  | { type: "input_text"; text: string }
  | { type: "output_text"; text: string }
  | Record<string, unknown>;

export interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ToolFunctionDef {
  name: string;
  description?: string;
  parameters?: unknown; // JSON Schema object
  strict?: boolean;
}

export interface Tool {
  type: "function";
  function: ToolFunctionDef;
}

export interface ChatMessage {
  role: Role;
  content: string | ContentPart[] | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  presence_penalty?: number;
  frequency_penalty?: number;
  stop?: string | string[];
  tools?: Tool[];
  tool_choice?: unknown;
  response_format?: unknown;
  seed?: number;
  user?: string;
  [key: string]: unknown;
}

export interface ChatCompletionChoice {
  index: number;
  message: {
    role: "assistant";
    content: string;
    refusal?: string | null;
  };
  finish_reason: "stop" | "length" | "tool_calls" | "content_filter";
  logprobs?: null;
}

export interface ChatCompletionUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ChatCompletionResponse {
  id: string;
  object: "chat.completion";
  created: number;
  model: string;
  choices: ChatCompletionChoice[];
  usage: ChatCompletionUsage;
  system_fingerprint?: string;
}

export interface ChatCompletionChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: {
      role?: "assistant";
      content?: string;
    };
    finish_reason: string | null;
  }>;
}

// --- Responses API ---

export type ResponseInputItem =
  | { type: "message"; role: Role; content: string | ContentPart[] }
  | { role: Role; content: string | ContentPart[]; type?: undefined }
  | { type: string; [key: string]: unknown };

export interface ResponsesRequest {
  model: string;
  input: string | ResponseInputItem[];
  instructions?: string | ResponseInputItem[];
  stream?: boolean;
  temperature?: number;
  max_output_tokens?: number;
  top_p?: number;
  tools?: Tool[];
  tool_choice?: unknown;
  previous_response_id?: string;
  [key: string]: unknown;
}

export interface ResponsesOutputMessage {
  type: "message";
  id: string;
  status: "completed";
  role: "assistant";
  content: Array<{ type: "output_text"; text: string; annotations?: unknown[] }>;
}

export interface ResponsesResponse {
  id: string;
  object: "response";
  created_at: number;
  model: string;
  status: "completed";
  output: ResponsesOutputMessage[];
  usage: {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
  };
}

export interface ResponsesChunk {
  id: string;
  object: "response.chunk";
  created_at: number;
  model: string;
  status?: string;
  type?: string;
  delta?: string;
  output?: ResponsesOutputMessage[];
}

// --- Captured record ---

export interface CapturedRequest {
  id: string;
  timestamp: string;
  endpoint: string;
  method: string;
  model: string;
  stream: boolean;
  raw_body: unknown;
  messages: ChatMessage[];
  instructions?: string;
  analysis_summary: {
    total_messages: number;
    by_role: Record<string, number>;
  };
  label?: string | null;
}