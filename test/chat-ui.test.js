'use strict';
// D98a — the chat page: the logic that decides (keys, how a live event folds into an answer, which messages show, the terminal text), the
// markup the script needs, the six languages, the viewer preferences, and the one "no blinking" rule that can be checked without a browser.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const SC = require('../lib/dashboard/public/chat-logic');
const md = require('../lib/dashboard/public/md-lite');

const PUB = path.join(__dirname, '..', 'lib', 'dashboard', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const LANGS = ['en', 'fr', 'es', 'de', 'pt', 'it'];
const I = new Function(`${read('i18n.js')}\nreturn I18N;`)();
const key = (o) => ({ key: 'x', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, keyCode: 0, ...o });

test('Enter sends, Shift+Enter is a new line, Ctrl/Cmd+Enter still sends', () => {
  assert.strictEqual(SC.composerKey(key({ key: 'Enter' })), 'send');
  assert.strictEqual(SC.composerKey(key({ key: 'Enter', shiftKey: true })), 'newline');
  assert.strictEqual(SC.composerKey(key({ key: 'Enter', ctrlKey: true })), 'send');
  assert.strictEqual(SC.composerKey(key({ key: 'Enter', metaKey: true })), 'send');
  assert.strictEqual(SC.composerKey(key({ key: 'a' })), 'none');
});

test('an input method that is composing never sends (Enter confirms the word)', () => {
  assert.strictEqual(SC.composerKey(key({ key: 'Enter', isComposing: true })), 'none');
  assert.strictEqual(SC.composerKey(key({ key: 'Enter', keyCode: 229 })), 'none', 'Safari reports 229 after compositionend');
  assert.strictEqual(SC.composerKey(key({ key: 'Enter' }), { composing: true }), 'none');
  assert.strictEqual(SC.composerKey(key({ key: 'ArrowUp', isComposing: true }), { value: '', hasHistory: true }), 'none');
});

test('up arrow recalls the last message, only on an empty box and only when there is one', () => {
  assert.strictEqual(SC.composerKey(key({ key: 'ArrowUp' }), { value: '', hasHistory: true }), 'recall');
  assert.strictEqual(SC.composerKey(key({ key: 'ArrowUp' }), { value: 'typing', hasHistory: true }), 'none');
  assert.strictEqual(SC.composerKey(key({ key: 'ArrowUp' }), { value: '', hasHistory: false }), 'none');
  assert.strictEqual(SC.composerKey(key({ key: 'ArrowUp', shiftKey: true }), { value: '', hasHistory: true }), 'none');
  let h = [];
  h = SC.pushHistory(h, '  first '); h = SC.pushHistory(h, 'first'); h = SC.pushHistory(h, ''); h = SC.pushHistory(h, 'second');
  assert.deepStrictEqual(h, ['first', 'second']);
  for (let i = 0; i < 50; i++) h = SC.pushHistory(h, 'm' + i, 30);
  assert.strictEqual(h.length, 30); assert.strictEqual(h.at(-1), 'm49');
});

test('a live answer: text is typed into one block, a new block starts when asked, thinking and tools get their own segment', () => {
  const t = SC.newTurn('r1');
  SC.applyDelta(t, { kind: 'thinking', text: '', start: true });
  SC.applyDelta(t, { kind: 'thinking', text: 'let me see' });
  SC.applyDelta(t, { kind: 'tool', id: 'a', name: 'Read', target: '' });
  SC.applyDelta(t, { kind: 'tool', id: 'a', name: 'Read', target: 'src/x.js' });
  assert.deepStrictEqual(t.segments.map((s) => s.type), ['thinking', 'tool']);
  assert.strictEqual(t.segments[1].target, 'src/x.js'); assert.strictEqual(t.segments[1].status, 'running');
  assert.strictEqual(SC.turnPhase(t), 'tool');
  SC.applyDelta(t, { kind: 'tool-result', id: 'a', ok: true, text: 'content' });
  assert.deepStrictEqual([t.segments[1].status, t.segments[1].output], ['ok', 'content']);
  assert.strictEqual(SC.turnPhase(t), 'text', 'between steps it is waiting for words');
  SC.applyDelta(t, { kind: 'text', text: '', start: true });
  assert.strictEqual(t.segments.length, 2, 'an empty block draws nothing yet');
  SC.applyDelta(t, { kind: 'text', text: 'Hel' }); SC.applyDelta(t, { kind: 'text', text: 'lo' });
  assert.strictEqual(t.segments[2].text, 'Hello');
  SC.applyDelta(t, { kind: 'tool', id: 'b', name: 'Bash', target: 'npm test' });
  SC.applyDelta(t, { kind: 'tool-result', id: 'b', ok: false, text: 'boom' });
  assert.strictEqual(t.segments[3].status, 'error');
  SC.applyDelta(t, { kind: 'text', text: 'Next', start: true });
  assert.deepStrictEqual(t.segments.filter((s) => s.type === 'text').map((s) => s.text), ['Hello', 'Next']);
  const revs = t.segments.map((s) => s.rev); SC.applyDelta(t, { kind: 'text', text: '!' });
  assert.deepStrictEqual(t.segments.map((s) => s.rev).map((r, i) => r - revs[i]), [0, 0, 0, 0, 1], 'only the changed segment moves on (the page redraws only that one)');
  // garbage in, nothing out
  assert.doesNotThrow(() => { SC.applyDelta(t, null); SC.applyDelta(t, { kind: 'nope' }); SC.applyDelta(t, { kind: 'tool-result', id: 'zzz' }); SC.applyDelta(null, { kind: 'text', text: 'x' }); });
});

test('the kept answer rebuilds as a finished turn: the steps, then the words', () => {
  const t = SC.turnFromMessage({ runId: 'r2', text: 'Done.', steps: [{ name: 'Read', target: 'a' }, { name: 'Bash', target: 'npm test', ok: false }], stepsTotal: 41 });
  assert.deepStrictEqual(t.segments.map((s) => s.type + ':' + (s.status || '')), ['tool:ok', 'tool:error', 'text:']);
  assert.strictEqual(t.stepsTotal, 41); assert.ok(t.segments[0].kept);
  assert.deepStrictEqual(SC.turnFromMessage({ text: '', steps: [] }).segments, []);
});

test('tool families, ANSI, the terminal text', () => {
  assert.deepStrictEqual(['Read', 'Edit', 'MultiEdit', 'Write', 'Bash', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'Task', 'mcp__x__y'].map(SC.toolKind), ['read', 'edit', 'edit', 'edit', 'run', 'search', 'search', 'web', 'web', 'agent', 'other']);
  assert.strictEqual(SC.stripAnsi('\u001b[1;32mok\u001b[0m\r\nnext\u001b]0;title\u0007'), 'ok\r\nnext');
  assert.strictEqual(SC.terminalLine({ kind: 'tool', name: 'Read', target: 'a.js' }), '● Read a.js\n');
  const long = Array.from({ length: 30 }, (_, i) => 'line ' + i).join('\n');
  const r = SC.terminalLine({ kind: 'tool-result', ok: false, text: long });
  assert.match(r, /^ {2}line 0\n/); assert.match(r, /\(18 more lines\)\n {2}✗ failed\n$/);
  assert.strictEqual(SC.terminalLine({ kind: 'text', text: 'x' }), '');
  const big = 'x\n'.repeat(SC.TERM_MAX);
  assert.ok(SC.trimTerminal(big).length <= SC.TERM_MAX + 3);
  assert.strictEqual(SC.trimTerminal('short'), 'short');
});

test('which messages show: the kept answer in the chat (never in the journal), older ones merge without duplicates', () => {
  assert.strictEqual(SC.isShownMessage({ kind: 'agent-text', text: '  ' }), false);
  assert.strictEqual(SC.isShownMessage({ kind: 'agent-text', text: 'hi' }), true);
  assert.strictEqual(SC.isShownMessage({ kind: 'agent-text', text: '', steps: [{ name: 'Read' }] }), true);
  assert.strictEqual(SC.isShownMessage({ kind: 'status', text: 'finished' }), true);
  assert.strictEqual(SC.isJournalMessage({ kind: 'agent-text', text: 'hi' }), false);
  assert.strictEqual(SC.isJournalMessage({ kind: 'status', text: 'x' }), true);
  const merged = SC.mergeOlder([{ id: 'c' }, { id: 'd' }], [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
  assert.deepStrictEqual(merged.map((m) => m.id), ['a', 'b', 'c', 'd']);
});

test('markdown for the chat: line breaks stay, numbered lists work, code blocks come out as <pre><code>, nothing can inject', () => {
  assert.strictEqual(md.mdLite('a\nb', { breaks: true }), '<p>a<br>b</p>');
  assert.strictEqual(md.mdLite('a\nb'), '<p>a b</p>', 'the default is still Markdown\'s');
  assert.strictEqual(md.mdLite('1. one\n2) two'), '<ol><li>one</li><li>two</li></ol>');
  assert.strictEqual(md.mdLite('- a\n1. b'), '<ul><li>a</li></ul><ol><li>b</li></ol>');
  assert.strictEqual(md.mdLite('```js\nlet a = "<b>"\n```'), '<pre><code>let a = &quot;&lt;b&gt;&quot;</code></pre>');
  assert.ok(!/<script/i.test(md.mdLite('<script>alert(1)</script> [x](javascript:alert(1))', { breaks: true })));
});

// ---- the page --------------------------------------------------------------------------------------------------------------------------

test('the page wires the scripts in order, both surfaces, and drops the static empty state (the script draws it, with suggestions)', () => {
  const html = read('index.html');
  const at = (s) => html.indexOf(s);
  assert.ok(at('/chat-logic.js') > at('/md-lite.js') && at('/chat-ui.js') > at('/chat-logic.js') && at('/chat-ui.js') < at('/app.js'));
  for (const id of ['chatFab', 'chat', 'chatOpenPage', 'chatExpand', 'chatFull', 'chatClose', 'chatLog', 'chatTerm', 'chatTermWrap', 'chatJump', 'runPrompt', 'runBtn', 'chatTabLog', 'chatTabTerm', 'chatTabTermWrap', 'chatTabJump', 'tabRunPrompt', 'tabRunBtn', 'widgetChatStatus', 'tabChatStatus'])
    assert.ok(html.includes(`id="${id}"`), id);
  assert.strictEqual((html.match(/data-chat-mode="terminal"/g) || []).length, 2, 'a Chat | Terminal toggle per surface');
  assert.strictEqual((html.match(/data-mic/g) || []).length, 2, 'a mic per composer');
  assert.ok(!html.includes('data-i18n-html="chat.idle"'));
  assert.strictEqual((html.match(/class="chat-phase"/g) || []).length, 2);
  assert.match(html, /id="chatTabLog" role="log"/);
});

test('app.js hands the chat to chat-ui.js: no second copy of the log code, the new events, Enter handled in one place', () => {
  const app = read('app.js'), ui = read('chat-ui.js');
  for (const fn of ['renderChatLog', 'bubble', 'appendRaw', 'setChat', 'idleBlock', 'stateFor', 'isShownMessage']) assert.ok(!new RegExp(`^function ${fn}\\b`, 'm').test(app), `${fn} lives in chat-ui.js`);
  assert.match(app, /m\.type==='run-delta'\) return chatRunDelta\(m\)/);
  assert.match(app, /chatRunStart\(m\)/); assert.match(app, /chatRunEnd\(m\)/); assert.match(app, /chatRunLine\(m\)/);
  assert.match(app, /^chatInit\(\);/m);
  assert.ok(!/addEventListener\('keydown',e=>\{ if\(\(e\.metaKey\|\|e\.ctrlKey\)&&e\.key==='Enter'\)doRun/.test(app), 'the old Ctrl+Enter-only handlers are gone');
  assert.match(app, /chatAfterSend\(promptEl,raw\)/);
  assert.match(app, /isJournalMessage/, 'the journal never lists the kept answers');
  assert.match(ui, /SC\.composerKey/);
  assert.match(ui, /if \(e\.defaultPrevented\) return;/, 'a key the slash menu took (Enter picks a command) is not also a send');
});

test('"no blinking": a delta never rebuilds the log; the live answer is one element updated in place, the log is appended to and prepended to', () => {
  const ui = read('chat-ui.js');
  const live = ui.slice(ui.indexOf('function chatRunDelta'), ui.indexOf('function chatRunLine'));
  assert.ok(!/innerHTML\s*=\s*''/.test(live) && !/textContent\s*=\s*''/.test(live), 'a delta does not clear anything');
  assert.match(ui, /requestAnimationFrame/, 'redraws are batched to one per frame');
  assert.match(ui, /n\.__sig !== sig/, 'a segment is redrawn only when its revision moved');
  const render = ui.slice(ui.indexOf('function renderChatLog'), ui.indexOf('function insertMessage'));
  assert.ok((render.match(/container\.innerHTML = ''/g) || []).length === 1 && /reset/.test(render), 'the log is cleared only when the server replaced it (clear / summarize)');
  assert.match(ui, /container\.scrollTop = prevTop \+ \(container\.scrollHeight - prevH\)/, 'loading older messages keeps the message you were reading in place');
  assert.match(ui, /IntersectionObserver/);
});

test('every string the chat uses exists in the six languages, with its placeholders; French keeps its accents; no gradients', () => {
  const ui = read('chat-ui.js'), html = read('index.html');
  const keys = new Set();
  for (const m of ui.matchAll(/\bt\('([A-Za-z0-9_.]+)'/g)) keys.add(m[1]);
  for (const m of ui.matchAll(/\bt\(([a-z]+) \? '([A-Za-z0-9_.]+)' : (?:[a-z.=]+ \? '([A-Za-z0-9_.]+)' : )?'([A-Za-z0-9_.]+)'/g)) [m[2], m[3], m[4]].filter(Boolean).forEach((k) => keys.add(k));
  for (const m of ui.matchAll(/'(chat\.[A-Za-z0-9_.]+)'/g)) keys.add(m[1]);
  for (const m of html.matchAll(/data-i18n(?:-title|-ph|-aria|-html)?="(chat\.[A-Za-z0-9_.]+)"/g)) keys.add(m[1]);
  for (const kind of ['read', 'edit', 'run', 'search', 'web', 'agent', 'other']) for (const f of ['run', 'done']) keys.add(`chat.tool.${kind}.${f}`); // built as 'chat.tool.' + kind + …
  for (const k of ['where', 'next', 'tests', 'review']) { keys.add('chat.sug.' + k); keys.add('chat.sug.' + k + '.p'); }
  for (const k of [...keys]) if (k.endsWith('.')) keys.delete(k);
  assert.ok(keys.size > 50, `found ${keys.size} keys`);
  for (const lang of LANGS) {
    for (const k of keys) assert.ok(I[lang][k], `${lang} is missing ${k}`);
    assert.ok(I[lang]['chat.steps'].includes('{n}') && I[lang]['chat.stepsMore'].includes('{n}'), lang);
    assert.ok(I[lang]['chat.tool.other.run'].includes('{name}') && I[lang]['chat.tool.other.done'].includes('{name}'), lang);
    assert.ok(I[lang]['chat.term.failed'].includes('{code}'), lang);
    assert.ok(/Enter|Entrée|Intro|Invio/.test(I[lang]['chat.inputPlaceholder']) && /Shift|Maj|Mayús|Umschalt|Maiusc/.test(I[lang]['chat.inputPlaceholder']), `${lang}: the placeholder says how to send and how to break the line`);
  }
  assert.match(I.fr['chat.sug.title'], /Que puis-je faire pour vous \?/); assert.match(I.fr['chat.mic.denied'], /accès/); assert.match(I.fr['chat.thinking'], /Réflexion/);
  assert.ok(!/gradient\(/.test(read('chat-ui.js')) && !/gradient\(/.test(fs.readFileSync(path.join(PUB, 'styles.css'), 'utf8').split('Chat (D98a)')[1]), 'flat fills only');
});

test('the widget has sizes and a fullscreen, the bubble is always there, and the viewer preferences are known', () => {
  const css = read('styles.css');
  assert.match(css, /\.chat\[data-size="large"\][^}]*720px/); assert.match(css, /\.chat\[data-size="full"\]/);
  assert.match(css, /body\.chat-full \.chat-fab \{ display:none/);
  assert.ok(!/\.chat-fab[^{]*\{[^}]*display:\s*none/.test(css.replace(/body\.chat-full \.chat-fab \{ display:none; \}/, '')), 'nothing else hides the bubble');
  const prefs = require('../lib/prefs');
  assert.ok(prefs.KEYS.includes('chatSize') && prefs.KEYS.includes('chatMode'));
});

// Found in the integrated browser QA (rc6): the widget's 1-row composer clipped the long placeholder (a stray scrollbar arrow), and a command card with a
// long command (`gh auth login --hostname …`) made its bubble wider than the log — a horizontal scrollbar on the whole chat.
test('the widget composer has a short placeholder that fits one line in every language, and a long command never widens the chat', () => {
  assert.match(read('index.html'), /id="runPrompt"[^>]*data-i18n-ph="chat\.inputPlaceholderShort"/, 'the narrow widget uses the short text; the Chat page keeps the long one');
  assert.match(read('index.html'), /id="tabRunPrompt"[^>]*data-i18n-ph="chat\.inputPlaceholder"/);
  for (const lang of LANGS) assert.ok(I[lang]['chat.inputPlaceholderShort'].length <= 44, `${lang}: ${I[lang]['chat.inputPlaceholderShort'].length} characters`);
  const css = read('cmd-ui.css');
  const rule = css.split('\n').find((l) => l.startsWith('.k-suggest .bubble'));
  assert.ok(rule && /max-width:\s*100%/.test(rule) && /min-width:\s*0/.test(rule), 'the bubble of a command card is capped to the chat width');
});
