# The spectoflow team runner (D86): a machine, in a container, that hosts the team server's projects — the spectoflow hub, git, the
# spectoflow CLI from THIS repository, and the agents' own official CLIs (Claude Code, Codex) at pinned versions. It connects OUT
# to the team server with a machine token; nothing listens for it. Build context is the repo root:
#
#   docker build -f runner/Dockerfile -t spectoflow-runner .
#
# Nothing secret is baked in: the machine token comes from the environment at run time, the repository credential arrives over the
# machine's WebSocket when the server asks the runner to clone, and the agents' sign-in is done by the operator inside the running
# container (docker compose exec runner claude login) — spectoflow never handles that token.
#
# See server/docs/runner.md.

# ---- pack: the spectoflow CLI from this checkout, as the tarball npm would publish ----
FROM node:22-bookworm-slim AS pack
WORKDIR /src
COPY package.json README.md LICENSE ./
COPY bin ./bin
COPY lib ./lib
COPY templates ./templates
RUN npm pack --ignore-scripts --silent && mv spectoflow-*.tgz /spectoflow.tgz

# ---- runtime ----
FROM node:22-bookworm-slim
# Pinned: bump on purpose. Claude Code is installed the way its setup page documents for npm ("npm install -g
# @anthropic-ai/claude-code", Node 22+, never with sudo); Codex the way its README does ("npm install -g @openai/codex").
# 2.1.311 is Claude Code's `stable` dist-tag and 0.168.0 Codex's `latest` at the time of writing.
ARG CLAUDE_CODE_VERSION=2.1.311
ARG CODEX_VERSION=0.168.0

# git (clone, worktrees, push), ssh + rsync (a deploy to a server is `rsync` then `ssh docker compose …`, lib/deliver.js), tini (a
# proper PID 1 for the agents' child processes). No Docker daemon: see the doc for deploying with compose on the runner itself.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git openssh-client rsync ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*

# The CLIs go to /opt/npm-global, owned by the unprivileged user and OUTSIDE its home, so a volume on /home/node (where the agents
# keep their sign-in) cannot hide them.
RUN mkdir -p /opt/npm-global /workspace && chown -R node:node /opt/npm-global /workspace
USER node
ENV NPM_CONFIG_PREFIX=/opt/npm-global \
    PATH=/opt/npm-global/bin:$PATH \
    HOME=/home/node \
    SPECTOFLOW_RUNNER=1 \
    SPECTOFLOW_HOME=/workspace/.spectoflow \
    SPECTOFLOW_PORT=4319 \
    DISABLE_AUTOUPDATER=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false
COPY --from=pack --chown=node:node /spectoflow.tgz /tmp/spectoflow.tgz
RUN npm install -g --no-fund --no-audit "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@openai/codex@${CODEX_VERSION}" /tmp/spectoflow.tgz \
 && rm -f /tmp/spectoflow.tgz \
 && spectoflow --version && claude --version && codex --version

COPY --chown=node:node runner/entrypoint.sh /opt/spectoflow-runner/entrypoint.sh
RUN chmod +x /opt/spectoflow-runner/entrypoint.sh

# Where the projects live (their clones, their worktrees, the hub's own state) and where the agents keep their sign-in.
VOLUME ["/workspace", "/home/node"]
WORKDIR /workspace

# Healthy = the hub is up AND connected to the team server (an unreachable server or a refused token shows as unhealthy).
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.SPECTOFLOW_PORT||4319)+'/api/hub/remote',{signal:AbortSignal.timeout(4000)}).then(r=>r.json()).then(j=>process.exit(j.connected?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--", "/opt/spectoflow-runner/entrypoint.sh"]
