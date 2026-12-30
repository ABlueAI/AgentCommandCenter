'use strict';
// S91, issue #666 part 3: the weekly sample of 20 claims, drawn from the Composer's event log.
//
// claim-check.js draws, stores and scores a sample; this module gives it the week's claims. The
// evening summary (daily-notes.js) asks for its line; the first one written after a week has ended
// (Monday to Sunday, UTC) draws that week's sample from every claim the workers' receipts made in it, and stores
// it in Mako's own data folder, so later summaries, and a restart, show the same one. Blue scores it
// (BLUE-CHECKLIST.md step 107); until then the line says "not scored".
//
// Nothing is hidden: a log that can't be read, a report or record in it that can't, a blank claim left
// out, or fewer than 20 claims is in the line. The claims' own words stay in the sample file: the line carries only numbers and reasons.
// A sample is never drawn from a log that couldn't be read whole; the next evening tries again.

const nodePath = require('path');
const crypto = require('crypto');
const { parseLogText, LOG_FILE, MAX_LOG_BYTES } = require('./event-log');
const cc = require('./claim-check');

const DAY = 24 * 60 * 60 * 1000;
// event-log.js archive(): the log it moved aside, named by the UTC time of the move.
const ARCHIVE = /^event-log\.(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.jsonl$/;

// The week before the one `now` is in: { week, from, to } in ms, `to` excluded.
function lastWeek(now) {
  const d = new Date(now);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const to = midnight - ((d.getUTCDay() || 7) - 1) * DAY;
  return { week: cc.weekOf(new Date(to - DAY)), from: to - 7 * DAY, to };
}

// The claims of one log's receipts between `from` and `to`, added to `found`. The log can hold one
// receipt twice in a turn: read, then a read that failed for a moment, then read again. So a pane's turn
// remembers the receipts already taken, and it counts as unreadable only when none was read and its
// last read failed. A turn ends when the pane starts anew or gets another message, never on an
// interrupt. Pane ids start again with each Mako, and a log is moved aside only when Mako starts, so
// nothing is remembered from file to file.
function claimsIn(records, { from, to }, tag, found) {
  const turns = new Map(); // pane id -> { taken: receipts as text, failed: its last read failed }
  const endTurn = (pane) => {
    const t = turns.get(pane);
    if (t && t.failed && !t.taken.size) found.unreadable++;
    turns.delete(pane);
  };
  for (const r of records) {
    if (r.pane_id && ((r.kind === 'intent' && r.action !== 'interrupt') || (r.kind === 'state' && r.to === 'starting'))) endTurn(r.pane_id);
    const at = Date.parse(r.at);
    if (r.kind !== 'receipt' || !(at >= from && at < to)) continue;
    if (!turns.has(r.pane_id)) turns.set(r.pane_id, { taken: new Set(), failed: false });
    const turn = turns.get(r.pane_id);
    turn.failed = r.receipt_state === 'unreadable'; // a later read that found no report clears it
    if (!r.receipt) continue;
    const same = JSON.stringify(r.receipt);
    if (turn.taken.has(same)) continue;
    turn.taken.add(same);
    r.receipt.claims.forEach((c, i) => {
      if (cc.isBlank(c.text)) { found.blank++; return; }
      found.claims.push({ id: `${tag}-${r.seq}-${i + 1}`, source: 'receipt', text: c.text, certainty: c.certainty });
    });
  }
  for (const pane of [...turns.keys()]) endTurn(pane);
}

const count = (n, one, many) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
// What the week's claims may be missing, for the end of the line; '' when nothing.
function gapsText(gaps) {
  const g = gaps || {};
  const parts = [
    ...count(g.unreadable, 'report could not be read', 'reports could not be read'),
    ...count(g.blank, 'blank claim left out', 'blank claims left out'),
    ...count(g.broken, 'broken record in the event log, maybe from another week', 'broken records in the event log, maybe from another week'),
  ];
  return parts.length ? ` (${parts.join('; ')})` : '';
}

/**
 * createClaimSample({ fs, logDir, sampleDir, log, randomInt })
 *   logDir     () => the folder of event-log.jsonl
 *   sampleDir  () => the folder the samples are kept in
 *   log        (line) => void, gets the whole reason when a week can't be drawn (the note gets it
 *              without file paths)
 * line(now) -> the evening summary's line for the last full week. It never throws. Only that week is
 * tried: one that could not be drawn on any evening of the week after it is not drawn later.
 */
function createClaimSample({ fs, logDir, sampleDir, log = () => {}, randomInt = crypto.randomInt }) {
  // Runs one step; a failure in it says which step it was.
  function step(name, run) {
    try { return run(); } catch (e) { if (e && !e.step) e.step = name; throw e; }
  }

  // Every claim of the week, from the log and from any log moved aside since the week began.
  function pool(span) {
    const dir = logDir();
    const names = step('listing the event logs', () => {
      try { return fs.readdirSync(dir); } catch (e) { if (e && e.code === 'ENOENT') return []; throw e; }
    });
    const files = [];
    for (const name of names) {
      const m = ARCHIVE.exec(name);
      if (m && Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) >= span.from) files.push([name, m[0].replace(/\D/g, '')]);
    }
    if (names.includes(LOG_FILE)) files.push([LOG_FILE, 'log']);
    const found = { claims: [], unreadable: 0, blank: 0, broken: 0 };
    for (const [name, tag] of files) {
      step(`reading ${name}`, () => {
        const file = nodePath.join(dir, name);
        if (fs.statSync(file).size > MAX_LOG_BYTES) throw new cc.ClaimCheckError('over the read limit');
        const parsed = parseLogText(fs.readFileSync(file, 'utf8'));
        found.broken += parsed.problems.length;
        claimsIn(parsed.records, span, tag, found);
      });
    }
    return found;
  }

  function draw(store, span) {
    const { claims, ...gaps } = pool(span);
    // claim-check.js takes at most MAX_CLAIMS at once. A busier week is first thinned at random, so
    // every claim keeps the same chance.
    while (claims.length > cc.MAX_CLAIMS) claims.splice(randomInt(claims.length), 1);
    // Codex's cross-check of these claims is issue #666 part 2; until then each says it had none.
    const sample = step('drawing', () => cc.drawWeeklySample(cc.claimsForBlue(claims, {}), { week: span.week, randomInt }));
    step('saving the sample', () => store.saveSample({ ...sample, gaps }));
  }

  function line(now) {
    let week = null;
    try {
      const span = lastWeek(now);
      week = span.week;
      const store = cc.createSampleStore({ fs, dir: sampleDir() });
      if (store.read(week).state === 'none') draw(store, span);
      const kept = store.read(week);
      return `${store.summaryLine(week)}${kept.state === 'ok' ? gapsText(kept.sample.gaps) : ''}`;
    } catch (e) {
      const head = `Claim sample${week ? ` ${week}` : ''}: not drawn`;
      const where = e && e.step ? `${e.step}: ` : '';
      // A system error's message holds a file path, so the note gets its code only.
      const why = (e && (e.code || (e.name === 'ClaimCheckError' ? e.message : e.name))) || 'unknown error';
      log(`[claim-sample] REFUSED: ${head} (${where}${(e && e.message) || why})`);
      return `${head} (${where}${why})`;
    }
  }
  return { line };
}

module.exports = { createClaimSample, lastWeek };
