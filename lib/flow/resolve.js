'use strict';
/*
 * A step → who does it and how: the agent persona holding its capability, and its skill file. Shared by the
 * dashboard's orchestrator (which launches the agent) and `spectoflow next` (which tells the agent where to look).
 */
const fs = require('fs');
const path = require('path');
const store = require('../store');

// A workflow written before annotations existed was just `- [x] Brainstorm`. A step with no capability whose name is one the kit knows is run
// as the kit's step of that name — so it still has a persona and a procedure (the file is not rewritten, the step's own data is not
// changed). A step that says anything itself (a `cap:`) is never second-guessed. Kept in step with templates/workflow.md by a test.
const KIT_STEPS = {
  brainstorm: ['intake', 'clarify'], analysis: ['analysis', 'analyze-requirements'], spec: ['intake', 'write-spec'], plan: ['planning', 'write-plan'],
  develop: ['implementation', 'implement'], 'unit-tests': ['testing', 'write-tests'], 'integration-tests': ['testing', 'write-e2e-tests'],
  'end-to-end-tests': ['testing', 'write-e2e-tests'], 'security-review': ['security', 'security-review'], review: ['quality', 'code-review'],
  deliver: ['operations', 'deploy'],
};
const slug = (s) => String(s == null ? '' : s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// D91: the kit's Brainstorm step used the `brainstorm` skill (analysis module); it runs the core `clarify` skill now. A workflow.md is the user's
// and is never rewritten, so an installed project whose step still says `skill:brainstorm` — with that skill not installed — runs the step
// with `clarify`. A skill that IS installed is always used as written.
const SKILL_FALLBACK = { brainstorm: 'clarify' };
const skillFile = (root, skill) => path.join(root, '.spectoflow', 'skills', skill, 'SKILL.md');
function effectiveSkill(root, skill) {
  return skill && !fs.existsSync(skillFile(root, skill)) && SKILL_FALLBACK[skill] && fs.existsSync(skillFile(root, SKILL_FALLBACK[skill])) ? SKILL_FALLBACK[skill] : skill;
}

// step (a parsed node or a run's step) → { agent, skill } or { error }
function resolveStep(root, step0) {
  let step = step0;
  if (!step.cap && !step.skill && KIT_STEPS[slug(step.name)]) { const [cap, skill] = KIT_STEPS[slug(step.name)]; step = { ...step, cap, skill }; }
  if (step.skill) step = { ...step, skill: effectiveSkill(root, step.skill) };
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

module.exports = { KIT_STEPS, SKILL_FALLBACK, effectiveSkill, resolveStep, agentFile, locate };
