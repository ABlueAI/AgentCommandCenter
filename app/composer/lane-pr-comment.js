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
//                         masked, security }, posted or refused. `security` holds a security
//                         finding's details. They go to no public place and not into post()'s answer;
//                         the local event log's receipt record holds them, as it holds the whole receipt
//
// Refused, never posted in part: a text with Codex's handle (AGENTS.md hard rule 7), a text that repeats a
// security finding's details (hard rule 6), one with characters written in code (`&#64;`), which would
// read differently on GitHub than in these checks, and one whose secrets could not be masked. Characters
// nobody can see are taken out first. The checks compare words: a security detail told in other words is
// the worker's to keep out. A comment whose outcome isn't known is never sent a second time.

const crypto = require('crypto');
const { stripHidden } = require('../spotlight');
const { sliceWhole } = require('../slice-whole');
const { schemas: { Receipt, Id } } = require('./contracts');

const MAX_BODY = 20000; // GitHub takes 65,536
const DETAIL_MIN = 12; // letters and digits; a shorter line of a detail is too common to look for by itself

const REASONS = Object.freeze({
  no_receipt: 'the lane has no readable receipt',
  no_comment: 'the receipt asks for no comment',
  comment_unreadable: 'the worker\'s comment does not fit, so only the rest of its report was read',
  codex_handle: 'the text holds Codex\'s handle, which Mako never writes on GitHub',
  coded_text: 'the text holds characters written in code, or tags inside tags, which GitHub would show otherwise',
  security_details: 'the text repeats the details of a finding marked as security',
  too_long: 'the text is too long for one comment',
  not_masked: 'the text could not be checked for secrets',
  lane_pr_unread: 'Mako\'s record of this lane\'s PR could not be read',
  no_lane_pr: 'Mako has recorded no PR for this lane',
  already_sent: 'this comment was already sent, or may have been',
});

const visible = (t) => stripHidden(String(t)).text.replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, '');
// Numeric references, and the named ones that stand for an at-sign or for nothing.
const CODED = /&(?:#\d+|#x[0-9a-f]+|(?:commat|ZeroWidthSpace|shy|zwn?j|[lr]rm|NoBreak|Negative\w*Space|Invisible\w+|ApplyFunction|af|ic|it);|shy\b)/i;

// The text as written, then without its tags, again and again until nothing changes: taking one tag out
// can leave another. Every step is kept, since GitHub shows some of what looks like a tag as text, and a
// later step may drop words an earlier one still had. Null when tags are nested too deep to check.
const DEEPEST = 10;
function tagSteps(t) {
  const steps = [t];
  let text = t;
  for (let i = 0; i < DEEPEST; i++) {
    text = text.replace(/<!--[^]*?-->|<[^<>]*>/g, '');
    if (text === steps[steps.length - 1]) return steps;
    steps.push(text);
  }
  return null;
}

// Every step without its tags, and without only their brackets: what looks like a tag may be
// shown as text, and a handle inside a real one is still in the comment GitHub hands on.
function holdsHandle(text) {
  const t = visible(text).normalize('NFKC').replace(/[\\*`~]/g, '');
  const steps = tagSteps(t);
  return steps === null || [...steps, t.replace(/[<>]/g, '')].some((x) => /@[\w-]*codex/i.test(x));
}

const flat = (t) => ` ${visible(t).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
// A security finding's details: every sentence and line worth looking for, and the whole of it.
const pieces = (detail) => [...detail.split(/\r?\n|(?<=[.!?;:])\s+/).map(flat).filter((p) => p.trim().length >= DETAIL_MIN), flat(detail)].filter((p) => p.trim() !== '');

const no = (code, detail, security) => ({ ok: false, code, reason: detail ? `${REASONS[code]} (${detail})` : REASONS[code], security: security || [] });

/**
 * buildComment(receipt) -> { ok: true, body, security: [{ title, severity, detail }] } or
 *                          { ok: false, code, reason, security }
 */
function buildComment(receipt) {
  if (receipt === null || receipt === undefined) return no('no_receipt');
  const parsed = Receipt.safeParse(receipt);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    return no('no_receipt', `${i.path.join('.') || 'receipt'}: ${i.code}`); // where and what kind, never its words
  }
  const c = parsed.data.pr_comment;
  if (!c) return no('no_comment');
  if (c.unread !== undefined) return no('comment_unreadable', c.unread);
  const security = [];
  const free = c.text === undefined ? [] : [c.text]; // what a worker may write freely
  const out = [...free];
  for (const f of c.findings || []) {
    const head = `- **${f.severity.toUpperCase()}**${f.security ? ' (security)' : ''}: ${f.title}`;
    if (f.security) {
      security.push({ title: f.title, severity: f.severity, detail: f.detail === undefined ? null : f.detail });
      out.push(head);
      continue;
    }
    free.push(f.title, f.detail || '');
    out.push(f.detail === undefined ? head : `${head}\n${f.detail.split(/\r?\n/).map((l) => `  ${l}`).join('\n')}`);
  }
  const body = visible(out.join('\n\n'));
  if (body.trim() === '') return no('no_comment', null, security);
  if (CODED.test(body) || tagSteps(body) === null) return no('coded_text', null, security);
  if (holdsHandle(body)) return no('codex_handle', null, security);
  // As written, and at every step without tags and named references.
  const forms = (t) => { const steps = tagSteps(t); return steps && [steps[0], ...steps.map((x) => x.replace(/&[a-z]\w*;/gi, ' '))]; };
  const repeated = (f) => {
    const open = forms([...free, ...security.filter((o) => o !== f).map((o) => o.title)].join('\n'));
    const detail = forms(f.detail);
    if (open === null || detail === null) return true; // it can't be compared
    const shown = open.map(flat);
    return detail.some((d) => flat(d).trim() !== '') && detail.flatMap(pieces).some((p) => shown.some((o) => o.includes(p)));
  };
  if (security.some((f) => f.detail !== null && repeated(f))) return no('security_details', null, security);
  if (body.length > MAX_BODY) return no('too_long', null, security);
  return { ok: true, body, security };
}

function createLanePrComments(deps) {
  const d = deps || {};
  for (const n of ['lanePr', 'send', 'tell']) if (typeof d[n] !== 'function') throw new TypeError(`lane PR comments need ${n}`);
  if (!d.guard || typeof d.guard.maskOutgoing !== 'function') throw new TypeError('lane PR comments need LLM Guard');
  if (!d.gate || typeof d.gate.run !== 'function') throw new TypeError('lane PR comments need the write gate');
  const nameOf = (e) => sliceWhole(String((e && (e.code || e.name)) || 'error'), 40);
  const sent = new Set(); // fingerprints of comments sent, on their way, or whose outcome isn't known

  async function attempt(laneId, receipt, seen) {
    const built = buildComment(receipt);
    seen.security = built.security;
    if (!built.ok) return built;
    let pr = null;
    try { pr = Id.safeParse(laneId).success ? await d.lanePr(laneId) : null; } catch (e) { return no('lane_pr_unread', nameOf(e)); }
    if (!pr || typeof pr.repo !== 'string' || pr.repo === '' || !Number.isInteger(pr.number) || pr.number < 1) return no('no_lane_pr');
    seen.number = pr.number;
    let m;
    try { m = d.guard.maskOutgoing(built.body, { destination: `comment on #${pr.number}` }); } catch (e) { return no('not_masked', nameOf(e)); }
    if (!m || (m.state !== 'clean' && m.state !== 'masked') || typeof m.text !== 'string') return no('not_masked', m && typeof m.reason === 'string' ? sliceWhole(m.reason, 160) : null);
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
      try { await d.tell({ type: 'pr_comment', lane_id: laneId, ...answer, security: seen.security }); told = true; } catch { /* said by `told` */ }
      return { ...answer, told };
    },
  };
}

module.exports = { buildComment, createLanePrComments, holdsHandle, REASONS, MAX_BODY };
