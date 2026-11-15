'use strict';
/*
 * The facts a run reasons on (size, type, touches, target) come from the agent. A real run showed what happens when it does not give them:
 * an empty folder and "I want a budget app" ran as an ordinary FEATURE, and nobody said which facts were guesses. (D91.)
 *
 * Two things, both cheap and deterministic:
 *   - infer: what the PROJECT already tells. No code in it → the request builds something new (`type=new`).
 *   - assumed + hints: every fact the caller left out is listed with the value that was assumed and why, so the agent sees which of its
 *     facts were defaults and corrects them (`spectoflow next --facts …` re-plans the run); and a few plain words in the request
 *     ("fix", "login", "payment") that suggest a fact the agent did not set are pointed out. A hint never changes a fact by itself:
 *     only the agent, who understood the request, does.
 */
const workflowDetect = require('../workflow-detect');

const W = (src) => new RegExp(`(?<![\\p{L}\\d_])(?:${src})(?![\\p{L}\\d_])`, 'iu'); // a whole word, accents included (\b is ASCII-only)
const BUG = W(String.raw`fix(es|ed|ing)?|bugs?|crash(es|ed|ing)?|broken|regression|exceptions?|fails?|failing|failed|not working|doesn'?t work|typo|corrige\w*|bogu?e\w*|plante\w*|erreur|ne (marche|fonctionne) pas|cass[ée]\w*`);
const SENSITIVE = [
  ['auth', W(String.raw`(log ?in|logout|sign[- ]?(in|up)|passwords?|mot de passe|authenticat\w*|authori[sz]\w*|auth|connexion|oauth|sso|jwt|session cookies?)`)],
  ['payment', W(String.raw`(pay(ment|ments|ing)?|paiements?|checkout|stripe|paypal|invoices?|factur\w*|billing|credit card|carte bancaire)`)],
  ['secrets', W(String.raw`(secrets?|api[- ]?keys?|tokens?|credentials?|cl[ée]s? api)`)],
];

// root, request, given: the facts the caller gave (object, lowercased keys) and where they came from. → { facts, assumed, hints }
//   facts: what `infer` adds on top of `given` ({ type: 'new' } for a project with no code)
//   assumed: [{ fact, value, why }] for each of size / type / touches / target that nobody set (the engine's default applies, or the inferred value)
//   hints: [string]
function infer(root, request, given = {}, { sizeFromTask = false, targetFromProject = false, defaults } = {}) {
  const d = defaults || { size: 'standard', type: 'feature', touches: [], target: 'none' };
  const out = { facts: {}, assumed: [], hints: [] };
  const has = (k) => given[k] !== undefined && given[k] !== null && given[k] !== '';
  const text = String(request || '');
  let hasCode = true;
  try { const s = workflowDetect.scan(root); hasCode = s.sourceFiles > 0 || s.manifests.length > 0 || s.unitTests || s.infra || s.data; } catch { /* unreadable: say nothing */ }

  if (!has('type')) {
    if (!hasCode) { out.facts.type = 'new'; out.assumed.push({ fact: 'type', value: 'new', why: 'there is no code in the project yet' }); }
    else {
      out.assumed.push({ fact: 'type', value: d.type, why: 'no type given' });
      if (BUG.test(text)) out.hints.push('the request reads like a bug fix: if it is, type=bugfix (size=quick when the cause is obvious, standard when it is not)');
    }
  }
  if (!has('size') && !sizeFromTask) out.assumed.push({ fact: 'size', value: d.size, why: 'no size given' });
  if (!has('target') && !targetFromProject) out.assumed.push({ fact: 'target', value: d.target, why: 'where it runs was not given — nothing is delivered' });
  if (!has('touches')) {
    out.assumed.push({ fact: 'touches', value: 'none', why: 'nothing sensitive declared' });
    const hit = SENSITIVE.filter(([, re]) => re.test(text)).map(([k]) => k);
    if (hit.length) out.hints.push(`the request mentions ${hit.join(' / ')}: if the work touches ${hit.join(', ')}, say so with touches=${hit.join('|')} (it switches on the security review)`);
  }
  return out;
}

module.exports = { infer, BUG, SENSITIVE };
