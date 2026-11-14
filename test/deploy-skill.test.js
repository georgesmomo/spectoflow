'use strict';
// What the real greenfield runs taught the deploy skill (D89): the stack must start from what is in the project. A run wrote
// `env_file: .env`, the default policy (`forbid path:".env"`) then made it delete the file, and the delivered stack could no
// longer restart — only the harness's own re-delivery noticed.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const skill = fs.readFileSync(path.join(__dirname, '..', 'templates', 'skills', 'deploy', 'SKILL.md'), 'utf8');
const policy = fs.readFileSync(path.join(__dirname, '..', 'templates', 'policy.md'), 'utf8');

test('deploy skill: the stack starts from a fresh clone — defaults, a generated secret, env_file required: false, .env.example', () => {
  assert.match(skill, /It must start from what is in the project/);
  assert.match(skill, /`- path: \.env` with `required: false`/);
  assert.match(skill, /forbids you to write `\.env`/);
  assert.match(skill, /\.env\.example/);
  assert.match(skill, /created what it needs at\s+first start|creates what it needs at\s+first start/);
  assert.match(skill, /\[ \] The stack starts from a fresh clone/);
});

test('the default policy does forbid the agent to write .env (why the skill says so)', () => {
  assert.match(policy, /- forbid\s+path:[^\n]*"\.env"/);
});

test('the kit Deliver step is not behind a policy gate for every target; the policy.md rule gates only vps / platform', () => {
  const wf = fs.readFileSync(path.join(__dirname, '..', 'templates', 'workflow.md'), 'utf8');
  assert.ok(!/Deliver[^\n]*gate:policy/.test(wf), 'a local Docker delivery must not need the user at a terminal');
  assert.match(policy, /- gate\s+on:profile=deliver when:target=vps\|platform/);
});
