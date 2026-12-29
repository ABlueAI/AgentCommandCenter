'use strict';

// S81 (docs/COMPOSER-V1.md V2: "chips show repo, tier and model, each changeable or auto"): what Blue
// picked on the message box's chips, as one line the Composer reads under his words.
//
//   pickLine(picks, { repos })   { ok: true, line } (line is '' when every chip is on auto), or
//                                { ok: false, detail } naming the pick that was refused
//
// Main builds the line, never the window: the safe-phrase check compares Blue's words whole, so a
// line added before that check would hide a phrase typed over two lines (composer-send.js checks his
// words first and adds this line after).
//
// A pick is a wish, not an approval. The dispatch server still decides: Tier 2 waits for start,
// Tier 3 for the safe phrase, a sensitive path is Tier 3 whatever is picked, and the model rule holds.

const { modelRule } = require('./dispatch-policy');

const TIERS = Object.freeze({
  1: 'tier 1 (starts by itself), unless the work needs a higher one',
  2: 'tier 2 (waits for my "start"), unless the work needs a higher one',
  3: 'tier 3 (waits for my safe phrase)',
});
const MODELS = Object.freeze({ 'opus-5.5': 'Opus 5.5', 'sonnet-5.5': 'Sonnet 5.5' });
const KEYS = ['repo', 'tier', 'model'];
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function pickLine(picks, deps) {
  if (picks === undefined || picks === null) return { ok: true, line: '' };
  if (typeof picks !== 'object' || Array.isArray(picks) || Object.keys(picks).some((k) => !KEYS.includes(k))) {
    return { ok: false, detail: 'the picks could not be read' };
  }
  const chosen = {};
  for (const k of KEYS) {
    const v = picks[k];
    if (v === undefined || v === 'auto') continue;
    if (typeof v !== 'string') return { ok: false, detail: `the ${k} could not be read` };
    chosen[k] = v;
  }
  const parts = [];
  if (chosen.repo !== undefined) {
    let rail;
    try { rail = deps.repos(); } catch { return { ok: false, detail: 'the list of repositories could not be read' }; }
    // The rail's own names only, so nothing but a repository's name can reach the line.
    if (!Array.isArray(rail) || !rail.includes(chosen.repo) || !/^[A-Za-z0-9_.-]{1,100}$/.test(chosen.repo)) {
      return { ok: false, detail: 'that repository is not on the rail any more' };
    }
    parts.push(`repo ${chosen.repo}`);
  }
  if (chosen.tier !== undefined) {
    if (!has(TIERS, chosen.tier)) return { ok: false, detail: 'that tier is not one Mako has' };
    parts.push(TIERS[chosen.tier]);
  }
  if (chosen.model !== undefined) {
    if (!has(MODELS, chosen.model) || modelRule({ provider: 'claude', model: chosen.model })) {
      return { ok: false, detail: 'the model rule does not allow that model' };
    }
    parts.push(`model ${MODELS[chosen.model]} (${chosen.model})`);
  }
  return { ok: true, line: parts.length ? `My picks for this message: ${parts.join('; ')}.` : '' };
}

module.exports = { pickLine, TIERS, MODELS };
