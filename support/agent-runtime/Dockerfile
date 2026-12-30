FROM node:26.15.1-bookworm-slim

ARG CODEX_VERSION=0.172.0
RUN apt-get update && apt-get install -y --no-install-recommends bash ca-certificates git ripgrep bubblewrap && rm -rf /var/lib/apt/lists/* \
    && npm install --global @openai/codex@${CODEX_VERSION} @anthropic-ai/claude-code \
    && npm cache clean --force

COPY run-claude.mjs /opt/ae-automata/run-claude.mjs

ENV PATH=/usr/local/bin:/usr/bin:/bin
WORKDIR /workspace
USER node
