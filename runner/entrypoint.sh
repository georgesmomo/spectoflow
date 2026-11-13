#!/bin/sh
# The team runner's entry point: check what it needs, then run the spectoflow hub in the foreground.
set -e

if [ -z "$SPECTOFLOW_SERVER_URL" ] || [ -z "$SPECTOFLOW_MACHINE_TOKEN" ]; then
  echo "spectoflow-runner: SPECTOFLOW_SERVER_URL and SPECTOFLOW_MACHINE_TOKEN must be set." >&2
  echo "  SPECTOFLOW_SERVER_URL      the team server's https address, e.g. https://dashboard.example.com" >&2
  echo "  SPECTOFLOW_MACHINE_TOKEN   a machine token: on the server, node cli.js token create --name=runner --owner-email=you@example.com" >&2
  echo "  (see server/docs/runner.md)" >&2
  exit 1
fi

# A runner is a machine dedicated to the team server's projects: the hub accepts `provision` and hosts them with the owner's
# remote-runs opt-in (lib/runner-host.js). Never turn that on for a machine that is not meant to be driven from the server.
export SPECTOFLOW_RUNNER=1

mkdir -p "$SPECTOFLOW_HOME"
# Which agents are signed in (not whether the token is valid — spectoflow never reads it): a hint in the log, for the operator.
for agent in claude codex; do
  if command -v "$agent" >/dev/null 2>&1; then echo "spectoflow-runner: $agent $($agent --version 2>/dev/null | head -n1)"; fi
done
[ -n "$ANTHROPIC_API_KEY$CODEX_API_KEY" ] || echo "spectoflow-runner: no API key in the environment — sign in to the agents you use: docker compose exec runner claude login (and codex login), or let members bring their own account in the server's Connections page." >&2

exec spectoflow dashboard --foreground
