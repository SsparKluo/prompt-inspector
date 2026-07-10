#!/bin/bash
set -e

# Pi reads custom model providers from ~/.pi/agent/models.json.
# Copy the project reference file into the global location on every start
# so the volume-mounted project config is always honored.
mkdir -p ~/.pi/agent
cp /app/.pi/agent/models.json ~/.pi/agent/models.json

# Codex reads ~/.codex/config.toml. Write it directly (not from a project-local
# .codex/config.toml) because openai_base_url is only honored in the user-level
# config, and a project-local file would warn about the unsupported key.
mkdir -p ~/.codex
cat > ~/.codex/config.toml <<'EOF'
# Route Codex to the local debug-provider mock server.
openai_base_url = "http://localhost:8787/v1"

[projects."/app"]
trust_level = "trusted"
EOF

# Claude Code already reads project-level settings from /app/.claude/settings.json.
# OpenCode reads /app/opencode.jsonc from the working directory.

# Start the debug-provider mock server in the background
cd /app
npm start &

# Keep the container alive so users can `docker exec` in and run agents
tail -f /dev/null
