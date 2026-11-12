'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const TPL = path.join(__dirname, '..', 'templates');
const brain = fs.readFileSync(path.join(TPL, 'SPECTOFLOW.md'), 'utf8');
const skill = fs.readFileSync(path.join(TPL, 'skills', 'clarify', 'SKILL.md'), 'utf8');

test('SPECTOFLOW.md stays lean: well under its size before the clarification rewrite (13,696 bytes)', () => {
  assert.ok(Buffer.byteLength(brain) <= 12000, `SPECTOFLOW.md is ${Buffer.byteLength(brain)} bytes`);
});

test('SPECTOFLOW.md: the router points at the clarify skill and knows the ledger, the cap and yolo', () => {
  assert.match(brain, /\.spectoflow\/skills\/clarify/);
  assert.match(brain, /one question at a time/i);
  assert.match(brain, /`## Decisions`/);
  assert.match(brain, /yolo/);
  assert.match(brain, /≈7 questions/);
  assert.match(brain, /Project card|the card/);
  assert.match(brain, /spectoflow context --refresh/);
  assert.match(brain, /Never impose a stack/);
});

test('clarify skill: gold-standard shape (front matter, headings in order)', () => {
  const fm = skill.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(fm, 'front matter');
  for (const k of ['name: clarify', 'description:', 'capability: intake', 'inputs:', 'outputs:', 'standard:']) assert.ok(fm[1].includes(k), k);
  const heads = [...skill.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  assert.deepStrictEqual(heads, ['When to use', 'Method', 'Output contract', 'Quality bar', 'References']);
  assert.match(skill, /^# Clarify$/m);
});

test('clarify skill: every behavior the redesign asks for is in it', () => {
  assert.match(skill, /Exactly one question per turn/);
  assert.match(skill, /recommended answer and a one-line reason/);
  assert.match(skill, /"decide"/);
  assert.match(skill, /- D-001 .* \(source: user, \d{4}-\d{2}-\d{2}\)/);
  assert.match(skill, /~~D-002 .*~~ → D-005/);
  for (const item of ['users & roles', 'data', 'business rules', 'edge cases', 'security & accounts', 'interface', 'integrations', 'non-functional', 'where it runs', 'success criteria']) assert.ok(skill.includes(item), item);
  assert.match(skill, /never show it as a checklist/i);
  assert.match(skill, /cost of uncertainty/);
  assert.match(skill, /name both rules/);
  assert.match(skill, /Stack is never imposed/);
  assert.match(skill, /usage context first/);
  assert.match(skill, /Soft cap ≈ 7/);
  assert.match(skill, /`yolo`.*no questions at all/s);
  assert.match(skill, /Project card/);
  assert.match(skill, /ask only what the code cannot answer/);
});
