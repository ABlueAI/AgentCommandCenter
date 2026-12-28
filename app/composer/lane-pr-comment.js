'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14 item 3, "A comment on the lane's PR"): a worker's report or
// hand-over line, posted by the app on that lane's own PR. Nothing calls this yet: the GitHub sender
// and the reader of the hourly count come later.
//
//   buildComment(receipt)       the comment's text from the receipt's `pr_comment`, or why there is none
//   createLanePrComments(deps)  { post({ lane_id, receipt }) }
//
// deps:
//   lanePr(lane_id)       { repo, number }: the PR the app itself recorded for the lane, or null. The
//                         worker has no field to name one
//   guard                 llm-guard/guard.js: masks secrets in the text (this repository is public)
//   gate                  app-write-gate.js: the account, the hourly budget and the rate-limit stop
//   send({ repo, number, body })  makes the one GitHub call; resolves { status, url?, ... }
//   tell(event)           Blue's window: { type: 'pr_comment', lane_id, number, ok, code, reason, url,
//                         masked, security }. `security` holds a security finding's details, which go
//                         nowhere else: not to GitHub, not in post()'s answer, not in a log
//
// Refused, never posted in part: a text with Codex's handle (AGENTS.md hard rule 7), a text that repeats a
// security finding's details (hard rule 6), and one whose secrets could not be masked. A comment
// whose outcome isn't known is never sent a second time.

const crypto = require('crypto');
const { stripHidden } = require('../spotlight');
const { schemas: { Receipt, Id } } = require('./contracts');

const MAX_BODY = 20000; // GitHub takes 65,536
const DETAIL_MIN = 20; // a shorter line of a security finding's details is too common to look for

const REASONS = Object.freeze({
  no_receipt: 'the lane has no readable receipt',
  no_comment: 'the receipt asks for no comment',
  codex_handle: 'the text holds Codex\'s handle, which Mako never writes on GitHub',
  security_details: 'the text repeats the details of a finding marked as security',
  too_long: 'the text is too long for one comment',
  not_masked: 'the text could not be checked for secrets',
  no_lane_pr: 'Mako has recorded no PR for this lane',
  already_sent: 'this comment was already sent, or may have been',
});

// What GitHub could read as the handle: hidden characters, wide forms, entities and escapes undone.
function holdsHandle(text) {
  const plain = stripHidden(String(text)).text.normalize('NFKC')
    .replace(/&(?:#0*64|#x0*40|commat);?/gi, '@').replace(/\\/g, '');
  return /@[\w-]*codex/i.test(plain);
}

const flat = (t) => stripHidden(String(t)).text.normalize('NFKC').toLowerCase().replace(/[\s`*_>#-]+/g, ' ').trim();
// A security finding's details, sentence by sentence and line by line, so a reworded layout is found too.
const pieces = (detail) => detail.split(/\r?\n|(?<=[.!?])\s+/).map(flat).filter((p) => p.length >= DETAIL_MIN);

const no = (code) => ({ ok: false, code, reason: REASONS[code] });

/**
 * buildComment(receipt) -> { ok: true, body, security: [{ title, severity, detail }] } or
 *                          { ok: false, code, reason }
 */
function buildComment(receipt) {
  const parsed = Receipt.safeParse(receipt);
  if (!parsed.success) return no('no_receipt');
  const c = parsed.data.pr_comment;
  if (!c) return no('no_comment');
  const security = [];
  const out = c.text === undefined ? [] : [c.text];
  for (const f of c.findings || []) {
    const head = `- **${f.severity.toUpperCase()}**${f.security ? ' (security)' : ''}: ${f.title}`;
    if (f.security) security.push({ title: f.title, severity: f.severity, detail: f.detail === undefined ? null : f.detail });
    out.push(f.security || f.detail === undefined ? head : `${head}\n${f.detail.split(/\r?\n/).map((l) => `  ${l}`).join('\n')}`);
  }
  const body = out.join('\n\n');
  const open = flat(body);
  if (security.some((f) => f.detail !== null && pieces(f.detail).some((p) => open.includes(p)))) return no('security_details');
  if (holdsHandle(body)) return no('codex_handle');
  if (body.length > MAX_BODY) return no('too_long');
  return { ok: true, body, security };
}

function createLanePrComments(deps) {
  const d = deps || {};
  for (const n of ['lanePr', 'send', 'tell']) if (typeof d[n] !== 'function') throw new TypeError(`lane PR comments need ${n}`);
  if (!d.guard || typeof d.guard.maskOutgoing !== 'function') throw new TypeError('lane PR comments need LLM Guard');
  if (!d.gate || typeof d.gate.run !== 'function') throw new TypeError('lane PR comments need the write gate');
  const sent = new Set(); // fingerprints of comments sent, on their way, or whose outcome isn't known

  async function attempt(laneId, receipt, seen) {
    const built = buildComment(receipt);
    if (!built.ok) return built;
    seen.security = built.security;
    let pr = null;
    try { pr = Id.safeParse(laneId).success ? await d.lanePr(laneId) : null; } catch { pr = null; }
    if (!pr || typeof pr.repo !== 'string' || pr.repo === '' || !Number.isInteger(pr.number) || pr.number < 1) return no('no_lane_pr');
    seen.number = pr.number;
    let m;
    try { m = d.guard.maskOutgoing(built.body, { destination: `comment on #${pr.number}` }); } catch { m = null; }
    if (!m || (m.state !== 'clean' && m.state !== 'masked') || typeof m.text !== 'string') return no('not_masked');
    seen.masked = m.state === 'masked' ? m.masked : [];
    const body = m.text;
    if (holdsHandle(body)) return no('codex_handle');
    const print = crypto.createHash('sha256').update(JSON.stringify([pr.repo, pr.number, body]), 'utf8').digest('hex');
    if (sent.has(print)) return no('already_sent');
    sent.add(print);
    const r = await d.gate.run(() => d.send({ repo: pr.repo, number: pr.number, body }));
    // GitHub refused it, or it never left: the same text may be tried again when someone asks.
    if (!r.ok && r.code !== 'outcome_unknown') sent.delete(print);
    if (!r.ok) return { ok: false, code: r.code, reason: r.reason };
    const url = r.answer && typeof r.answer.url === 'string' && r.answer.url.startsWith('https://github.com/') ? r.answer.url : null;
    return { ok: true, code: 'posted', reason: null, url };
  }

  return {
    // Never throws. `told` is false when Blue's window could not be told; the details of a security
    // finding are then only in the receipt, which the app holds for his card.
    async post({ lane_id: laneId, receipt } = {}) {
      const seen = { number: null, masked: [], security: [] };
      let r;
      try { r = await attempt(laneId, receipt, seen); } catch (e) { r = { ok: false, code: 'fault', reason: `Mako met a fault (${(e && e.name) || 'error'})` }; }
      const answer = { ok: r.ok, code: r.code, reason: r.reason, number: seen.number, url: r.url || null, masked: seen.masked };
      let told = false;
      if (r.code === 'no_comment') return { ...answer, told };
      try { d.tell({ type: 'pr_comment', lane_id: laneId, ...answer, security: seen.security }); told = true; } catch { /* said by `told` */ }
      return { ...answer, told };
    },
  };
}

module.exports = { buildComment, createLanePrComments, holdsHandle, REASONS, MAX_BODY };
