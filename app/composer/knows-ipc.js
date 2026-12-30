'use strict';
// S82: the IPC behind "What Mako knows" (V9) and the Topics list (V13). Invoke-only channels, each
// behind the trusted-sender gate first:
//
//   knows-read(what)    -> the panel's data (vault-knows.js overview), the Topics list and S84's
//                          job states (daily-notes.js status), and the Composer's numbers so far
//                          (`metrics`, day-metrics.js soFar), also beside a vault that can't be read:
//                          they come from the event log; with what === 'topics' (the control
//                          room's 10-second refresh), the Topics list only, so that refresh never
//                          walks the vault in the main process; with what === 'daily' (the brain
//                          tab's "Right now"), the job states only
//   knows-search(q)     -> plain-text search; q is checked again in vault-knows.js
//   knows-open(link)    -> opens a link the panel was shown: a vault note in Obsidian
//                          (obsidian://open?path=...), docs/DECISIONS.md on GitHub. The link must be
//                          one vault-knows served; the page never sends a path that is used as one
//   knows-choose-vault  -> the main process opens a folder picker and saves the choice as the
//                          `vaultDir` setting; the page sends no path (save-settings can't set it:
//                          it is not in main.js's SETTING_KEYS)
//   topics-phrase(text) -> "new topic: ..." / "close topic ..." typed by Blue (topics.js)
//
// Each open topic's sessions carry their state as Mako's start-up read it (`ledger`, topics.js
// withLedger over S76's recovery card, d.ledger()). A recovery card that can't be read is named on
// the topic (and logged once), never shown as "not on the card"; one read from a log with torn or
// corrupt records carries their count, so a missing session isn't stated as "was not running".
//
// A refusal is returned with its reason and logged once per reason and detail (the panel polls, so a
// repeat of the same refusal is not logged again; a new detail is), never thrown
// at the page, so the panel always has something to show. Pure apart from the injected calls;
// main.js wires it (knows-ipc.test.js).

const { obsidianUri } = require('./vault-knows');
const { withLedger } = require('./topics');
const { sliceWhole } = require('../slice-whole');

const REPO_DECISIONS_URL = 'https://github.com/ABlueAI/AgentCommandCenter/blob/main/docs/DECISIONS.md';
const MAX_PHRASE = 400;

// The only URLs this channel hands the OS: Obsidian's open-by-path for a note vault-knows served,
// or the fixed decisions log on GitHub (nav-guard.test.js pins main.js's openers to checked ones).
function isKnowsUrl(url) {
  return url === REPO_DECISIONS_URL || /^obsidian:\/\/open\?path=[^&#\s]+$/.test(url);
}

function createKnowsIpc(deps) {
  const d = deps || {};
  for (const name of ['assessSender', 'knows', 'topics', 'chooseFolder', 'saveVaultDir', 'openExternal']) {
    if (!d[name]) throw new Error(`knows-ipc: ${name} is required.`);
  }
  const logRefusal = typeof d.logRefusal === 'function' ? d.logRefusal : () => {};
  const logged = new Set();
  function note(channel, r) {
    const key = `${channel}:${r.reason}:${r.detail || ''}`;
    if (logged.has(key)) return;
    if (logged.size >= 500) logged.clear(); // bounded; a refusal seen again after this is logged again
    logged.add(key);
    try { logRefusal(`[knows] ${channel} refused: ${r.reason}${r.detail ? ` (${r.detail})` : ''}`); }
    catch { /* the error log failed; the result still names the reason */ }
  }
  // The sender check comes first, in the form app/ipc-gate-coverage.test.js reads. main.js passes the
  // launcher gate (trusted-ipc-sender.js), whose assess never throws; if a gate ever did, the invoke
  // rejects, so the page still gets no data.
  function gate(channel, event) {
    const g = d.assessSender(event);
    if (!g || g.ok !== true) return refuseSender(channel, g);
    return null;
  }
  function refuseSender(channel, g) {
    const r = { ok: false, reason: (g && g.reason) || 'untrusted-sender' };
    note(channel, r);
    return r;
  }
  function guarded(channel, fn) {
    try {
      const r = fn();
      if (r && r.ok === false) note(channel, r);
      return r;
    } catch (e) {
      const r = { ok: false, reason: 'internal-error', detail: e && e.message ? sliceWhole(e.message, 200) : 'unknown' };
      note(channel, r);
      return r;
    }
  }

  // The recovery card's rows for withLedger. No ledger dep, a card the start-up couldn't read, or a
  // ledger call that throws -> { ok: false, reason }, which the panel names on each topic.
  function ledgerTasks() {
    const refuse = (reason) => {
      note('knows-read', { ok: false, reason: 'ledger-unreadable', detail: reason });
      return { ok: false, reason };
    };
    if (typeof d.ledger !== 'function') return refuse('the restart record is not wired');
    try {
      const r = d.ledger();
      if (r && r.ok === true && Array.isArray(r.tasks)) {
        return { ok: true, tasks: r.tasks, problems: Number.isInteger(r.problems) && r.problems > 0 ? r.problems : 0 };
      }
      return refuse(r && typeof r.reason === 'string' ? sliceWhole(r.reason, 200) : 'the restart record could not be read');
    } catch (e) {
      return refuse(`the restart record could not be read (${e && e.message ? sliceWhole(e.message, 160) : 'unknown'})`);
    }
  }
  // Adds `ledger` to every open topic that lists sessions: { ok: true, sessions: withLedger(...) }
  // or { ok: false, reason }. A closed topic or one with no sessions gets none.
  function withSessions(list) {
    if (!list || list.ok !== true || !Array.isArray(list.topics)) return list;
    if (!list.topics.some((t) => t && t.state !== 'done' && Array.isArray(t.sessions) && t.sessions.length)) return list;
    const l = ledgerTasks();
    const topics = list.topics.map((t) => {
      if (!t || t.state === 'done' || !Array.isArray(t.sessions) || !t.sessions.length) return t;
      return { ...t, ledger: l.ok ? { ok: true, sessions: withLedger(t, l.tasks), problems: l.problems } : { ok: false, reason: l.reason } };
    });
    return { ...list, topics };
  }

  // S84's job states. A missing or throwing job module is named, never shown as "no brief yet".
  function dailyStatus() {
    if (!d.daily || typeof d.daily.status !== 'function') return { ok: false, reason: 'daily-notes-missing' };
    try { return d.daily.status(); } catch (e) {
      return { ok: false, reason: 'internal-error', detail: e && e.message ? sliceWhole(e.message, 200) : 'unknown' };
    }
  }

  // V14 "Metrics": the Composer's numbers so far. Numbers that are not wired or that throw are named.
  function numbers() {
    const unread = (why) => ({ unread: true, head: [`Unavailable (${why}).`], tasks: [], gaps: [] });
    if (typeof d.metrics !== 'function') return unread('the numbers are not wired');
    try { return d.metrics(); } catch (e) {
      note('knows-read', { ok: false, reason: 'numbers-failed', detail: e && e.message ? sliceWhole(e.message, 200) : 'unknown' });
      return unread('Mako failed while counting; Logs has the reason');
    }
  }

  function handleRead(event, what) {
    const g = gate('knows-read', event);
    if (g) return g;
    if (what !== undefined && what !== 'topics' && what !== 'daily') {
      const r = { ok: false, reason: 'read-refused', detail: 'unknown read' };
      note('knows-read', r);
      return r;
    }
    return guarded('knows-read', () => {
      if (what === 'daily') return { ok: true, daily: dailyStatus() };
      // Each topic's Open button opens its note, so the links the list shows are served.
      const topics = withSessions(d.knows.serveTopicLinks(d.topics.list()));
      if (what === 'topics') return { ok: true, topics };
      const knows = d.knows.overview();
      const metrics = numbers();
      if (!knows.ok) return { ...knows, metrics }; // the vault itself: "vault not readable" with the path and reason
      return { ok: true, knows, topics, daily: dailyStatus(), metrics };
    });
  }

  function handleSearch(event, query) {
    const g = gate('knows-search', event);
    if (g) return g;
    return guarded('knows-search', () => d.knows.search(query));
  }

  async function handleOpen(event, link) {
    const g = gate('knows-open', event);
    if (g) return g;
    const r = guarded('knows-open', () => d.knows.servedLink(link));
    if (!r || !r.ok) return r;
    const url = r.repo ? REPO_DECISIONS_URL : obsidianUri(r.file);
    if (!isKnowsUrl(url)) {
      const out = { ok: false, reason: 'link-not-served' };
      note('knows-open', out);
      return out;
    }
    try {
      await d.openExternal(url);
      return { ok: true };
    } catch (e) {
      const out = { ok: false, reason: 'open-failed', detail: e && e.message ? sliceWhole(e.message, 200) : 'unknown' };
      note('knows-open', out);
      return out;
    }
  }

  async function handleChooseVault(event) {
    const g = gate('knows-choose-vault', event);
    if (g) return g;
    let dir;
    try { dir = await d.chooseFolder(); } catch (e) {
      const out = { ok: false, reason: 'picker-failed', detail: e && e.message ? sliceWhole(e.message, 200) : 'unknown' };
      note('knows-choose-vault', out);
      return out;
    }
    if (dir === null || dir === undefined) return { ok: false, reason: 'cancelled' };
    if (typeof dir !== 'string' || !dir) return { ok: false, reason: 'picker-failed', detail: 'no folder' };
    try { d.saveVaultDir(dir); } catch (e) {
      const out = { ok: false, reason: 'settings-write-failed', detail: e && e.message ? sliceWhole(e.message, 200) : 'unknown' };
      note('knows-choose-vault', out);
      return out;
    }
    // Read it straight away, so a folder that can't be read is named now, not on the next poll.
    const v = d.knows.openVault();
    if (!v.ok) note('knows-choose-vault', v);
    return v.ok ? { ok: true } : v;
  }

  function handlePhrase(event, text) {
    const g = gate('topics-phrase', event);
    if (g) return g;
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_PHRASE) {
      const r = { ok: false, reason: 'not-a-topic-phrase' };
      note('topics-phrase', r);
      return r;
    }
    return guarded('topics-phrase', () => d.topics.handlePhrase(text));
  }

  return { handleRead, handleSearch, handleOpen, handleChooseVault, handlePhrase };
}

module.exports = { createKnowsIpc, isKnowsUrl, REPO_DECISIONS_URL, MAX_PHRASE };
