'use strict';
// Test fixture: a fake agent for the flow orchestrator. It reads the prompt it is given (the last argument) and, by
// STF_FLOW, behaves like an agent that
//   ask     the intake step ends its first run on a question, and — once the prompt carries the user's answer — reports a summary
//   reject  is a reviewer that finds a defect (ends with REJECTED: …) until the step has been sent back once
//   report  always finishes with a summary and an artifact
const prompt = process.argv[process.argv.length - 1] || '';
const mode = process.env.STF_FLOW || 'report';
const role = (prompt.match(/capability: (\w+)/) || [])[1] || 'agent';
const say = (kind, msg) => process.stdout.write(`::spectoflow role=${role} kind=${kind} msg=${msg}\n`);

process.stdout.write('reading the project\n');
if (mode === 'ask' && role === 'intake' && !/The user already answered/.test(prompt)) {
  process.stdout.write('I need one thing before I can go on.\nWhich database should it use?\n');
} else if (mode === 'reject' && role === 'quality' && !/sent back/.test(prompt)) {
  process.stdout.write('Found a defect in the login handler.\nREJECTED: the SQL is built from user input\n');
} else {
  say('summary', /Postgres/.test(prompt) ? 'Used Postgres as the user said' : `Did the ${role} work`);
  say('artifact', 'src/index.js');
  process.stdout.write('all good\n');
}
