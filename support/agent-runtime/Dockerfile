FROM node:22-bookworm-slim

ARG CODEX_VERSION=0.172.0
ARG CLAUDE_AGENT_SDK_VERSION=0.3.327

RUN apt-get update && apt-get install -y --no-install-recommends bash ca-certificates git ripgrep bubblewrap && rm -rf /var/lib/apt/lists/* \
    && npm install --global @openai/codex@${CODEX_VERSION} \
    && mkdir -p /opt/ae-workbench \
    && npm install --prefix /opt/ae-workbench @anthropic-ai/claude-agent-sdk@${CLAUDE_AGENT_SDK_VERSION} \
    && npm cache clean --force \
    && groupadd --gid 1000 agent && useradd --uid 1000 --gid 1000 --home-dir /home/agent --create-home agent

COPY run-claude.mjs /opt/ae-workbench/run-claude.mjs
ENV PATH=/usr/local/bin:/usr/bin:/bin
WORKDIR /workspace
USER 1000:1000
