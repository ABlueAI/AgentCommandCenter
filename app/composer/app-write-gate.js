'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14 item 3, "Who and how much"): the one gate every GitHub write by
// the app itself goes through. It holds no token and calls nothing itself.
//
//   const gate = createWriteGate({ login, countWrites, store, onStop, now?, limitMs? })
//     login()        resolves the login the app's token has
//     countWrites()  resolves { count, complete }: the agent account's writes in the last hour, and
//                    whether the listing reached a whole hour back (AGENTS.md "Agent-account pacing")
//     store          { load() -> state or null, save(state) }, synchronous, on disk: { stop, writes }, so
//                    a restart lifts no stop and forgets no write. One that can't be read counts as a stop
//     onStop(info)   tells Blue that every app write has stopped, and why
//   gate.run(fn)     one write at a time, in order. fn() makes the call and resolves GitHub's answer
//                    { status, headers?, message?, ... }, or throws it. Answers { ok: true, answer } or
//                    { ok: false, code, reason, answer? }; nothing is ever tried again here.
//   gate.stopped()   null, or { status, since }
//   gate.resume()    Blue's own click, after a stop. Nothing else lifts it. False when it couldn't be saved
//
// The first answer that names a rate limit stops everything, whichever call got it: the write, or the
// read of the login or the count. The count is checked before each write, with this gate's own writes
// added: GitHub's listing lags, so a write may be counted twice, never missed. A call with no answer in
// limitMs is given up, so it can't hold the others.

const { isAgentLogin } = require('../../.github/scripts/agent-logins');
const { sliceWhole } = require('../slice-whole');

const HOUR_MS = 60 * 60 * 1000;
const LIMIT_MS = 30 * 1000;
const STOP_AT = 100; // of the 120 an hour, the room AGENTS.md leaves for what the listing misses

const REASONS = Object.freeze({
  writes_stopped: 'Mako has stopped every GitHub write of its own until Blue resumes them',
  account_unread: 'the account behind Mako\'s token could not be read',
  not_agent_account: 'Mako\'s token does not belong to an agent account',
  budget_unread: 'the agent account\'s writes in the last hour could not be counted',
  budget_spent: `the agent account is at ${STOP_AT} writes in the last hour`,
  not_saved: 'Mako could not write down that it is about to write to GitHub, so it did not',
  rate_limited: 'GitHub named a rate limit; every write by Mako has stopped',
  refused_by_github: 'GitHub refused the write',
  outcome_unknown: 'no clear answer came from GitHub, so whether the write went through is not known',
});

function header(res, name) {
  const h = res && res.headers;
  if (!h) return null;
  const v = typeof h.get === 'function' ? h.get(name) : (Object.entries(h).find(([k]) => k.toLowerCase() === name) || [])[1];
  return v === undefined || v === null ? null : String(v);
}

function namesLimit(res) {
  if (!res) return false;
  if (Array.isArray(res.errors) && res.errors.some((e) => e && e.type === 'RATE_LIMITED')) return true; // GraphQL says it with a 200
  if (res.status === 429) return true;
  return res.status === 403 && (header(res, 'x-ratelimit-remaining') === '0' || header(res, 'retry-after') !== null
    || /rate[ -]limit|abuse/i.test(String(res.message || '')));
}

// GitHub's answer, when a client throws it: some put the headers on `response`, and commander-read.js's
// ReadError names a limit in its message ("rate-limited").
const isAnswer = (r) => !!r && Number.isInteger(r.status) && r.status >= 100 && r.status < 600; // a client's own 0 is no answer
// A GraphQL client throws the answer's `errors`, on the error or on its `response`, some with no status.
function answerOf(e) {
  const errors = [e, e && e.response].map((x) => x && x.errors).find(Array.isArray);
  const status = isAnswer(e) ? e.status : namesLimit({ errors }) ? 200 : null;
  if (status === null) return null;
  return { status, headers: e.headers || (e.response && e.response.headers) || null, message: typeof e.message === 'string' ? e.message : '', ...(errors ? { errors } : {}) };
}
const said = (e) => (isAnswer(e) ? `HTTP ${e.status}` : sliceWhole(String((e && (e.code || e.name)) || 'error'), 40));

const goodState = (s) => s && typeof s === 'object' && Array.isArray(s.writes) && s.writes.every(Number.isFinite)
  && (s.stop === null || (typeof s.stop === 'object' && typeof s.stop.since === 'string'));

function createWriteGate(deps) {
  const d = deps || {};
  for (const n of ['login', 'countWrites', 'onStop']) if (typeof d[n] !== 'function') throw new TypeError(`write gate needs ${n}`);
  if (!d.store || typeof d.store.load !== 'function' || typeof d.store.save !== 'function') throw new TypeError('write gate needs store');
  const now = typeof d.now === 'function' ? d.now : Date.now;
  const limitMs = Number.isInteger(d.limitMs) ? d.limitMs : LIMIT_MS;
  const iso = () => new Date(now()).toISOString();
  let stop = null;
  let own = []; // when this gate's own writes went out
  try {
    const s = d.store.load();
    if (s !== null && !goodState(s)) throw new Error('not a state');
    if (s) ({ stop, writes: own } = s);
  } catch { stop = Object.freeze({ status: null, since: iso() }); }
  const save = () => { try { d.store.save({ stop, writes: own }); return true; } catch { return false; } };

  let chain = Promise.resolve();
  const no = (code, detail, answer) => ({ ok: false, code, reason: detail ? `${REASONS[code]} (${detail})` : REASONS[code], ...(answer ? { answer } : {}) });

  // Waits for one call, limitMs at most. An answer that comes later still counts when it names a limit.
  function timed(call) {
    let timer;
    const p = Promise.resolve().then(call);
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('no answer in time'), { code: 'timeout', late: p })), limitMs); });
    return Promise.race([p, late]).finally(() => clearTimeout(timer));
  }

  // Null when the answer names no rate limit; otherwise everything stops and Blue is told.
  async function limited(answer) {
    if (!namesLimit(answer)) return null;
    if (!stop) {
      stop = Object.freeze({ status: answer.status, since: iso() });
      const saved = save();
      try { await timed(() => d.onStop({ ...stop, saved })); } catch { /* the refusal says it too, and stopped() keeps it */ }
    }
    return no('rate_limited', `HTTP ${answer.status}`, answer);
  }
  function watchLate(e) {
    if (e && e.late) e.late.then((a) => limited(a), (x) => limited(answerOf(x))).catch(() => {});
  }
  // A read before the write: { value }, or { refusal }.
  async function read(call, code) {
    try {
      const value = await timed(call);
      const refusal = await limited(value);
      return refusal ? { refusal } : { value };
    } catch (e) {
      watchLate(e);
      return { refusal: (await limited(answerOf(e))) || no(code, said(e)) };
    }
  }

  async function one(fn) {
    if (stop) return no('writes_stopped');
    const l = await read(d.login, 'account_unread');
    if (l.refusal) return l.refusal;
    if (typeof l.value !== 'string' || l.value === '') return no('account_unread');
    if (!isAgentLogin(l.value)) return no('not_agent_account');
    const c = await read(d.countWrites, 'budget_unread');
    if (c.refusal) return c.refusal;
    if (!c.value || !Number.isInteger(c.value.count) || c.value.count < 0 || c.value.complete !== true) return no('budget_unread');
    own = own.filter((t) => now() - t < HOUR_MS);
    if (c.value.count + own.length >= STOP_AT) return no('budget_spent');
    if (stop) return no('writes_stopped'); // a late answer may have named a limit meanwhile
    own.push(now());
    if (!save()) { own.pop(); return no('not_saved'); }
    let answer;
    let thrown = false;
    try { answer = await timed(fn); } catch (e) {
      watchLate(e);
      answer = answerOf(e);
      thrown = true;
      if (!answer) return no('outcome_unknown', said(e));
    }
    const over = await limited(answer);
    if (over) return over;
    if (!isAnswer(answer)) return no('outcome_unknown');
    if (answer.status >= 200 && answer.status < 300) return thrown ? no('outcome_unknown', `an error with HTTP ${answer.status}`, answer) : { ok: true, answer };
    // GitHub's own faults (5xx) say nothing about whether the write went in.
    if (answer.status >= 500) return no('outcome_unknown', `HTTP ${answer.status}`, answer);
    const words = sliceWhole(String(answer.message || '').replace(/\s+/g, ' ').trim(), 120);
    return no('refused_by_github', `HTTP ${answer.status}${words ? `: ${words}` : ''}`, answer);
  }

  return {
    run(fn) {
      const p = chain.then(() => one(fn));
      chain = p.catch(() => {});
      return p;
    },
    stopped: () => stop,
    resume() {
      const was = stop;
      stop = null;
      if (save()) return true;
      stop = was;
      return false;
    },
  };
}

module.exports = { createWriteGate, namesLimit, REASONS, STOP_AT };
