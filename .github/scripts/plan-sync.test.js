'use strict';
// Run: node .github/scripts/plan-sync.test.js
//
// The plan sync (S03) keeps one issue per docs/PLAN-1.1.md session, and only ever touches issues the
// workflow itself opened. Fixtures model GitHub's REST and GraphQL answers; no token or network.

const fs = require('fs');
const path = require('path');
const { syncPlan, parsePlan, githubApi, githubBoard, COLUMNS, LABELS, MILESTONE, BOT, MARKER } = require('./plan-sync');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}
function eq(a, b, label) { assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`); }
async function throws(fn, pattern, label) {
  try { await fn(); assert(false, `${label} (did not throw)`); }
  catch (e) { assert(pattern.test(e.message), `${label} (${e.message})`); }
}

const HEAD = '| # | Session | Done when | Auth | Lane | Needs | Status |\n|---|---|---|---|---|---|---|\n';
const row = (id, title, status, extra = {}) =>
  `| ${id} | **${title}.** ${extra.text || 'Do it.'} | ${extra.done || 'Done.'} | ${extra.auth || 'High'} | ${extra.lane || 'cloud'} | ${extra.needs || 'S01'} | ${status} |\n`;
const plan = (...rows) => `# Plan\n\n${HEAD}${rows.join('')}\nAfter the table.\n`;
const URL = 'https://github.com/o/r/blob/main/docs/PLAN-1.1.md';

// A fake repository: labels, milestones, issues and pull requests (by number) and PRs for getPr.
// Records every write. Milestones report open_issues and closed_issues counted from the fake's issues
// and pull requests, as GitHub's do, plus `extra` items: milestone items the listing misses (the
// partial-listing guard refuses on them), or `counts` to set GitHub's numbers outright.
// `listing` replaces what listIssues returns, to model a bad listing.
function fakeRepo({ labels = [], milestones = [], issues = [], prs = {}, listing = null } = {}) {
  const state = { labels: labels.map((name) => ({ name })), milestones: [...milestones], issues: new Map(), writes: [] };
  let next = 100;
  for (const i of issues) state.issues.set(i.number, { node_id: `N${i.number}`, body: '', state: 'open', labels: [], milestone: null, ...i });
  const api = {
    listLabels: async () => state.labels,
    createLabel: async (l) => { state.labels.push(l); state.writes.push(['label', l.name]); },
    listMilestones: async () => state.milestones.map((m) => {
      const inIt = [...state.issues.values()].filter((i) => i.milestone === m.number);
      const counts = m.counts || { open_issues: inIt.filter((i) => i.state === 'open').length + (m.extra || 0), closed_issues: inIt.filter((i) => i.state === 'closed').length };
      return { number: m.number, title: m.title, ...counts };
    }),
    createMilestone: async (title) => { const m = { number: 7, title }; state.milestones.push(m); state.writes.push(['milestone', title]); return m; },
    listIssues: async () => (listing ? listing() : [...state.issues.values()]).map((i) => ({ ...i, labels: [...i.labels] })),
    createIssue: async (f) => {
      const i = { number: next++, node_id: `N${next - 1}`, state: 'open', user: BOT, ...f };
      state.issues.set(i.number, i); state.writes.push(['create', i.number, f.title]); return i;
    },
    updateIssue: async (n, f) => {
      const i = state.issues.get(n);
      if (i.user !== BOT) throw new Error(`touched someone else's issue #${n}`);
      Object.assign(i, f); state.writes.push(['update', n, Object.keys(f).sort().join(',')]);
    },
    getPr: async (n) => { if (!(n in prs)) throw new Error(`unexpected PR #${n}`); return prs[n]; },
  };
  return { api, state };
}
function fakeBoard(columns = COLUMNS) {
  const placed = [], removed = [];
  return { placed, removed, board: {
    columns: async () => Object.fromEntries(columns.map((c) => [c, `opt-${c}`])),
    place: async (node, option) => { placed.push([node, option]); },
    remove: async (node) => { removed.push(node); },
  } };
}

(async () => {
  process.stdout.write('\nparsing docs/PLAN-1.1.md\n');
  const real = parsePlan(fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'PLAN-1.1.md'), 'utf8'));
  assert(real.length >= 20, `the real plan parses (${real.length} sessions)`);
  const s03 = real.find((s) => s.id === 'S03');
  assert(s03 && s03.title === 'Plan to issues', `S03's title is read from its bold text (${s03 && s03.title})`);
  assert(real.some((s) => s.status.kind === 'hold'), 'the real plan has HOLD rows and they parse');
  assert(real.some((s) => s.status.kind === 'dropped'), 'the real plan has a DROPPED row and it parses');
  assert(real.find((s) => s.id === 'S06').sensitive, 'S06 ("Sensitive.") is marked sensitive');
  assert(!real.find((s) => s.id === 'S08').sensitive, 'S08 is not marked sensitive');
  for (const id of ['S06', 'S10', 'S24', 'S26', 'S28', 'S67']) assert(real.find((s) => s.id === id).sensitive, `${id} is marked sensitive`);
  assert(s03.sensitive, 'S03 (a new .github/ workflow) is marked sensitive');
  assert(!parsePlan(plan(row('S09', 'Labels', 'READY', { text: 'Labels (needs-blue, sensitive, security-alert).' })))[0].sensitive,
    'a lowercase label list ("sensitive, security-alert") does not mark a row sensitive');
  await throws(() => parsePlan(plan(row('S01', 'A', 'MAYBE'))), /unknown status "MAYBE"/, 'an unknown status throws');
  await throws(() => parsePlan('# no table'), /header not found/, 'a missing table throws');
  await throws(() => parsePlan(plan('| S01 | **A.** | x | High | cloud | READY |\n')), /6 cells/, 'a row with a missing cell throws');
  await throws(() => parsePlan(plan(row('S01', 'A', 'READY'), row('S01', 'B', 'READY'))), /appears twice/, 'a duplicate session id throws');
  for (const interruption of ['\n', '<!-- note -->\n', '## Accidental subheading\n']) {
    const { api, state } = fakeRepo();
    const { board, placed, removed } = fakeBoard();
    const markdown = plan(row('S01', 'A', 'READY'), row('S02', 'B', 'READY'), interruption, row('S03', 'C', 'READY'));
    await throws(() => syncPlan({ markdown, planUrl: URL, api, board }),
      /interrupted session table.*S03/, 'an interrupted session table fails visibly');
    eq(state.writes, [], 'a partial table produces no repository writes');
    eq([placed, removed], [[], []], 'a partial table produces no board writes');
  }
  {
    const { api, state } = fakeRepo();
    const markdown = plan(row('S01', 'A', 'READY'), row('S02', 'B', 'READY')).replace(/^\|---.*\n/m, '');
    await throws(() => syncPlan({ markdown, planUrl: URL, api }),
      /invalid session table separator/, 'a missing separator cannot silently drop the first row');
    eq(state.writes, [], 'a missing separator produces no repository writes');
  }
  for (const interruption of ['## Accidental\n', '# Accidental\n']) {
    // The table sits under a `##` heading, as in the real plan; a heading at that level or higher
    // straight after a row (no blank line) is an interruption, not the next section.
    const { api, state } = fakeRepo();
    const markdown = `# Plan\n## Sessions\n${HEAD}${row('S01', 'A', 'READY')}${row('S02', 'B', 'READY')}${interruption}${row('S03', 'C', 'READY')}\nAfter.\n`;
    await throws(() => syncPlan({ markdown, planUrl: URL, api }),
      /interrupted session table before S03 on line 8 /, `a same-or-higher-level heading inside the table fails visibly (${interruption.trim()})`);
    eq(state.writes, [], 'a table broken by a same-level heading produces no repository writes');
  }
  process.stdout.write('\nrow IDs past S99\n');
  {
    const ids = parsePlan(plan(row('S99', 'A', 'READY'), row('S100', 'B', 'READY'), row('S101', 'C', 'READY'))).map((s) => s.id);
    eq(ids, ['S99', 'S100', 'S101'], 'a three-digit row ID (S100) parses after S99');
    for (const bad of ['S2', 'S010', 'S1000', 'S10a'])
      await throws(() => parsePlan(plan(row('S01', 'A', 'READY'), row(bad, 'B', 'READY'))), new RegExp(`bad session id "${bad}"`), `"${bad}" is still refused as a row ID`);
    const { api, state } = fakeRepo();
    const markdown = plan(row('S01', 'A', 'READY'), row('S02', 'B', 'READY'), '\n', row('S100', 'C', 'READY'));
    await throws(() => syncPlan({ markdown, planUrl: URL, api }),
      /interrupted session table.*S100/, 'a three-digit row after a break still fails as an interrupted table');
    eq(state.writes, [], 'and writes nothing');
  }
  {
    const { api, state } = fakeRepo({
      labels: LABELS.map((l) => l.name), milestones: [{ number: 3, title: MILESTONE }],
      issues: [{ number: 3, title: 'S100: old title', user: BOT, milestone: 3 }],
    });
    await syncPlan({ markdown: plan(row('S100', 'New title', 'READY')), planUrl: URL, api });
    eq(state.issues.get(3).title, 'S100: New title', 'an S100 sync issue is found by its title and renamed, not opened again');
    assert(state.writes.every((w) => w[0] !== 'create'), 'no duplicate issue is opened for S100');
  }
  {
    const { api } = fakeRepo({ issues: [
      { number: 5, title: 'S100: a', user: BOT }, { number: 6, title: 'S100: b', user: BOT }] });
    await throws(() => syncPlan({ markdown: plan(row('S100', 'A', 'READY')), planUrl: URL, api }),
      /two sync issues for S100 \(#5, #6\)/, 'two sync issues for S100 throw, as for a two-digit row');
  }
  {
    const markdown = `# Plan\n## Sessions\n${HEAD}${row('S01', 'A', 'READY')}\n## Other table\n${row('S02', 'B', 'READY')}`;
    eq(parsePlan(markdown).map((s) => s.id), ['S01'], 'a session-shaped row in a different section is outside the table');
  }

  process.stdout.write('\nfirst run: labels, milestone, one issue per session\n');
  {
    const { api, state } = fakeRepo({ prs: { 9: { state: 'open', draft: true } } });
    const md = plan(
      row('S01', 'Guardrails', 'DONE (#44)'),
      row('S02', 'Plan to issues', 'READY', { auth: 'Max' }),
      row('S03', 'Alerts', 'IN PROGRESS (#9)', { text: 'Sensitive. Uses @someone.' }),
      row('S04', 'Design', 'HOLD (Blue)', { lane: 'blue', auth: 'Medium' }),
      row('S05', 'Roles', 'NEEDS BLUE (package)'),
      row('S06', 'Composer', 'DROPPED (folded into S16)', { auth: '—', lane: '—', needs: '—' }));
    const summary = await syncPlan({ markdown: md, planUrl: URL, api });
    eq(state.labels.map((l) => l.name).sort(), LABELS.map((l) => l.name).sort(), 'every label is created');
    assert(state.milestones.some((m) => m.title === MILESTONE), 'the milestone is created');
    eq(summary.map((s) => s.column), ['Done', 'Ready', 'Running', 'Hold', 'Needs Blue', null], 'columns follow the status');
    const byTitle = Object.fromEntries([...state.issues.values()].map((i) => [i.title.slice(0, 3), i]));
    eq(Object.keys(byTitle).sort(), ['S01', 'S02', 'S03', 'S04', 'S05'], 'no issue is opened for a DROPPED session');
    eq(byTitle.S01.state, 'closed', 'a DONE session\'s issue is closed');
    eq(byTitle.S02.title, 'S02: Plan to issues', 'titles are `Sxx: <title>`');
    eq(byTitle.S02.labels, ['authority: max', 'lane: cloud', 'status: ready'], 'a READY row gets status, authority and lane labels');
    eq(byTitle.S03.labels, ['authority: high', 'lane: cloud', 'sensitive', 'status: running'], 'a sensitive row is labelled sensitive');
    eq(byTitle.S04.labels, ['authority: medium', 'hold', 'lane: blue', 'status: hold'], 'a HOLD row is labelled hold, never ready');
    assert(byTitle.S05.labels.includes('needs-blue'), 'a NEEDS BLUE row is labelled needs-blue');
    assert(byTitle.S02.milestone === 7, 'issues are in the milestone');
    assert(byTitle.S02.body.startsWith(MARKER), 'bodies start with the generated-file marker');
    assert(byTitle.S03.body.includes('at-someone') && !byTitle.S03.body.includes('@'), 'mentions are neutralised (no `@` in generated text)');

    process.stdout.write('\nsecond run with no plan change writes nothing\n');
    state.writes.length = 0;
    await syncPlan({ markdown: md, planUrl: URL, api });
    eq(state.writes, [], 'an unchanged plan makes no writes');

    process.stdout.write('\nstatus changes move the issue\n');
    const md2 = md.replace('| HOLD (Blue) |', '| READY |').replace('| DONE (#44) |', '| READY |');
    await syncPlan({ markdown: md2, planUrl: URL, api });
    eq(byTitle.S04.labels, ['authority: medium', 'lane: blue', 'status: ready'], 'HOLD to READY swaps the labels');
    eq(byTitle.S01.state, 'open', 'a row set back from DONE reopens its issue');
  }

  process.stdout.write('\nownership: only the workflow\'s own `Sxx: ` issues are touched\n');
  {
    const { api, state } = fakeRepo({
      labels: LABELS.map((l) => l.name), milestones: [{ number: 3, title: MILESTONE }],
      issues: [
        { number: 1, title: 'S02: something Blue wrote', user: 'ABlueAI' },
        { number: 2, title: 'agent-roles package (S28)', user: 'ABlueAI' },
        { number: 3, title: 'S02: old title', user: BOT, labels: ['agent-claimed', 'status: hold'], milestone: 3 },
        { number: 4, title: 'Security alert: unapproved change on main', user: BOT, labels: ['security-alert'] },
      ],
    });
    await syncPlan({ markdown: plan(row('S02', 'New title', 'READY')), planUrl: URL, api });
    const i3 = state.issues.get(3);
    eq(i3.title, 'S02: New title', 'the workflow\'s own issue is renamed to match the plan');
    eq(i3.labels, ['agent-claimed', 'authority: high', 'lane: cloud', 'status: ready'], 'labels the sync does not manage (agent-claimed) are kept');
    eq(state.issues.get(1).title, 'S02: something Blue wrote', 'an `Sxx: ` issue opened by someone else is untouched');
    eq(state.issues.get(4).labels, ['security-alert'], 'the merge audit\'s issue is untouched');
    assert(state.writes.every((w) => w[0] !== 'create'), 'no duplicate issue is opened when one exists');
  }
  {
    const { api } = fakeRepo({ issues: [
      { number: 5, title: 'S02: a', user: BOT }, { number: 6, title: 'S02: b', user: BOT }] });
    await throws(() => syncPlan({ markdown: plan(row('S02', 'A', 'READY')), planUrl: URL, api }),
      /two sync issues for S02 \(#5, #6\)/, 'two sync issues for one session throw instead of guessing');
  }
  {
    const { api, state } = fakeRepo({ issues: [{ number: 8, title: 'S27: Composer', user: BOT }] });
    await syncPlan({ markdown: plan(row('S27', 'Composer', 'DROPPED (folded)')), planUrl: URL, api });
    eq([state.issues.get(8).state, state.issues.get(8).state_reason], ['closed', 'not_planned'], 'a DROPPED session\'s existing issue is closed as not planned');
  }

  {
    const { api, state } = fakeRepo({ issues: [{ number: 8, title: 'S27: Composer', user: BOT, state: 'closed', state_reason: 'not_planned', labels: ['status: done'] }] });
    await syncPlan({ markdown: plan(row('S27', 'Composer', 'DONE (#60)')), planUrl: URL, api });
    eq([state.issues.get(8).state, state.issues.get(8).state_reason], ['closed', 'completed'], 'a row going from DROPPED to DONE re-closes its issue as completed');
  }

  process.stdout.write('\nS33 guard: a listing that misses every existing sync issue refuses and creates nothing\n');
  {
    // The 2026-10-22 run: sync issues exist in the milestone, but the listing came back without them.
    const md = plan(row('S01', 'Guardrails', 'DONE (#44)'), row('S02', 'Plan', 'READY'), row('S03', 'Alerts', 'HOLD (Blue)'));
    const first = fakeRepo();
    await syncPlan({ markdown: md, planUrl: URL, api: first.api });
    eq(first.state.issues.size, 3, 'a first run opens the three sync issues');
    const existing = [...first.state.issues.values()];
    for (const [name, listing] of [['empty', () => []], ['other issues only', () => [{ number: 1, title: 'S01: someone else', user: 'ABlueAI', labels: [], milestone: null, state: 'open' }]]]) {
      const { api, state } = fakeRepo({ labels: LABELS.map((l) => l.name), milestones: [{ number: 7, title: MILESTONE }], issues: existing, listing });
      const { board, placed, removed } = fakeBoard();
      const lines = [];
      await throws(() => syncPlan({ markdown: md, planUrl: URL, api, board, log: (l) => lines.push(l) }),
        /refusing to create issues: the listing found no sync issues, but milestone "1\.1 Month 1" holds 3 issues/,
        `a listing with ${name} while 3 sync issues exist throws`);
      eq(state.writes, [], `nothing is created or edited (${name})`);
      eq([placed.length, removed.length], [0, 0], `the board is not touched (${name})`);
      assert(lines.some((l) => /^listed \d+ issues and pull requests, 0 of them sync issues; milestone "1\.1 Month 1" holds 3 issues and pull requests, of which the listing found 0$/.test(l)), `the run logs what the listing found (${name})`);
    }
    {
      // Only labels are missing: still nothing is written, because the guard runs before any write.
      const { api, state } = fakeRepo({ milestones: [{ number: 7, title: MILESTONE }], issues: existing, listing: () => [] });
      await throws(() => syncPlan({ markdown: md, planUrl: URL, api }), /refusing to create issues/, 'the guard runs before missing labels are created');
      eq(state.writes, [], 'no label is created by a refused run');
    }
    {
      // The milestone holds only a pull request: still refused (the milestone counts pull requests too).
      const { api, state } = fakeRepo({ labels: LABELS.map((l) => l.name), milestones: [{ number: 7, title: MILESTONE, extra: 1 }] });
      await throws(() => syncPlan({ markdown: md, planUrl: URL, api }), /holds 1 issues/, 'a milestone holding anything blocks an empty listing');
      eq(state.writes, [], 'and creates nothing');
    }
    {
      const { api, state } = fakeRepo({ labels: LABELS.map((l) => l.name), milestones: [{ number: 7, title: MILESTONE, counts: { open_issues: 2 } }] });
      await throws(() => syncPlan({ markdown: md, planUrl: URL, api }), /gave no readable issue count/, 'an unreadable milestone count refuses');
      eq(state.writes, [], 'and creates nothing');
    }
    {
      // An empty milestone (a first run that failed after creating it) is not evidence: issues are created.
      const { api, state } = fakeRepo({ labels: LABELS.map((l) => l.name), milestones: [{ number: 7, title: MILESTONE }] });
      await syncPlan({ markdown: md, planUrl: URL, api });
      eq(state.issues.size, 3, 'an existing but empty milestone lets the first issues be created');
    }
    {
      // A normal run with the real issues listed passes the guard and writes nothing.
      const { api, state } = fakeRepo({ labels: LABELS.map((l) => l.name), milestones: [{ number: 7, title: MILESTONE }], issues: existing });
      await syncPlan({ markdown: md, planUrl: URL, api });
      eq(state.writes, [], 'a run whose listing finds the sync issues is not refused');
    }
  }

  process.stdout.write('\nissue #156 guard: a listing that finds fewer milestone items than GitHub counts refuses and creates nothing\n');
  {
    // Three sync issues and one merged pull request in the milestone, plus Blue's own issue outside it.
    const md = plan(row('S01', 'Guardrails', 'DONE (#44)'), row('S02', 'Plan', 'READY'), row('S03', 'Alerts', 'HOLD (Blue)'));
    const first = fakeRepo();
    await syncPlan({ markdown: md, planUrl: URL, api: first.api });
    const syncIssues = [...first.state.issues.values()];
    const pr = { number: 50, title: 'S02: the plan PR', user: BOT, pull_request: true, milestone: 7, state: 'closed', labels: [] };
    const blues = { number: 60, title: 'A note from Blue', user: 'ABlueAI', milestone: null, state: 'open', labels: [] };
    const existing = [...syncIssues, pr, blues];
    const repo = (listing, extra = {}) => fakeRepo({ labels: LABELS.map((l) => l.name), milestones: [{ number: 7, title: MILESTONE, ...extra }], issues: existing, listing });
    const without = (...numbers) => () => existing.filter((i) => !numbers.includes(i.number));
    const s02 = syncIssues.find((i) => i.title.startsWith('S02: ')).number;

    for (const [name, listing, found] of [
      ['some sync issues missing (one of three, as a dropped page would)', without(s02), 3],
      ['only the pull request missing (the listing still dropped a milestone item)', without(50), 3],
      ['none of the sync issues, the pull request still listed', without(...syncIssues.map((i) => i.number)), 1],
      ['one sync issue missing and the pull request listed twice (a shifted page boundary)', () => [...without(s02)(), pr], 3],
    ]) {
      const { api, state } = repo(listing);
      const { board, placed, removed } = fakeBoard();
      const lines = [];
      const pattern = found === 1
        ? /refusing to create issues: the listing found no sync issues, but milestone "1\.1 Month 1" holds 4 issues/
        : new RegExp(`refusing to create issues: milestone "1\\.1 Month 1" holds 4 issues and pull requests, but the listing found ${found} of them`);
      await throws(() => syncPlan({ markdown: md, planUrl: URL, api, board, log: (l) => lines.push(l) }), pattern, `${name}: the run throws`);
      eq(state.writes, [], `${name}: nothing is created or edited`);
      eq([placed.length, removed.length], [0, 0], `${name}: the board is not touched`);
      assert(lines.some((l) => l.endsWith(`holds 4 issues and pull requests, of which the listing found ${found}`)), `${name}: the run logs both counts`);
    }
    {
      // Labels missing too: the partial-listing guard still runs before any write.
      const { api, state } = fakeRepo({ milestones: [{ number: 7, title: MILESTONE }], issues: existing, listing: without(s02) });
      await throws(() => syncPlan({ markdown: md, planUrl: URL, api }), /but the listing found 3 of them/, 'the partial-listing guard runs before missing labels are created');
      eq(state.writes, [], 'no label is created by a run the partial-listing guard refused');
    }
    {
      const { api, state } = repo(null, { counts: { open_issues: 3, closed_issues: null } });
      await throws(() => syncPlan({ markdown: md, planUrl: URL, api }), /milestone "1\.1 Month 1" gave no readable issue count, but the listing found 4/,
        'an unreadable milestone count refuses even when the listing finds sync issues');
      eq(state.writes, [], 'and creates nothing');
    }
    {
      // The complete listing, pull request included: not refused, and an unchanged plan writes nothing.
      const { api, state } = repo(null);
      const { board, placed } = fakeBoard();
      const lines = [];
      await syncPlan({ markdown: md, planUrl: URL, api, board, log: (l) => lines.push(l) });
      eq(state.writes, [], 'a complete listing is not refused and an unchanged plan writes nothing');
      eq(placed.length, 3, 'and each sync issue is placed on the board');
      assert(lines.some((l) => /^listed 5 issues and pull requests, 3 of them sync issues; milestone "1\.1 Month 1" holds 4 issues and pull requests, of which the listing found 4$/.test(l)),
        'the run logs the complete counts');
    }
    {
      // A complete listing with a new plan row: exactly one issue is created, and the bot's PR titled
      // `S02: ` is never taken for S02's sync issue.
      const { api, state } = repo(null);
      const md4 = plan(row('S01', 'Guardrails', 'DONE (#44)'), row('S02', 'Plan', 'READY'), row('S03', 'Alerts', 'HOLD (Blue)'), row('S04', 'New', 'READY'));
      await syncPlan({ markdown: md4, planUrl: URL, api });
      eq(state.writes.filter((w) => w[0] === 'create').map((w) => w[2]), ['S04: New'], 'a new plan row on a complete listing opens exactly one issue');
      eq(state.issues.get(50).title, 'S02: the plan PR', 'a pull request is never adopted as a sync issue');
      eq(state.issues.get(60).title, 'A note from Blue', 'an issue outside the milestone is untouched');
    }
    {
      // The bot's PR titled for a row that has no sync issue yet: a new issue is opened, the PR is left alone.
      const pr4 = { number: 51, title: 'S04: the PR for S04', user: BOT, pull_request: true, milestone: 7, state: 'open', labels: [] };
      const { api, state } = fakeRepo({ labels: LABELS.map((l) => l.name), milestones: [{ number: 7, title: MILESTONE }], issues: [...syncIssues, blues, pr4] });
      const md4 = plan(row('S01', 'Guardrails', 'DONE (#44)'), row('S02', 'Plan', 'READY'), row('S03', 'Alerts', 'HOLD (Blue)'), row('S04', 'New', 'READY'));
      await syncPlan({ markdown: md4, planUrl: URL, api });
      eq(state.writes.filter((w) => w[0] === 'create').map((w) => w[2]), ['S04: New'], 'a bot PR titled for a new row does not stop its issue being opened');
      eq(state.writes.filter((w) => w[1] === 51), [], 'and the PR gets no write');
    }
    {
      // GitHub's open/closed split differs from the listing's (3 open, 1 closed) but the total matches:
      // only the total is compared (see plan-sync.js), so the run goes ahead.
      const { api, state } = repo(null, { counts: { open_issues: 4, closed_issues: 0 } });
      await syncPlan({ markdown: md, planUrl: URL, api });
      eq(state.writes, [], 'a listing whose total matches but whose open/closed split differs is not refused');
    }
    {
      // An issue outside the milestone missing from the listing misses no sync issue: not refused.
      const { api, state } = repo(without(60));
      await syncPlan({ markdown: md, planUrl: URL, api });
      eq(state.writes, [], 'a listing that misses only an item outside the milestone is not refused');
    }
    {
      // More found than GitHub counts (an item added to the milestone while the run listed): no item is missed.
      const { api, state } = repo(null, { counts: { open_issues: 2, closed_issues: 1 } });
      const lines = [];
      await syncPlan({ markdown: md, planUrl: URL, api, log: (l) => lines.push(l) });
      eq(state.writes, [], 'a listing that finds more milestone items than the count is not refused');
      assert(lines.some((l) => /^the listing found 1 more items in milestone "1\.1 Month 1" than GitHub counts there/.test(l)), 'and the surplus is logged');
    }
  }

  process.stdout.write('\nIN PROGRESS shows Ready to merge only while its PR is open and not a draft\n');
  for (const [pr, want] of [[{ state: 'open', draft: false }, 'Ready to merge'], [{ state: 'open', draft: true }, 'Running'], [{ state: 'closed', draft: false }, 'Running']]) {
    const { api } = fakeRepo({ prs: { 9: pr } });
    const [s] = await syncPlan({ markdown: plan(row('S03', 'A', 'IN PROGRESS (#9)')), planUrl: URL, api });
    eq(s.column, want, `PR ${pr.state}${pr.draft ? ' draft' : ''} -> ${want}`);
  }

  process.stdout.write('\nthe board\n');
  {
    const { api, state } = fakeRepo();
    const { board, placed, removed } = fakeBoard();
    const markdown = plan(row('S01', 'A', 'READY'), row('S02', 'B', 'IN PROGRESS (#9)'));
    await throws(() => syncPlan({ markdown, planUrl: URL, api, board }),
      /unexpected PR #9/, 'a failed PR lookup fails the sync visibly');
    eq(state.writes, [], 'a failed PR lookup leaves labels, milestone and issues unchanged');
    eq([placed, removed], [[], []], 'a failed PR lookup leaves the board unchanged');
  }
  {
    const { api } = fakeRepo({ prs: { 9: { state: 'open', draft: false } } });
    const { board, placed } = fakeBoard();
    await syncPlan({ markdown: plan(row('S01', 'A', 'READY'), row('S02', 'B', 'IN PROGRESS (#9)'), row('S03', 'C', 'DROPPED (x)')), planUrl: URL, api, board });
    eq(placed, [['N100', 'opt-Ready'], ['N101', 'opt-Ready to merge']], 'each issue is placed in its column; DROPPED rows stay off the board');
  }
  {
    const { api, state } = fakeRepo();
    const { board, placed, removed } = fakeBoard();
    const md = plan(row('S01', 'A', 'READY', { text: 'Sensitive.' }));
    await syncPlan({ markdown: md, planUrl: URL, api, board });
    const issue = state.issues.get(100);
    await syncPlan({ markdown: md.replace('| READY |', '| DROPPED (folded) |'), planUrl: URL, api, board });
    eq(removed, ['N100'], 'a placed session that becomes DROPPED is removed from the board');
    eq([issue.state, issue.state_reason, issue.labels], ['closed', 'not_planned', []], 'and its issue is closed as not planned without managed labels');
    state.writes.length = 0;
    await syncPlan({ markdown: md.replace('| READY |', '| DROPPED (folded) |'), planUrl: URL, api, board });
    eq(state.writes, [], 'a DROPPED issue already tidied is not written again');
    eq(placed.length, 1, 'and is never placed again');
  }
  {
    const { api, state } = fakeRepo();
    const { board } = fakeBoard(COLUMNS.filter((c) => c !== 'Hold'));
    await throws(() => syncPlan({ markdown: plan(row('S01', 'A', 'READY')), planUrl: URL, api, board }),
      /missing: Hold/, 'a board without a Hold column throws');
    eq(state.writes, [], 'a missing board column leaves labels, milestone and issues unchanged');
  }

  process.stdout.write('\nthe REST adapter\n');
  {
    const calls = [];
    const github = {
      paginate: async (fn, params) => fn(params),
      rest: { issues: { listForRepo: (p) => { calls.push(p); return [
        { number: 1, node_id: 'A', title: 'S01: x', body: null, state: 'open', labels: [{ name: 'hold' }, 'plain'], milestone: { number: 3 }, user: { login: BOT } },
        { number: 2, title: 'S02: pr', labels: [], user: { login: BOT }, pull_request: {} }]; } } },
    };
    const issues = await githubApi(github, { owner: 'o', repo: 'r' }).listIssues();
    eq(issues, [
      { number: 1, node_id: 'A', title: 'S01: x', body: '', state: 'open', state_reason: null, labels: ['hold', 'plain'], milestone: 3, user: BOT, pull_request: false },
      { number: 2, node_id: undefined, title: 'S02: pr', body: '', state: undefined, state_reason: null, labels: [], milestone: null, user: BOT, pull_request: true }],
      'issues are normalised, and pull requests are kept and marked (the partial-listing guard counts them)');
    eq(calls[0].state, 'all', 'closed issues are listed too, so a reopened plan row never opens a duplicate');
  }

  process.stdout.write('\nthe GraphQL board adapter\n');
  {
    const { api, state } = fakeRepo();
    const mutations = [];
    const graphql = async (query, vars) => {
      if (/projectV2\(number/.test(query)) {
        return { user: { projectV2: {
          id: 'P', field: { id: 'F', options: COLUMNS.map((name) => ({ id: name, name })) },
        } } };
      }
      if (/\bitems\(/.test(query)) {
        if (vars.cursor === 'next') throw new Error('board page unavailable');
        return { node: { items: { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'next' } } } };
      }
      if (/^mutation/.test(query)) mutations.push(vars);
      return { addProjectV2ItemById: { item: { id: 'ITEM' } } };
    };
    const board = githubBoard(graphql, { login: 'x', number: 1 });
    await throws(() => syncPlan({ markdown: plan(row('S01', 'A', 'READY')), planUrl: URL, api, board }),
      /board page unavailable/, 'a failed board page read fails the sync visibly');
    eq([state.writes, mutations], [[], []], 'a failed board page read produces no repository or board writes');
  }
  {
    const mutations = [];
    const pages = [];
    const item = (nodeId, optionId) => ({
      id: `item-${nodeId}`,
      content: { id: nodeId },
      fieldValueByName: optionId ? { optionId } : null,
    });
    const graphql = async (query, vars) => {
      if (/^mutation/.test(query)) {
        mutations.push(vars);
        return { addProjectV2ItemById: { item: { id: 'item-I5' } } };
      }
      if (/projectV2\(number/.test(query)) {
        return { user: { projectV2: { id: 'P', field: { id: 'F', options: [{ id: 'ready', name: 'Ready' }] } } } };
      }
      if (/\bitems\(/.test(query)) {
        pages.push(vars);
        const first = vars.cursor == null;
        const includeArchived = /archivedStates:\s*\[ARCHIVED, NOT_ARCHIVED\]/.test(query);
        const laterItems = [item('I3', 'hold')];
        if (includeArchived) laterItems.unshift(item('I2', 'ready'));
        return { node: { items: {
          nodes: first ? [item('I1', 'ready'), item('I4')] : laterItems,
          pageInfo: { hasNextPage: first, endCursor: first ? 'next' : null },
        } } };
      }
      throw new Error('unexpected board query');
    };
    const b = githubBoard(graphql, { login: 'x', number: 1 });
    await b.columns();
    await b.place('I1', 'ready');
    eq(mutations.splice(0), [], 'placing a card already in its desired column makes no mutations');
    await b.remove('I2');
    await b.remove('I2');
    eq(mutations.splice(0), [{ project: 'P', item: 'item-I2' }], 'a dropped session’s archived card on a later page is deleted once');
    await b.place('I3', 'ready');
    await b.place('I4', 'ready');
    await b.place('I5', 'ready');
    await b.place('I5', 'ready');
    eq(mutations.splice(0), [
      { project: 'P', item: 'item-I3', field: 'F', option: 'ready' },
      { project: 'P', item: 'item-I4', field: 'F', option: 'ready' },
      { project: 'P', content: 'I5' },
      { project: 'P', item: 'item-I5', field: 'F', option: 'ready' },
    ], 'only a missing card is added; changed, unset and new cards get a Status write');
    eq(pages, [{ project: 'P', cursor: null }, { project: 'P', cursor: 'next' }], 'the configured board is read once, across all pages');
  }
  {
    // The board listing's two refusals: an unreadable page, and a cursor that does not advance.
    // Each fake counts its item-page reads, so a missing guard fails the count instead of hanging.
    const listing = (pageFor) => {
      const reads = [];
      const graphql = async (query, vars) => {
        if (/projectV2\(number/.test(query)) {
          return { user: { projectV2: { id: 'P', field: { id: 'F', options: [{ id: 'o1', name: 'Ready' }] } } } };
        }
        if (/\bitems\(/.test(query)) {
          reads.push(vars.cursor);
          if (reads.length > 5) throw new Error('listing loop did not stop');
          return pageFor(vars.cursor);
        }
        throw new Error('unexpected board query');
      };
      return { board: githubBoard(graphql, { login: 'x', number: 1 }), reads };
    };
    for (const [label, page] of [
      ['a null node', { node: null }],
      ['missing nodes', { node: { items: { pageInfo: { hasNextPage: false, endCursor: null } } } }],
      ['missing pageInfo', { node: { items: { nodes: [] } } }],
    ]) {
      const { board, reads } = listing(() => page);
      await throws(() => board.columns(), /board item listing is unreadable/, `an unreadable board listing refuses (${label})`);
      eq(reads.length, 1, `an unreadable board listing stops after one read (${label})`);
      await throws(() => board.place('I1', 'o1'), /columns\(\) must run before place/, `an unreadable listing leaves no snapshot (${label})`);
    }
    {
      const { board, reads } = listing(() => ({ node: { items: { nodes: [], pageInfo: { hasNextPage: true, endCursor: 'same' } } } }));
      await throws(() => board.columns(), /board item listing did not advance/, 'a repeated board cursor refuses');
      eq(reads, [null, 'same'], 'a repeated board cursor stops on the second read');
    }
    {
      const { board, reads } = listing(() => ({ node: { items: { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } } } }));
      await throws(() => board.columns(), /board item listing did not advance/, 'a missing board cursor with more pages refuses');
      eq(reads, [null], 'a missing board cursor stops after one read');
    }
  }
  {
    const calls = [];
    const graphql = async (query, vars) => {
      calls.push([query.replace(/\s+/g, ' ').trim().split(' ').slice(0, 2).join(' '), vars]);
      if (/projectV2\(number/.test(query)) return { user: { projectV2: { id: 'P', field: { id: 'F', options: [{ id: 'o1', name: 'Ready' }, { id: 'o2', name: 'Done' }] } } } };
      if (/addProjectV2ItemById/.test(query)) return { addProjectV2ItemById: { item: { id: 'ITEM' } } };
      if (/\bitems\(/.test(query)) return { node: { items: {
        nodes: [{ id: 'mine', content: { id: 'I2' } }, { id: 'draft', content: {} }, { id: 'hidden', content: null }],
        pageInfo: { hasNextPage: false, endCursor: null },
      } } };
      return {};
    };
    const b = githubBoard(graphql, { login: 'ABlueAI', number: 3 });
    await throws(() => b.place('I1', 'o1'), /columns\(\) must run before place/, 'place() refuses before columns()');
    eq(await b.columns(), { Ready: 'o1', Done: 'o2' }, 'columns() maps the Status options by name');
    eq(calls[0][1], { login: 'ABlueAI', number: 3 }, 'columns() asks for the configured user project');
    calls.length = 0;
    await b.place('I1', 'o2');
    eq(calls.map((c) => c[1]), [{ project: 'P', content: 'I1' }, { project: 'P', item: 'ITEM', field: 'F', option: 'o2' }], 'place() adds the issue, then sets its Status');
    calls.length = 0;
    await b.remove('I2');
    eq(calls.map((c) => c[1]), [{ project: 'P', item: 'mine' }], 'remove() deletes only the matching issue card from the configured project');
    calls.length = 0;
    await b.remove('I3');
    eq(calls.length, 0, 'remove() of an issue absent from the board makes no calls');
    const none = githubBoard(async () => ({ user: { projectV2: null } }), { login: 'x', number: 1 });
    await throws(() => none.columns(), /not found or not readable/, 'a missing project throws');
    const nofield = githubBoard(async () => ({ user: { projectV2: { id: 'P', field: null } } }), { login: 'x', number: 1 });
    await throws(() => nofield.columns(), /no single-select "Status" field/, 'a board without a Status field throws');
  }

  // The workflow's own `script:` block, run the way actions/github-script runs it: as an async
  // function whose only parameters are the names the pinned version passes. Any other free name (as
  // `getOctokit` was, run 41501308744) throws a ReferenceError here instead of on the scheduled run.
  process.stdout.write('\nthe workflow script, with only the names github-script passes\n');
  {
    const workflow = fs.readFileSync(path.join(__dirname, '..', 'workflows', 'plan-sync.yml'), 'utf8');
    // actions/github-script v8.0.0 at this commit: src/main.ts calls callAsyncFunction with exactly
    // these keys. Bumping the pin means re-reading that file and updating SCOPE.
    const PIN = 'actions/github-script@ed597411d8f924073f98dfc5c65a23a2325f34cd';
    const SCOPE = ['require', '__original_require__', 'github', 'octokit', 'context', 'core', 'exec', 'glob', 'io'];
    assert(workflow.includes(`uses: ${PIN} `), 'the workflow pins the github-script commit whose script scope this test models');
    const lines = workflow.split(/\r?\n/);
    const at = lines.findIndex((l) => /^\s*script: \|\s*$/.test(l));
    const indent = at < 0 ? '' : lines[at].match(/^\s*/)[0] + '  ';
    const body = [];
    for (const l of lines.slice(at + 1)) {
      if (l.trim() && !l.startsWith(indent)) break;
      body.push(l.slice(indent.length));
    }
    const source = body.join('\n');
    assert(at >= 0 && /syncPlan\(/.test(source), 'the workflow\'s script block is found');

    const AsyncFunction = Object.getPrototypeOf(async () => null).constructor;
    const PLAN = plan(row('S01', 'A', 'READY'));
    const run = async (env) => {
      const rec = { info: [], warning: [], failed: [], summary: [], api: null, board: null, sync: null };
      class FakeOctokit {
        constructor(opts) { this.auth = opts.auth; this.graphql = async (query, vars) => ({ auth: this.auth, vars }); }
      }
      const github = new FakeOctokit({ auth: 'github-token' });
      const planSync = {
        githubApi: (gh, repo) => { rec.api = { gh, repo }; return { api: true }; },
        githubBoard: (graphql, cfg) => { rec.board = { graphql, cfg }; return { board: true }; },
        syncPlan: async (opts) => { rec.sync = opts; opts.log('S01: ok'); return [{ id: 'S01', column: 'Ready', issue: 5 }]; },
      };
      const modules = {
        fs: { readFileSync: (p, enc) => { if (p !== 'docs/PLAN-1.1.md' || enc !== 'utf8') throw new Error(`unexpected read ${p}`); return PLAN; } },
        './.github/scripts/plan-sync.js': planSync,
      };
      const req = (id) => { if (!(id in modules)) throw new Error(`unexpected require('${id}')`); return modules[id]; };
      const summary = {
        addHeading: (t) => { rec.summary.push(t); return summary; },
        addRaw: (t) => { rec.summary.push(t); return summary; },
        addTable: (rows) => { rec.summary.push(JSON.stringify(rows)); return summary; },
        write: async () => summary,
      };
      const core = {
        info: (m) => rec.info.push(m), warning: (m) => rec.warning.push(m), setFailed: (m) => rec.failed.push(m), summary,
      };
      const scope = {
        require: req, __original_require__: req, github, octokit: github,
        context: { repo: { owner: 'ABlueAI', repo: 'AgentCommandCenter' } }, core, exec: {}, glob: {}, io: {},
      };
      eq(Object.keys(scope), SCOPE, 'the stubbed scope has exactly the pinned names');
      const saved = {};
      for (const k of ['PLAN_BOARD_TOKEN', 'PLAN_BOARD_NUMBER', 'PLAN_BOARD_OWNER']) {
        saved[k] = process.env[k];
        if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
      }
      try { await new AsyncFunction(...SCOPE, source)(...Object.values(scope)); }
      catch (e) { rec.error = e; }
      finally {
        for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      }
      rec.text = JSON.stringify([rec.info, rec.warning, rec.failed, rec.summary]);
      return { rec, github };
    };

    const secret = 'board-token-xyz';
    {
      const { rec, github } = await run({ PLAN_BOARD_TOKEN: secret, PLAN_BOARD_NUMBER: '1', PLAN_BOARD_OWNER: 'ABlueAI' });
      eq(rec.error && `${rec.error.name}: ${rec.error.message}`, undefined, 'with the board connected, the script runs without an error');
      eq(rec.failed, [], 'with the board connected, nothing fails');
      assert(rec.api && rec.api.gh === github, 'issues and labels go through github-script\'s own client (GITHUB_TOKEN)');
      eq(rec.board && rec.board.cfg, { login: 'ABlueAI', number: 1 }, 'the board is the configured user project');
      eq(rec.board && (await rec.board.graphql('q', { a: 1 })), { auth: secret, vars: { a: 1 } },
        'the board\'s GraphQL client is a separate one carrying PLAN_BOARD_TOKEN');
      assert(rec.sync && rec.sync.board && rec.sync.board.board, 'syncPlan gets the board');
      eq(rec.sync && rec.sync.markdown, PLAN, 'syncPlan reads docs/PLAN-1.1.md');
      assert(rec.summary.includes('Board: synced.'), 'the run summary says "Board: synced."');
      assert(rec.info.includes('S01: ok'), 'syncPlan\'s log lines reach the run log');
      assert(!rec.text.includes(secret), 'the board token appears in no log line or summary');
    }
    {
      const { rec } = await run({ PLAN_BOARD_OWNER: 'ABlueAI' });
      eq(rec.error && rec.error.message, undefined, 'with no board configured, the script runs without an error');
      eq(rec.board, null, 'with no board configured, no board client is made');
      assert(rec.sync && rec.sync.board === null, 'with no board configured, issues and labels still sync');
      assert(rec.warning.length === 1 && /step 25/.test(rec.warning[0]), 'with no board configured, the run warns');
      assert(rec.summary.some((t) => /^Board: not connected/.test(t)), 'with no board configured, the summary says so');
    }
    for (const env of [{ PLAN_BOARD_TOKEN: secret }, { PLAN_BOARD_NUMBER: '1' }]) {
      const { rec } = await run({ ...env, PLAN_BOARD_OWNER: 'ABlueAI' });
      assert(!rec.error && rec.failed.length === 1 && /Only one of/.test(rec.failed[0]) && !rec.sync,
        `with only ${Object.keys(env)[0]} set, the run fails before syncing`);
    }
    {
      const { rec } = await run({ PLAN_BOARD_TOKEN: secret, PLAN_BOARD_NUMBER: 'project/1', PLAN_BOARD_OWNER: 'ABlueAI' });
      assert(!rec.error && rec.failed.length === 1 && /must be the project number/.test(rec.failed[0]) && !rec.sync,
        'a PLAN_BOARD_NUMBER that is not a number fails before syncing');
      assert(!rec.text.includes(secret), 'the failure message does not include the board token');
    }
  }

  process.stdout.write(`\nplan-sync: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { process.stderr.write(`  ✗ FAIL: ${e.stack}\n`); process.exit(1); });
