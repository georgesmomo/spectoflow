'use strict';
/*
 * mdLite — the dashboard's tiny Markdown renderer (Agents & Skills drawer, Files preview, custom views).
 * Zero-dependency, loaded in the browser via <script> (exposes window.SpectoMd) and in node --test via
 * require, the same pattern as stats.js / commands.js.
 *
 * Safety model: the WHOLE text is HTML-escaped first (including quotes), and markup is only ever built from
 * that escaped text, so nothing a file contains can open a tag or break out of an attribute. Links are built
 * only for http:, https:, mailto: and relative URLs — never javascript:, data: or any other scheme — and
 * always open with rel="noopener noreferrer".
 */
(function (root) {
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // `u` comes from already-escaped text. Returns the URL to put in href, or null when it must not become a link.
  function safeUrl(u) {
    // Browsers drop control characters while parsing a URL ("\u0001javascript:" is "javascript:"): drop them first.
    const url = String(u).replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
    if (!url) return null;
    if (/^(https?:|mailto:)/i.test(url)) return url;
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return null;   // any other scheme: javascript:, data:, vbscript:, file:, …
    if (url.startsWith('//') || url.startsWith('\\\\')) return null;   // protocol-relative: another site, not "relative"
    return url;                                           // /path, ./path, ../path, #anchor, ?query, plain/relative.md
  }

  const anchor = (url, label) => '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';

  // Inline formatting of ONE already-escaped line. Code spans and links are set aside as placeholders while the
  // other rules run, so a rule can never rewrite markup an earlier rule produced.
  function inline(s) {
    const stash = [];
    const keep = (html) => { stash.push(html); return '\u0000' + (stash.length - 1) + '\u0000'; };
    const bold = (t) => t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/`([^`]+)`/g, (_, c) => keep('<code>' + c + '</code>'));
    s = s.replace(/\[([^\]]+)\]\(([^\s)]+)\)/g, (_, label, url) => {
      const u = safeUrl(url);
      return u ? keep(anchor(u, bold(label))) : bold(label);
    });
    s = bold(s);
    s = s.replace(/(^|[^\w"'>=\u0000])(https?:\/\/[^\s<\u0000]+)/g, (_, pre, url) => pre + keep(anchor(url, url)));
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[Number(i)]);
  }

  // opts.breaks: a line break inside a paragraph stays a line break (the chat); the default joins the lines, as Markdown does.
  function mdLite(raw, opts) {
    const joiner = opts && opts.breaks ? '<br>' : ' ';
    let text = String(raw || '').replace(/\u0000/g, '');
    // 1) strip YAML front-matter (between the first two '---' lines), if present
    const lines0 = text.split('\n');
    if (lines0[0] && lines0[0].trim() === '---') {
      let end = -1;
      for (let i = 1; i < lines0.length; i++) { if (lines0[i].trim() === '---') { end = i; break; } }
      if (end !== -1) text = lines0.slice(end + 1).join('\n');
    }
    text = text.replace(/^\n+/, '');
    if (!text.trim()) return '<pre>(empty file)</pre>';
    // 2) escape HTML — everything below builds markup only from this escaped text
    text = escHtml(text);
    // 3) convert a small markdown subset to HTML
    const lines = text.split('\n');
    let html = '', inCode = false, codeBuf = [], listBuf = [], listTag = 'ul', paraBuf = [];
    const flushPara = () => { if (paraBuf.length) { html += '<p>' + paraBuf.join(joiner) + '</p>'; paraBuf = []; } };
    const flushList = () => { if (listBuf.length) { html += '<' + listTag + '>' + listBuf.map((x) => '<li>' + x + '</li>').join('') + '</' + listTag + '>'; listBuf = []; } };
    for (const line of lines) {
      if (/^\s*```/.test(line)) {
        if (!inCode) { flushPara(); flushList(); inCode = true; codeBuf = []; }
        else { html += '<pre><code>' + codeBuf.join('\n') + '</code></pre>'; inCode = false; }
        continue;
      }
      if (inCode) { codeBuf.push(line); continue; }
      const h = line.match(/^(#{1,3})\s+(.*)$/);
      if (h) { flushPara(); flushList(); const lvl = h[1].length; html += `<h${lvl}>${inline(h[2])}</h${lvl}>`; continue; }
      const li = line.match(/^\s*-\s+(.*)$/);
      if (li) { flushPara(); if (listBuf.length && listTag !== 'ul') flushList(); listTag = 'ul'; listBuf.push(inline(li[1])); continue; }
      const ol = line.match(/^\s*\d{1,3}[.)]\s+(.*)$/);
      if (ol) { flushPara(); if (listBuf.length && listTag !== 'ol') flushList(); listTag = 'ol'; listBuf.push(inline(ol[1])); continue; }
      if (line.trim() === '') { flushPara(); flushList(); continue; }
      flushList(); paraBuf.push(inline(line));
    }
    flushPara(); flushList();
    if (inCode && codeBuf.length) html += '<pre><code>' + codeBuf.join('\n') + '</code></pre>';
    return html || '<pre>' + text + '</pre>';
  }

  const api = { escHtml, mdLite, safeUrl };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SpectoMd = api;
})(typeof window !== 'undefined' ? window : globalThis);
