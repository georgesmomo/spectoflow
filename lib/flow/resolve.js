'use strict';
/*
 * A step → who does it and how: the agent persona holding its capability, and its skill file. Shared by the
 * dashboard's orchestrator (which launches the agent) and `spectoflow next` (which tells the agent where to look).
 */
const fs = require('fs');
const path = require('path');
const store = require('../store');

// step (a parsed node or a run's step) → { agent, skill } or { error }
function resolveStep(root, step) {
  if (!step.cap) return { error: `step "${step.name}" has no capability annotation` };
  const agent = (store.readAgents(root).find((a) => a.capability === step.cap) || {}).name;
  if (!agent) return { error: `step "${step.name}": no agent for capability "${step.cap}"` };
  if (step.skill) {
    const sp = path.join(root, '.spectoflow', 'skills', step.skill, 'SKILL.md');
    if (!fs.existsSync(sp)) return { error: `step "${step.name}": skill "${step.skill}" not found` };
  }
  return { agent, skill: step.skill || null };
}

// The persona file of an agent, relative to the project: agents/<name>.md, or whichever file declares that name.
function agentFile(root, name) {
  const dir = path.join(root, '.spectoflow', 'agents');
  if (fs.existsSync(path.join(dir, `${name}.md`))) return `.spectoflow/agents/${name}.md`;
  try {
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
      const m = fs.readFileSync(path.join(dir, f), 'utf8').match(/^---\n([\s\S]*?)\n---/);
      if (m && m[1].split('\n').some((l) => l.replace(/^name:\s*["']?|["']?\s*$/g, '') === name && /^name:/.test(l))) return `.spectoflow/agents/${f}`;
    }
  } catch { /* no agents folder */ }
  return null;
}

// → { agent, agentFile, skill, skillFile } (fields null when the step has none or it cannot be resolved), + error
function locate(root, step) {
  const r = resolveStep(root, step);
  if (r.error) return { agent: null, agentFile: null, skill: step.skill || null, skillFile: null, error: r.error };
  return {
    agent: r.agent, agentFile: agentFile(root, r.agent),
    skill: r.skill, skillFile: r.skill ? `.spectoflow/skills/${r.skill}/SKILL.md` : null,
  };
}

module.exports = { resolveStep, agentFile, locate };
