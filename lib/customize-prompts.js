'use strict';
// Builds the prompts of "extend spectoflow": a custom dashboard, a skill, an agent.
//
// Two layers (D91):
//  1. The SHORT sentence — what the dashboard's Settings -> Customize UI posts to /api/run (app.js's CZ_KINDS mirrors these literal
//     strings by hand: the browser cannot require this Node module; test/customize-prompts.test.js guards the two against drift) and what
//     `spectoflow skill/agent/dashboard create` sends. It is also what the chat shows.
//  2. The FULL brief — what the agent actually receives. runner.startRun expands every short sentence (expand() below), so the CLI, the
//     dashboard and a chat message all give the agent the same complete instructions: the exact format, taken from this package
//     (lib/custom-dashboard.js), the check to run, and the rule that a clear request is carried out, not answered with proposals. It
//     must not depend on the `customization` module (a core install has none of its skills) — everything needed is in the brief.
const custom = require('./custom-dashboard');
const nav = require('./nav');

const PREFIX = {
  dashboard: 'Add a custom dashboard: ',
  skill: 'Create a new skill: ',
  agent: 'Create a new agent: ',
};
const AUTO = {
  dashboard: 'Propose dashboard candidates for this project (Auto customize)',
  skill: 'Propose skill candidates for this project (Auto customize)',
  agent: 'Propose agent candidates for this project (Auto customize)',
};
const PROMPTS = {
  dashboard: { add: (d) => `${PREFIX.dashboard}${d}`, auto: AUTO.dashboard },
  skill: { add: (d) => `${PREFIX.skill}${d}`, auto: AUTO.skill },
  agent: { add: (d) => `${PREFIX.agent}${d}`, auto: AUTO.agent },
};

// buildCustomizePrompt('skill', { description: 'reviews PRs for accessibility' })
// buildCustomizePrompt('skill', { auto: true })
function buildCustomizePrompt(kind, opts) {
  const p = PROMPTS[kind];
  if (!p) throw new Error(`Unknown customize kind "${kind}" (expected dashboard, skill or agent).`);
  const o = opts || {};
  if (o.auto) return p.auto;
  const d = o.description && String(o.description).trim();
  if (!d) throw new Error('A description is required unless --auto is passed.');
  return p.add(d);
}

// ---- the full briefs -----------------------------------------------------------------------------------------------

const RULES = [
  'The request is clear: carry it out. Do not offer a list of proposals or alternatives, and do not ask the user to install anything (no module is needed: everything you need is below).',
  'Ask a question only if something essential is missing and cannot be decided from the project: ONE question, with your recommendation.',
].join(' ');

function tabsTable() {
  return Object.keys(nav.TAB_INFO).map((id) => `  - ${id}: ${nav.TAB_INFO[id].shows}`).join('\n');
}

function dashboardBrief(description) {
  const types = [...custom.BLOCK_TYPES];
  return [
    `Add a custom dashboard to this spectoflow project: ${description}`,
    '',
    RULES,
    '',
    '1. Does a built-in tab already give this? The dashboard has these tabs:',
    tabsTable(),
    '   If one of them covers the request (a list of tasks with their status is the Backlog tab, tasks by column is the Board), do not build a copy: say so in ONE sentence and switch it on with `spectoflow tab enable <id>` (`spectoflow tab list` shows which are on). Stop there.',
    '2. Otherwise write `.spectoflow/dashboards/<id>.json` (create the folder if missing). It is a JSON block spec, NEVER HTML, CSS or JavaScript; the dashboard draws it with its own components, so it matches every design. Exact format:',
    `   { "id": "<lowercase-kebab-case, starts with a letter, at most 40 chars>", "title": "<a few words: the tab's name>", "icon": "<one of: ${[...custom.ICON_KEYS].join(', ')}>", "blocks": [ <one or more blocks> ] }`,
    `   Block types (these ${types.length} only; anything else is rejected):`,
    ...types.map((t) => `     ${custom.BLOCK_SHAPES[t]}`),
    `   Live numbers: instead of a static value, "bind": "<path>" reads the dashboard's task statistics. A path starts with one of: ${[...custom.BIND_ROOTS].join(', ')} (e.g. "byStatus.in_progress", "done", "pct", "phases.0.pct"). Nothing else can be bound, and there is no per-task live list: a fixed list is written as static text.`,
    '   Never write a color, font or size: a donut segment\'s "colorVar" is a design token name (--s-todo, --s-in_progress, --s-to_validate, --s-done, --s-blocked, --signal). One purpose per dashboard, 4 to 8 blocks at most.',
    '   Example: { "id": "progress", "title": "Progress", "icon": "board", "blocks": [ { "type": "kpi-row", "items": [ { "label": "Done", "bind": "byStatus.done" }, { "label": "In progress", "bind": "byStatus.in_progress" } ] }, { "type": "markdown", "content": "## Notes\\nWritten text." } ] }',
    '3. Check it, and fix until it passes: `spectoflow dashboard validate .spectoflow/dashboards/<id>.json` must print "valid". Never report the dashboard as done before it does.',
    '4. Tell the user in one or two plain sentences what you added and where it shows (the tab\'s title in the dashboard menu).',
    'If `.spectoflow/skills/generate-dashboard/SKILL.md` exists, it has more detail; the rules above still win.',
  ].join('\n');
}

function skillBrief(description) {
  return [
    `Create a new skill for this spectoflow project: ${description}`,
    '',
    RULES,
    '',
    'A skill is a procedure an agent follows. Write ONE file, `.spectoflow/skills/<slug>/SKILL.md` (slug: lowercase-kebab-case, not an existing folder in `.spectoflow/skills/`), in this shape:',
    '  ---',
    '  name: <slug>',
    '  description: <one sentence: what it does and when>',
    '  capability: <one capability id from `.spectoflow/capabilities.md`: the closest match>',
    '  inputs: <what it needs>',
    '  outputs: <what it produces>',
    '  standard: <the real, named standard or practice it follows>',
    '  origin: user-generated',
    '  ---',
    '  # <Title>',
    '  ## When to use',
    '  ## Method        (numbered, concrete steps)',
    '  ## Output contract',
    '  ## Quality bar   (a checklist: `- [ ] …`)',
    '  ## References    (real sources only, with their URL: never invent one; if there is none, say the method comes from first principles)',
    'Write in the language of `.spectoflow/config.json` -> `language`. Open an existing skill in `.spectoflow/skills/` first as a worked example of the tone and depth.',
    'Check it: `spectoflow skills` must list it. Then tell the user in one or two plain sentences what the skill does and which agent uses it (an existing agent whose capability matches; if none does, say so).',
    'If `.spectoflow/skills/generate-skill/SKILL.md` exists, it has more detail; the rules above still win.',
  ].join('\n');
}

function agentBrief(description) {
  return [
    `Create a new agent for this spectoflow project: ${description}`,
    '',
    RULES,
    '',
    'An agent is a stable persona (the "who"); skills are its procedures (the "how"). Write ONE file, `.spectoflow/agents/<slug>.md` (slug: lowercase-kebab-case, not an existing file in `.spectoflow/agents/`), in this shape:',
    '  ---',
    '  name: <slug>',
    '  title: <Display Name>',
    '  capability: <one capability id from `.spectoflow/capabilities.md`>',
    '  uses: [<at least one skill that exists in `.spectoflow/skills/`>]',
    '  description: <one sentence>',
    '  standards: [<the real methods it follows>]',
    '  origin: user-generated',
    '  ---',
    '  # <Title>',
    '  ## Mandate',
    '  ## Operating standards',
    '  ## Definition of done',
    '  ## Handoff',
    '  ## Guardrails',
    '  ## References    (real sources only: never invent one)',
    'It must be distinct from the agents already in `.spectoflow/agents/` (open two as worked examples); if an existing agent already holds that capability, say so and ask which should take the work. If the agent needs a skill that does not exist, create the skill too. Write in the language of `.spectoflow/config.json` -> `language`.',
    'Check it: `spectoflow agents` must list it. Then tell the user in one or two plain sentences who the agent is and what it will do.',
    'If `.spectoflow/skills/generate-agent/SKILL.md` exists, it has more detail; the rules above still win.',
  ].join('\n');
}

const BRIEFS = { dashboard: dashboardBrief, skill: skillBrief, agent: agentBrief };

// What the "Auto" sentence asks for: the ONE case where proposals are the answer.
function autoBrief(kind) {
  return [
    AUTO[kind] + '.',
    '',
    `Read the project (specs/, plans/, the code, \`.spectoflow/memory.md\`) and propose at most 4 ${kind} candidates that would really help THIS project: for each a name, one sentence on what it gives, and why it fits. Then stop and let the user pick one: write nothing until they do (their pick is then a normal request: \`spectoflow ${kind} create "<what they picked>"\`).`,
  ].join('\n');
}

// A short sentence (or anything else) → the full brief the agent receives. Anything that is not one of the three customize sentences
// is returned unchanged, so this is safe to call on every prompt.
function expand(prompt) {
  const text = String(prompt == null ? '' : prompt);
  for (const kind of Object.keys(PREFIX)) {
    if (text.startsWith(PREFIX[kind])) {
      const d = text.slice(PREFIX[kind].length).trim();
      if (d) return BRIEFS[kind](d);
    }
    if (text.trim() === AUTO[kind]) return autoBrief(kind);
  }
  return text;
}

module.exports = { PROMPTS, PREFIX, AUTO, buildCustomizePrompt, expand, dashboardBrief, skillBrief, agentBrief, autoBrief };
