'use strict';
// D100c: the hub's landing page keeps the theme in localStorage (it has no project config) and used to apply it from hub.js, at the end of the
// body — after the first paint, so someone who chose light saw the dark page first. This tiny script is loaded from <head>, blocking, so the
// attribute is set before anything is painted. Nothing else lives here.
(function () {
  try {
    var s = localStorage.getItem('spf-theme');
    if (s === 'light' || s === 'dark') document.documentElement.setAttribute('data-theme', s);
  } catch (e) { /* storage blocked: the page's own default stays */ }
})();
