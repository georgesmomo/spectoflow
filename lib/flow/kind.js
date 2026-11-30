'use strict';
/*
 * Which steps are DESIGN steps and which are CHECK / BUILD steps (D97d) — by capability, never by name, so a user's own step and a renamed one
 * are classed the same way. A design step defines what is built (intake, research, analysis, architecture, planning, design): once the work
 * it frames has started it cannot catch up without redoing it, so switched on late it waits for the next request. Everything else
 * (implementation, testing, security, quality, operations, a step with no capability) checks or builds on what exists and can be run
 * afterwards, for the code as it is now.
 */
const DESIGN_CAPS = new Set(['intake', 'research', 'analysis', 'architecture', 'planning', 'design']);

const kindOf = (node) => (node && node.cap && DESIGN_CAPS.has(node.cap) ? 'design' : 'check');
// Deliver is the one check / build step a catch-up never repeats by itself: the agent chooses (`next` offers it).
const isDeliver = (node) => !!node && (node.profile === 'deliver' || node.cap === 'operations' || node.skill === 'deploy');

module.exports = { DESIGN_CAPS, kindOf, isDeliver };
