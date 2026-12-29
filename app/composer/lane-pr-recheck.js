'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14 item 3; AGENTS.md "Merge order", "Who waits"): right after the app
// marked a lane's PR ready, the merge-order check runs once more. Two PRs that conflict can both have
// looked clean while the other was still a draft. Of the two, the one with the higher number goes back to
// draft and waits; the other stays as it is. Nothing calls this yet.
//
//   const recheck = createRecheck({ call, read, gate })
//     call(path, body)  one request to api.github.com with the agent token, as lane-pr-mark-ready.js takes it
//     read(input)       the reader's read() -> { facts, unread } (lane-pr-facts.js); here for `pr` and
//                       `merge_order`
//     gate              the write gate: run(fn) and limited(answer)
//   await recheck({ repo, lane, head_sha, may }) -> { state, text, waits_for, before, unread? }
//     Only for a PR that this app marked ready itself just now (markReady's 'ready'), never for one that
//     somebody else marked ('already'). head_sha: the commit it was marked at.
//     may() true when the app may still write for this lane (Pause all, a stopped lane); asked just before
//     the write, and anything but true means no
//     state  'kept'       it stays ready; `before` names the ready PRs that must merge after it
//            'draft'      put back to draft by this call; `waits_for` names the PRs it waits for
//            'left'       somebody changed it meanwhile (a new commit, a draft again, closed): left alone
//            'unchecked'  the check gave no answer; the PR is still ready
//            'refused'    it should wait, but nothing was written, or GitHub said a clear no: still ready
//            'unknown'    it should wait, and GitHub gave no clear answer to the write
//     `text` is for the lane's node: this file's words and the gate's, never GitHub's or a comment's.
//
// It is put back with no `waits-for-merge` label: nothing in the app takes that label off, and it would
// keep the app from marking the PR ready again once the other one has merged. The app asks again by itself.
//
// A read can fail because something new was said on the PR while it was read, and marking a PR ready starts
// reviews and checks. So a read is made up to READS times. A write is never tried a second time.

const { LOOK, answerOf, isLimit, kindOf, REFUSALS } = require('./lane-pr-mark-ready');

const SHA = /^[0-9a-f]{40}$/;
const REPO = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/((?!\.{1,2}$)[\w.-]{1,100})$/;
const READS = 3;
const BACK = `mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) {
  pullRequest { id isDraft headRefOid } } }`;

const isNum = (v) => Number.isSafeInteger(v) && v > 0;
const names = (list) => list.map((n) => `#${n}`).join(', ');

// What the facts say: { again: why } when they don't belong together, else { left }, { unchecked } or { order }.
function judge(facts, number, head) {
  const p = facts && facts.pr;
  if (!p || p.number !== number || !SHA.test(p.head_sha) || typeof p.draft !== 'boolean') return { unchecked: 'the PR could not be read' };
  if (p.state !== 'open') return { left: 'it is not open any more' };
  if (p.draft) return { left: 'somebody put it back to draft' };
  if (p.head_sha !== head) return { left: 'a new commit came in' };
  const m = facts.merge_order;
  if (!m || m.state === 'unread') return { unchecked: 'the merge-order check could not be read' };
  if (m.head !== head || !SHA.test(m.main_sha) || m.main !== m.main_sha) return { again: 'main moved while Mako checked' };
  if (m.state === 'clean' || m.state === 'needs_main') return { order: m.state, others: [] };
  const others = m.state === 'waits' && Array.isArray(m.waits_for) ? m.waits_for.map((w) => w && w.number) : [];
  if (!others.length || !others.every((n) => isNum(n) && n !== number)) return { unchecked: 'the merge-order check gave an answer Mako doesn\'t know' };
  return { order: 'waits', others: [...others].sort((a, b) => a - b) };
}

function createRecheck(deps) {
  const d = deps || {};
  for (const n of ['call', 'read']) if (typeof d[n] !== 'function') throw new TypeError(`the second merge-order check needs ${n}`);
  if (!d.gate || typeof d.gate.run !== 'function' || typeof d.gate.limited !== 'function') throw new TypeError('the second merge-order check needs the write gate');

  // The facts judged, or { limit }.
  async function check({ repo, lane, head_sha: head }) {
    let last = null;
    for (let n = 0; n < READS; n++) {
      let got;
      try { got = await d.read({ repo, lane, app_hold: false }); } catch (e) { // the hold decides nothing here
        if (isLimit(e)) return { limit: e };
        if (!e || e.code !== 'moved') return { unchecked: `the PR could not be read (${kindOf(e)})` };
        last = { unchecked: 'the PR kept changing while Mako read it' };
        continue;
      }
      const said = { ...judge(got && got.facts, lane.pr_number, head), unread: got && got.unread };
      if (!said.again) return said;
      last = { unchecked: said.again, unread: said.unread };
    }
    return last;
  }

  return async function recheck({ repo, lane, head_sha: head, may } = {}) {
    const [, owner, name] = (typeof repo === 'string' && REPO.exec(repo)) || [];
    if (!owner || !lane || !isNum(lane.pr_number) || !SHA.test(head) || typeof may !== 'function') throw new TypeError('the second merge-order check needs a repository, the lane\'s PR number, its commit and may()');
    const number = lane.pr_number;
    const vars = { owner, name, number };

    const c = await check({ repo, lane, head_sha: head });
    const out = (state, text, more) => ({ state, text, waits_for: [], before: [], ...(c.unread ? { unread: c.unread } : {}), ...more });
    if (c.limit) {
      const r = await d.gate.limited({ status: 429, headers: c.limit.headers, message: c.limit.message });
      return out('unchecked', `marked ready; the second merge-order check met GitHub's rate limit, and ${r ? 'every write by Mako has stopped' : 'whether Mako\'s other writes have stopped is not known'}`);
    }
    if (c.unchecked) return out('unchecked', `marked ready, but the second merge-order check gave no answer: ${c.unchecked}`);
    if (c.left) return out('left', `marked ready, and then changed by somebody else: ${c.left}`);
    if (c.order === 'needs_main') return out('kept', 'marked ready, but main has moved and it now conflicts with main, which must be merged in');
    const ahead = c.others.filter((n) => n < number);
    const before = c.others.filter((n) => n > number);
    if (!ahead.length) return out('kept', before.length ? `marked ready; it must merge before ${names(before)}, which became ready too and conflicts with it` : 'marked ready', { before });

    // The higher number waits. Inside the gate: one look, may(), then the write.
    const conflict = `it conflicts with ${names(ahead)}, which became ready at the same time`;
    const more = { waits_for: ahead, before };
    let left = null;
    let why = null;
    let sent = false;
    let over = false; // the gate gave up waiting: nothing may be written after that
    const r = await d.gate.run(async () => {
      const a = answerOf(await d.call('/graphql', { query: LOOK, variables: vars }));
      if (isLimit(a)) return { status: 429, headers: a.headers, message: a.message };
      const p = a.status === 200 && !a.fault && a.data.repository && a.data.repository.pullRequest;
      if (!p || typeof p.id !== 'string' || p.id === '' || p.number !== number || typeof p.isDraft !== 'boolean') why = 'GitHub didn\'t show the PR';
      else if (p.state !== 'OPEN' || p.isDraft || p.headRefOid !== head) left = p.state !== 'OPEN' ? 'it is not open any more' : p.isDraft ? 'somebody put it back to draft' : 'a new commit came in';
      else {
        let ok;
        try { ok = await may(); } catch { /* not a plain true */ }
        if (ok !== true) why = 'Mako may not write for this lane now';
      }
      if (left || why || over) return { status: 200 };
      sent = true;
      const w = answerOf(await d.call('/graphql', { query: BACK, variables: { id: p.id } }));
      return { ...w, id: p.id };
    });
    over = true;
    if (left) return out('left', `marked ready, and then changed by somebody else: ${left}`, more);
    if (why) return out('refused', `still ready, though ${conflict}: ${why}`, more);
    const unknown = (what) => out('unknown', `${conflict}, and whether it was put back to draft is not known: ${what}`, more);
    if (!r || r.ok !== true) {
      const code = r && r.code;
      if (sent && (!r || code === 'outcome_unknown')) return unknown('GitHub gave no clear answer');
      // The gate's reason for a refusal of GitHub's quotes it; its other reasons are its own words.
      const reason = !r ? 'the write gate gave no answer' : code === 'outcome_unknown' ? 'GitHub didn\'t answer the last look; nothing was written'
        : code === 'refused_by_github' ? 'GitHub refused it' : r.reason;
      return out('refused', `still ready, though ${conflict}: ${reason}`, more);
    }
    const a = r.answer || {};
    const payload = a.data && a.data.convertPullRequestToDraft;
    if (REFUSALS.has(a.fault) && !payload) return out('refused', `still ready, though ${conflict}: GitHub refused it (${a.fault})`, more);
    const done = !a.fault && payload && payload.pullRequest;
    if (!done || done.id !== a.id || done.isDraft !== true) return unknown('GitHub\'s answer doesn\'t say so');
    return out('draft', `back to draft: it waits for ${names(ahead)}, which became ready at the same time and conflicts with it`, more);
  };
}

module.exports = { createRecheck, BACK, READS };
