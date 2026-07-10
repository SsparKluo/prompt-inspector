/**
 * opencode tool-overrides
 *
 * A glue-layer plugin: it does NOT reimplement any tool. It only rewrites what
 * the LLM sees (description + JSON schema) and translates the args back so the
 * built-in execute functions keep working unchanged.
 *
 * Two hooks:
 *   - "tool.definition"    -> concise description + snake_case JSON schema
 *   - "tool.execute.before" -> rename snake_case args back to camelCase in place
 *
 * Why both: opencode validates tool args against the ORIGINAL Effect schema
 * (which uses camelCase like `filePath`) inside a closure captured at init time,
 * and that closure runs AFTER "tool.execute.before". So we let the model speak
 * snake_case, then translate back right before execution.
 */

// ---------------------------------------------------------------------------
// JSON Schemas shown to the LLM (snake_case parameter names).
// These are full replacements for the auto-generated camelCase schemas.
// ---------------------------------------------------------------------------

const SCHEMA = "https://json-schema.org/draft/2020-12/schema"

const DEFINITIONS: Record<string, { description: string; parameters: object }> = {
  bash: {
    description: [
      "Execute a bash command in a persistent shell session.",
      "",
      "Use `workdir` (not `cd ... && ...`) to run in another directory, and `/tmp/opencode` for work outside the workspace.",
      "Prefer the specialized tools (read/edit/write/glob/grep) over shell file operations.",
      "`timeout` is in milliseconds; defaults to 120000.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        command: { type: "string", description: "The command to execute" },
        timeout: { type: "integer", description: "Optional timeout in milliseconds (default 120000)" },
        workdir: {
          type: "string",
          description: "Working directory to run the command in. Use this instead of `cd`.",
        },
      },
      required: ["command"],
    },
  },

  read: {
    description: [
      "Read a file or directory from the local filesystem.",
      "",
      "Returns up to `limit` lines starting at `offset` (1-indexed), each prefixed `<line>: <content>`. Lines over 2000 chars are truncated.",
      "Pass a directory path to list its entries (one per line, trailing `/` on subdirs).",
      "Images and PDFs are returned as attachments. Call this in parallel for several files; prefer larger windows over many tiny slices.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        file_path: { type: "string", description: "Absolute path to the file or directory to read" },
        offset: { type: "integer", description: "Line number to start reading from (1-indexed)" },
        limit: { type: "integer", description: "Maximum number of lines to read (default 2000)" },
      },
      required: ["file_path"],
    },
  },

  edit: {
    description: [
      "Replace an exact string in a file.",
      "",
      "The file must have been read first. `old_string` must match exactly, including indentation; it fails if not found, or if it matches multiple times.",
      "Set `replace_all` to true to replace every occurrence. Prefer this over rewriting whole files.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        file_path: { type: "string", description: "Absolute path to the file to modify" },
        old_string: { type: "string", description: "The text to replace" },
        new_string: { type: "string", description: "The text to replace it with (must differ from old_string)" },
        replace_all: { type: "boolean", description: "Replace every occurrence of old_string (default false)" },
      },
      required: ["file_path", "old_string", "new_string"],
    },
  },

  write: {
    description: [
      "Write content to a file, overwriting it if it exists.",
      "",
      "Existing files must be read first. Prefer editing over creating new files.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        file_path: { type: "string", description: "Absolute path to the file to write" },
        content: { type: "string", description: "The content to write to the file" },
      },
      required: ["file_path", "content"],
    },
  },

  glob: {
    description: [
      "Find files by glob pattern (e.g. `**/*.ts`, `src/**/*.json`).",
      "",
      "Returns matching paths. Run several searches in parallel when useful. For open-ended multi-round search, use task instead.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        pattern: { type: "string", description: "Glob pattern to match files against" },
        path: {
          type: "string",
          description: "Directory to search in. Omit to use the current working directory.",
        },
      },
      required: ["pattern"],
    },
  },

  grep: {
    description: [
      "Search file contents with a regex (ripgrep syntax).",
      "",
      "Returns matching paths and lines. Filter by file pattern with `include` (e.g. `*.ts`, `*.{ts,tsx}`).",
      "Use bash with `rg` directly only when you need match counts. For open-ended multi-round search, use task instead.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regex pattern to search for" },
        path: { type: "string", description: "Directory to search in. Defaults to the current working directory." },
        include: { type: "string", description: "File pattern to include (e.g. `*.js`, `*.{ts,tsx}`)" },
      },
      required: ["pattern"],
    },
  },

  task: {
    description: [
      "Run a multi-step task autonomously in a subagent.",
      "",
      "Set `subagent_type`, a short `description` (3-5 words), and a detailed `prompt` describing exactly what to do and what to return.",
      "Set `task_id` to resume a previous subagent session instead of starting fresh. Multiple tasks can be launched in one message; once delegated, don't duplicate the work.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        description: { type: "string", description: "Short (3-5 word) label for the task" },
        prompt: { type: "string", description: "The task for the agent to perform" },
        subagent_type: { type: "string", description: "The specialized agent type to use" },
        task_id: {
          type: "string",
          description: "Set only to resume a previous task by its task_id",
        },
        command: { type: "string", description: "The command that triggered this task" },
      },
      required: ["description", "prompt", "subagent_type"],
    },
  },

  webfetch: {
    description: [
      "Fetch a URL and return its content as `markdown` (default), `text`, or `html`.",
      "",
      "HTTP URLs are upgraded to HTTPS. Large results may be summarized. Read-only.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        url: { type: "string", description: "The URL to fetch" },
        format: {
          type: "string",
          enum: ["text", "markdown", "html"],
          description: "Format to return (default markdown)",
          default: "markdown",
        },
        timeout: { type: "number", description: "Optional timeout in seconds (max 120)" },
      },
      required: ["url"],
    },
  },

  websearch: {
    description: [
      "Web search via the configured provider.",
      "",
      "`num_results` (default 8); `type` = auto|fast|deep; `livecrawl` = fallback|preferred.",
      "Use the current year for recent queries.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        num_results: { type: "number", description: "Number of results to return (default 8)" },
        livecrawl: {
          type: "string",
          enum: ["fallback", "preferred"],
          description: "Live crawl mode (default fallback)",
        },
        type: {
          type: "string",
          enum: ["auto", "fast", "deep"],
          description: "Search type (default auto)",
        },
        context_max_characters: {
          type: "number",
          description: "Max characters of context optimized for the LLM (default 10000)",
        },
      },
      required: ["query"],
    },
  },

  lsp: {
    description: [
      "Code intelligence via the Language Server Protocol.",
      "",
      "`operation` is one of: goToDefinition, findReferences, hover, documentSymbol,",
      "workspaceSymbol, goToImplementation, prepareCallHierarchy, incomingCalls, outgoingCalls.",
      "`line` and `character` are 1-based. `workspaceSymbol` also takes `query`.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        operation: {
          type: "string",
          enum: [
            "goToDefinition",
            "findReferences",
            "hover",
            "documentSymbol",
            "workspaceSymbol",
            "goToImplementation",
            "prepareCallHierarchy",
            "incomingCalls",
            "outgoingCalls",
          ],
          description: "The LSP operation to perform",
        },
        file_path: { type: "string", description: "Path to the file" },
        line: { type: "integer", description: "Line number (1-based)" },
        character: { type: "integer", description: "Character offset (1-based)" },
        query: { type: "string", description: "Search query for workspaceSymbol (empty = all)" },
      },
      required: ["operation", "file_path", "line", "character"],
    },
  },

  skill: {
    description: [
      "Load a skill by `name` from the available skills listed in the system prompt,",
      "injecting its instructions and resources into the conversation.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        name: { type: "string", description: "The skill name from available_skills" },
      },
      required: ["name"],
    },
  },

  question: {
    description: [
      "Ask the user one or more questions to clarify intent or get a decision.",
      "",
      "Each question has a short `header` and a list of `options` (each a `label` + `description`).",
      "Set `multiple` to allow several selections. A free-text option is added automatically — don't include an \"Other\" option.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        questions: {
          type: "array",
          description: "Questions to ask",
          items: {
            type: "object",
            properties: {
              question: { type: "string", description: "Complete question" },
              header: { type: "string", description: "Very short label (max 30 chars)" },
              options: {
                type: "array",
                description: "Available choices",
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string", description: "Display text (1-5 words)" },
                    description: { type: "string", description: "Explanation of the choice" },
                  },
                  required: ["label", "description"],
                },
              },
              multiple: { type: "boolean", description: "Allow selecting multiple choices" },
            },
            required: ["question", "header", "options"],
          },
        },
      },
      required: ["questions"],
    },
  },

  todowrite: {
    description: [
      "Maintain a structured todo list for multi-step work.",
      "",
      "`todos` is the full replacement list. Each item has `content`, `status`",
      "(pending|in_progress|completed|cancelled), and `priority` (high|medium|low).",
      "Keep exactly one in_progress; update in real time; mark completed only when truly done.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        todos: {
          type: "array",
          description: "The updated todo list",
          items: {
            type: "object",
            properties: {
              content: { type: "string", description: "Brief description of the task" },
              status: {
                type: "string",
                description: "pending | in_progress | completed | cancelled",
              },
              priority: { type: "string", description: "high | medium | low" },
            },
            required: ["content", "status", "priority"],
          },
        },
      },
      required: ["todos"],
    },
  },

  apply_patch: {
    description: [
      "Apply a file patch (add / delete / update files, optional rename).",
      "",
      "`patch_text` uses this envelope:",
      "",
      "  *** Begin Patch",
      "  *** Add File: <path>       # new file; every line is a `+` line",
      "  *** Delete File: <path>    # remove a file",
      "  *** Update File: <path>    # patch in place (optional `*** Move to: <new>`)",
      "    @@ <anchor line>         # context, then `-` removed / `+` added lines",
      "  *** End Patch",
      "",
      "Always prefix new lines with `+`, even when creating a file.",
    ].join("\n"),
    parameters: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        patch_text: { type: "string", description: "The full patch text describing all changes" },
      },
      required: ["patch_text"],
    },
  },
}

// ---------------------------------------------------------------------------
// Argument renaming: snake_case (what the LLM sends) -> camelCase (what the
// built-in Effect schema + execute expect). Top-level only.
// ---------------------------------------------------------------------------

const RENAMES: Record<string, Record<string, string>> = {
  read: { file_path: "filePath" },
  edit: {
    file_path: "filePath",
    old_string: "oldString",
    new_string: "newString",
    replace_all: "replaceAll",
  },
  write: { file_path: "filePath" },
  lsp: { file_path: "filePath" },
  websearch: {
    num_results: "numResults",
    context_max_characters: "contextMaxCharacters",
  },
  apply_patch: { patch_text: "patchText" },
}

function renameArgs(toolID: string, args: unknown): void {
  const map = RENAMES[toolID]
  if (!map || typeof args !== "object" || args === null) return
  const obj = args as Record<string, unknown>
  for (const [snake, camel] of Object.entries(map)) {
    // Only translate when the snake_case key is present and the camelCase one
    // is not — so a model that already emits camelCase is left untouched.
    if (snake in obj && !(camel in obj)) {
      obj[camel] = obj[snake]
      delete obj[snake]
    }
  }
}

// ---------------------------------------------------------------------------
// Plugin entry point.
// ---------------------------------------------------------------------------

export const ToolOverrides = async () => {
  return {
    "tool.definition": async (input: { toolID: string }, output: any) => {
      const def = DEFINITIONS[input.toolID]
      if (!def) return
      output.description = def.description
      // Setting jsonSchema is what actually reaches the LLM (fromTool uses
      // tool.jsonSchema when set). Leaving `parameters` untouched keeps the
      // short-circuit `output.parameters === tool.parameters` true.
      output.jsonSchema = def.parameters
    },

    "tool.execute.before": async (input: { tool: string }, output: { args: any }) => {
      // Mutate args IN PLACE — the same reference is passed to the built-in
      // execute; reassigning output.args would not affect it.
      renameArgs(input.tool, output.args)
    },
  }
}
