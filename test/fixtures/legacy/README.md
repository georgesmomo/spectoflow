# Legacy install fixtures

What the real `spectoflow init` of older releases wrote, trimmed (see `scripts/record-legacy-fixtures.js`, which regenerates them
from the release tags). `test/upgrade-compat.test.js` copies each one, adds a user's own work and edits, and checks that
`spectoflow update` brings it to the current release without losing any of it.

- `0.23.5` — before 0.24: the dashboard code vendored into .spectoflow/dashboard/ and lib/, brain named AGENTS.md, no profile
- `0.27.2` — just before the brain rename (0.28): dashboard in the npm package, brain still AGENTS.md, dashboards/ folder
- `0.31.1` — after the workflow fit (0.31): workflowReview, projectType, SPECTOFLOW.md, per-viewer keys still in config.json
- `0.36.0` — the light install (0.36): profile core, five /sf commands, prefs out of config.json
- `0.43.0` — the release before this one: graph workflow, policy block, budgets
