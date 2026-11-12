#!/bin/sh
set -e
# Deliberate fail-fast duplicate: src/index.js also calls db.migrate() itself on every start, so this
# isn't strictly required — but running it here means an unreachable/misconfigured database fails
# fast with a clear "✓ migrations applied" (or error) message before the app even tries to start.
node cli.js migrate
# Note: the first signup is NOT promoted to Platform Admin on a real instance. Bootstrap it once with
#   docker compose exec -it server node cli.js admin create --email=you@example.com
exec node src/index.js
