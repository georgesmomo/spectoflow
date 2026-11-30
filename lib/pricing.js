'use strict';
/*
 * What a token of each kind costs, relative to an uncached input token (D97c). Anthropic's published multipliers are
 * output 5×, cache read 0.1×, 5-minute cache write 1.25×, 1-hour cache write 2× — but a single constant for the cache-read
 * ratio was wrong on a real project: for `claude-fable-5-2` Claude Code's own cost breakdown matched
 * input $8 / output $40 / cache read $0.20 / 1-hour write $16 per million tokens exactly, i.e. cache read 0.025×, not 0.1×.
 * A fixed ratio therefore misprices a cache-heavy session (96% of the tokens of an agent run are cache re-reads) by a factor
 * of four on its largest part. So the ratios are, in this order:
 *
 *   learned   from the runs that reported a cost breakdown (Claude Code's `result.modelUsage`: tokens and USD per model).
 *             Each report is one equation  cost = a·(in + 5·out) + b·cacheRead + c·W   (W = 1.25·write5m + 2·write1h, output
 *             kept at 5× — identical across the Claude models), so the sufficient statistics of a least-squares fit are kept
 *             per model (`runtime.usage.fit[model]`, a dozen numbers, bounded) and solved on demand. The fit is used only
 *             when it is well determined (≥ 4 reports, positive, plausible ratios, residual ≈ 0) — never trusted blindly.
 *   family    constants per model family, below, for a model nothing was learned for.
 *   default   the published multipliers.
 *
 * Pure: no I/O.
 */

const DEFAULT_RATIOS = Object.freeze({ output: 5, cacheRead: 0.1, write5m: 1.25, write1h: 2 });
// Observed, not guessed: each entry says where the figure comes from. Add one only from a real cost breakdown.
const FAMILIES = [
  { match: /fable/i, ratios: { cacheRead: 0.025 }, source: 'claude-fable-5-2: Claude Code cost breakdown, carnet-prets-5 (D97c) — $8 in, $40 out, $0.20 cache read, $16 1-hour write per million' },
];

const isNum = (v) => typeof v === 'number' && isFinite(v);
const nz = (v) => (isNum(v) && v > 0 ? v : 0);

function familyRatios(model) {
  const m = typeof model === 'string' ? model : '';
  const hit = FAMILIES.find((f) => f.match.test(m));
  return { ...DEFAULT_RATIOS, ...(hit ? hit.ratios : {}), learned: false, family: !!hit };
}

// ---- the weighted size of a usage: the unit price times this is its cost --------------------------------------------

function cacheWrites(t) {
  const total = nz(t && t.cacheCreationTokens);
  const w1h = Math.min(nz(t && t.cacheCreation1hTokens), total);
  return { w1h, w5m: total - w1h };
}
function weighted(t, ratios) {
  const r = ratios || DEFAULT_RATIOS;
  const w = cacheWrites(t);
  return nz(t && t.inputTokens) + r.output * nz(t && t.outputTokens) + r.cacheRead * nz(t && t.cacheReadTokens) + r.write5m * w.w5m + r.write1h * w.w1h;
}

// ---- learning the ratios --------------------------------------------------------------------------------------------

const MAX_FIT_MODELS = 20;
const MIN_REPORTS = 4;
const emptyFit = () => ({ n: 0, a: [0, 0, 0, 0, 0, 0], b: [0, 0, 0], yy: 0 });

// One report → the feature vector (millions of weighted units) and the cost, or null when it cannot be one.
function features(s) {
  if (!s || !isNum(s.costUsd) || !(s.costUsd > 0)) return null;
  const w = cacheWrites(s);
  const x = [(nz(s.inputTokens) + 5 * nz(s.outputTokens)) / 1e6, nz(s.cacheReadTokens) / 1e6, (1.25 * w.w5m + 2 * w.w1h) / 1e6];
  return x.some((v) => v > 0) ? { x, y: s.costUsd } : null;
}
// Add one report ({ inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, cacheCreation1hTokens, costUsd }) to a model's fit.
function fitAdd(fit, sample) {
  const f = features(sample);
  if (!f) return fit || null;
  const t = fit && Array.isArray(fit.a) && Array.isArray(fit.b) ? fit : emptyFit();
  const { x, y } = f;
  t.n = (t.n || 0) + 1;
  t.a = [t.a[0] + x[0] * x[0], t.a[1] + x[0] * x[1], t.a[2] + x[0] * x[2], t.a[3] + x[1] * x[1], t.a[4] + x[1] * x[2], t.a[5] + x[2] * x[2]];
  t.b = [t.b[0] + x[0] * y, t.b[1] + x[1] * y, t.b[2] + x[2] * y];
  t.yy = (t.yy || 0) + y * y;
  return t;
}

// Solve the 3×3 normal equations → [a, b, c] or null (singular).
function solve3(A, B) {
  const m = [[A[0], A[1], A[2], B[0]], [A[1], A[3], A[4], B[1]], [A[2], A[4], A[5], B[2]]];
  const scale = Math.max(...m.map((r) => Math.max(...r.slice(0, 3).map(Math.abs)))) || 1;
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    if (Math.abs(m[p][c]) < scale * 1e-9) return null;
    [m[c], m[p]] = [m[p], m[c]];
    for (let r = c + 1; r < 3; r++) { const k = m[r][c] / m[c][c]; for (let j = c; j < 4; j++) m[r][j] -= k * m[c][j]; }
  }
  const x = [0, 0, 0];
  for (let r = 2; r >= 0; r--) { let s = m[r][3]; for (let j = r + 1; j < 3; j++) s -= m[r][j] * x[j]; x[r] = s / m[r][r]; }
  return x.every(isNum) ? x : null;
}

// → { cacheRead, write5m, write1h, output, learned:true, reports } when the fit is well determined, else null.
function fitSolve(fit) {
  if (!fit || !(fit.n >= MIN_REPORTS) || !Array.isArray(fit.a) || fit.a.length !== 6 || !Array.isArray(fit.b) || fit.b.length !== 3) return null;
  const c = solve3(fit.a, fit.b);
  if (!c) return null;
  const [a, b, w] = c;
  if (!(a > 0) || !(w > 0) || !(b >= 0)) return null;
  const cacheRead = b / a, scale = w / a;
  if (cacheRead < 0.005 || cacheRead > 0.6 || scale < 0.5 || scale > 2) return null; // not a plausible price list
  // Residual of the least squares, from the statistics alone: ≈ 0 when the cost really is this linear in the tokens.
  const rss = fit.yy - 2 * (c[0] * fit.b[0] + c[1] * fit.b[1] + c[2] * fit.b[2]) + (c[0] * (c[0] * fit.a[0] + c[1] * fit.a[1] + c[2] * fit.a[2]) + c[1] * (c[0] * fit.a[1] + c[1] * fit.a[3] + c[2] * fit.a[4]) + c[2] * (c[0] * fit.a[2] + c[1] * fit.a[4] + c[2] * fit.a[5]));
  if (!(fit.yy > 0) || rss / fit.yy > 1e-3) return null;
  return { output: 5, cacheRead, write5m: 1.25 * scale, write1h: 2 * scale, learned: true, reports: fit.n };
}

// The ratios to price `model` with: learned from this project's own reports, else its family's, else the published ones.
function ratiosFor(rt, model) {
  const fit = model && rt && rt.usage && rt.usage.fit && rt.usage.fit[model];
  return fitSolve(fit) || familyRatios(model);
}

// Bounded storage: past MAX_FIT_MODELS the model with the fewest reports goes (never the one just updated).
function boundFits(table, keep) {
  const keys = Object.keys(table);
  if (keys.length <= MAX_FIT_MODELS) return;
  keys.filter((k) => k !== keep).sort((a, b) => (table[a].n || 0) - (table[b].n || 0)).slice(0, keys.length - MAX_FIT_MODELS).forEach((k) => { delete table[k]; });
}

module.exports = { DEFAULT_RATIOS, FAMILIES, MIN_REPORTS, familyRatios, weighted, cacheWrites, fitAdd, fitSolve, ratiosFor, boundFits };
