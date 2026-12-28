'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14 item 3, "Who and how much"): the one gate every GitHub write by
// the app itself goes through. It holds no token and calls nothing itself.
//
//   const gate = createWriteGate({ login, countWrites, now?, onStop })
//     login()        resolves the login the app's token has
//     countWrites()  resolves { count, complete }: the agent account's writes in the last hour, and
//                    whether the listing reached a whole hour back (AGENTS.md "Agent-account pacing")
//     onStop(info)   tells Blue that every app write has stopped, and why
//   gate.run(fn)     one write at a time, in order. fn() makes the call and resolves GitHub's answer
//                    { status, headers?, message?, ... }. Answers { ok: true, answer } or
//                    { ok: false, code, reason, answer? }; nothing is ever tried again here.
//   gate.stopped()   null, or { status, since }
//   gate.resume()    Blue's own click, after a stop. Nothing else lifts it.
//
// The count is checked before each write, with this gate's own writes added: GitHub's listing lags, so
// a write may be counted twice, never missed. A login or count that can't be read refuses the write.

const { isAgentLogin } = require('../../.github/scripts/agent-logins');
const { sliceWhole } = require('../slice-whole');

const HOUR_MS = 60 * 60 * 1000;
const STOP_AT = 100; // of the 120 an hour, the room AGENTS.md leaves for what the listing misses

const REASONS = Object.freeze({
  writes_stopped: 'GitHub named a rate limit, so Mako has stopped every write of its own until Blue resumes them',
  account_unread: 'the account behind Mako\'s token could not be read',
  not_agent_account: 'Mako\'s token does not belong to an agent account',
  budget_unread: 'the agent account\'s writes in the last hour could not be counted',
  budget_spent: `the agent account is at ${STOP_AT} writes in the last hour`,
  rate_limited: 'GitHub named a rate limit; every write by Mako has stopped',
  refused_by_github: 'GitHub refused the write',
  outcome_unknown: 'the call failed before GitHub answered, so whether it went through is not known',
});

function header(res, name) {
  const h = res && res.headers;
  if (!h) return null;
  const v = typeof h.get === 'function' ? h.get(name) : (Object.entries(h).find(([k]) => k.toLowerCase() === name) || [])[1];
  return v === undefined || v === null ? null : String(v);
}

function namesLimit(res) {
  if (!res) return false;
  if (res.status === 429) return true;
  return res.status === 403 && (header(res, 'x-ratelimit-remaining') === '0' || header(res, 'retry-after') !== null
    || /rate limit|abuse/i.test(String(res.message || '')));
}

function createWriteGate(deps) {
  const d = deps || {};
  for (const n of ['login', 'countWrites', 'onStop']) if (typeof d[n] !== 'function') throw new TypeError(`write gate needs ${n}`);
  const now = typeof d.now === 'function' ? d.now : Date.now;
  let stop = null;
  let own = []; // when this gate's own writes went out
  let chain = Promise.resolve();
  const no = (code, detail, answer) => ({ ok: false, code, reason: detail ? `${REASONS[code]} (${detail})` : REASONS[code], ...(answer ? { answer } : {}) });
  const said = (e) => sliceWhole(String((e && (e.code || e.name)) || 'error'), 40);

  async function one(fn) {
    if (stop) return no('writes_stopped');
    let login;
    try { login = await d.login(); } catch (e) { return no('account_unread', said(e)); }
    if (typeof login !== 'string' || login === '') return no('account_unread');
    if (!isAgentLogin(login)) return no('not_agent_account');
    let c;
    try { c = await d.countWrites(); } catch (e) { return no('budget_unread', said(e)); }
    if (!c || !Number.isInteger(c.count) || c.count < 0 || c.complete !== true) return no('budget_unread');
    own = own.filter((t) => now() - t < HOUR_MS);
    if (c.count + own.length >= STOP_AT) return no('budget_spent');
    own.push(now());
    let answer;
    try { answer = await fn(); } catch (e) {
      if (!namesLimit(e)) return no('outcome_unknown', said(e));
      answer = { status: e.status };
    }
    if (namesLimit(answer)) {
      stop = Object.freeze({ status: answer.status, since: new Date(now()).toISOString() });
      try { d.onStop(stop); } catch { /* the refusal below says it too, and stopped() keeps it */ }
      return no('rate_limited', `HTTP ${answer.status}`, answer);
    }
    if (!answer || !Number.isInteger(answer.status)) return no('outcome_unknown');
    if (answer.status >= 200 && answer.status < 300) return { ok: true, answer };
    // GitHub's own faults (5xx) say nothing about whether the write went in.
    return answer.status >= 500 ? no('outcome_unknown', `HTTP ${answer.status}`, answer) : no('refused_by_github', `HTTP ${answer.status}`, answer);
  }

  return {
    run(fn) {
      const p = chain.then(() => one(fn));
      chain = p.catch(() => {});
      return p;
    },
    stopped: () => stop,
    resume() { stop = null; },
  };
}

module.exports = { createWriteGate, namesLimit, REASONS, STOP_AT };
