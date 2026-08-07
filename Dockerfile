FROM node:22-slim

WORKDIR /app

# Install system dependencies required by the agents and the install scripts
RUN apt-get update && apt-get install -y \
    curl \
    git \
    bash \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Copy package manifests first for better layer caching
COPY package*.json ./
RUN npm install

# Copy the rest of the project
COPY . .

# Install OpenCode (v1 stable + v2 beta), Pi, Claude Code, and Codex
RUN npm install -g opencode-ai
# OpenCode 2.0 beta — installs alongside v1 as the `opencode2` binary.
# See https://v2.opencode.ai/. Beta APIs may break; keep v1 as the stable default.
RUN npm install -g @opencode-ai/cli@next
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent
# The curl installer is region-blocked in some areas; use the npm package instead.
RUN npm install -g @anthropic-ai/claude-code
RUN npm install -g @openai/codex

# Expose the debug-provider server port
EXPOSE 8787

# Entrypoint copies Pi's global models config into place and starts the server
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

ENTRYPOINT ["/entrypoint.sh"]
