'use strict';
/*
 * Merge a freshly built DOM subtree into the live page, touching only what differs (D91). The dashboard re-renders from the project's
 * state after every change an agent makes; building the markup again is cheap, but swapping it in node by node is what made the page blink
 * (bars counting up from 0, animations restarting, scroll and hover lost). patchKids(live, fresh) leaves an identical subtree exactly as
 * it is, updates text and attributes in place where only those changed, and replaces a node only when it really is a different one.
 *
 * A node that carries an event listener is reused only when it is IDENTICAL to its replacement — its handler closes over what it shows —
 * and replaced whole when it differs, so no stale handler survives a refresh. The listener flag comes from the addEventListener patch
 * below (and from the `on…` properties). Form controls and buttons are never patched in place for the same reason.
 *
 * A classic script, loaded before app.js; also loadable on its own in a test page.
 */
(function () {
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function () { try { if (this && this.nodeType === 1) this.__sfL = 1; } catch (_) { /* a frozen node */ } return add.apply(this, arguments); };
})();
const LISTEN_PROPS = ['onclick', 'onchange', 'oninput', 'onkeydown', 'onkeyup', 'onsubmit', 'onmousedown', 'onmouseenter', 'onfocus', 'onblur'];
const hasListeners = (n) => !!n.__sfL || LISTEN_PROPS.some((k) => typeof n[k] === 'function');
const NO_PATCH_IN_PLACE = /^(INPUT|TEXTAREA|SELECT|IFRAME|CANVAS|BUTTON)$/;
function patchAttrs(live, fresh, skip) {
  for (const a of [...live.attributes]) if (a.name !== skip && !fresh.hasAttribute(a.name)) live.removeAttribute(a.name);
  for (const a of [...fresh.attributes]) if (a.name !== skip && live.getAttribute(a.name) !== a.value) live.setAttribute(a.name, a.value);
}
function patchKids(live, fresh) {
  const lk = [...live.childNodes], fk = [...fresh.childNodes];
  for (let i = 0; i < fk.length; i++) {
    const l = lk[i], f = fk[i];
    if (!l) { live.appendChild(f); continue; }
    if (l.isEqualNode(f)) continue;
    if (l.nodeType === 3 && f.nodeType === 3) { l.nodeValue = f.nodeValue; continue; }
    if (l.nodeType === 1 && f.nodeType === 1 && l.tagName === f.tagName && l.namespaceURI === f.namespaceURI && !hasListeners(l) && !hasListeners(f) && !NO_PATCH_IN_PLACE.test(l.tagName)) { patchAttrs(l, f); patchKids(l, f); continue; }
    live.replaceChild(f, l);
  }
  for (let j = lk.length - 1; j >= fk.length; j--) live.removeChild(lk[j]);
}
