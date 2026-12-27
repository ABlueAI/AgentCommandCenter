'use strict';
// Decision logic for .github/workflows/plan-sync.yml (session S03), kept here so it runs on fixtures.
//
// docs/PLAN-1.1.md's session table is the source of truth. The sync keeps one GitHub issue per
// session, titled `Sxx: <title>`, with labels for its status, authority, lane and sensitivity, in the
// "1.1 Month 1" milestone, and (once Blue connects it) one item per issue on the Project board.
//
// Ownership: the sync only ever touches issues that github-actions[bot] opened AND whose title starts
// with `Sxx: `. An issue anyone else opened is never read or edited, whatever its title, so Blue's
// S28 package issue (`agent-roles package (S28)`) and the runner's claims are never touched. Limit:
// github-actions[bot] is the author for every workflow using GITHUB_TOKEN, not only this one, so an
// `Sxx: ` issue another workflow opened would be adopted (or, as a second one, fail the run visibly).
// No workflow in this repository opens such issues.
//
// Status to board column:
//   READY               -> Ready
//   IN PROGRESS (#PR)   -> Running, or Ready to merge while PR #PR is open and not a draft
//   NEEDS BLUE (...)    -> Needs Blue
//   HOLD (Blue)         -> Hold (never Ready, docs/PLAN-1.1.md "Status values")
//   DONE (#PR)          -> Done (issue closed as completed)
//   DROPPED (...)       -> no issue; an existing one is closed as not planned, loses its managed
//                          labels and is removed from the board
// Any other status, a malformed row or two sync issues for one session throws, so the workflow fails
// visibly instead of guessing. So does a listing that may be partial, before anything is created
// (the guards in syncPlan): one that finds no sync issue while the milestone already holds items
// (S33), and one that finds fewer items in the milestone, issues and pull requests together, than
// GitHub's own count for it (issue #156; for example a dropped page). Limits: the count covers only
// items in the milestone, so a sync issue someone took out of it by hand is not covered until a run
// puts it back; an item taken out of the milestone while a run lists can refuse that run (re-run
// it); a count GitHub keeps wrong blocks every run until it is right again (the error says what to
// check; an agent never bypasses the guard). If the milestone listing misses the milestone, both guards are skipped and the run tries to
// create a second "1.1 Month 1", which GitHub is expected to reject (not verified), after any missing
// labels are created.
//
// `api` and `board` are injected so the workflow passes GitHub's clients and tests pass fixtures:
//   api.listLabels()                 -> [{ name }]
//   api.createLabel({ name, color, description })
//   api.listMilestones()             -> [{ number, title, open_issues, closed_issues }]
//   api.createMilestone(title)       -> { number }
//   api.listIssues()                 -> [{ number, node_id, title, body, state, state_reason,
//                                         labels: [name], milestone: number|null, user: login,
//                                         pull_request: boolean }]
//                                       (every issue and pull request: the guard counts both)
//   api.createIssue({ title, body, labels, milestone }) -> { number, node_id }
//   api.updateIssue(number, fields)
//   api.getPr(number)                -> { state, draft }
//   board.columns()                  -> { [column name]: optionId } (also reads current board items)
//   board.place(issueNodeId, optionId)
//   board.remove(issueNodeId)        (no-op when the issue isn't on the board)
// Any error from `api` or `board` propagates.

const BOT = 'github-actions[bot]';
const MILESTONE = '1.1 Month 1';
const COLUMNS = ['Ready', 'Running', 'Needs Blue', 'Hold', 'Ready to merge', 'Done'];
const MARKER = '<!-- plan-sync: generated from docs/PLAN-1.1.md on main. Edits here are overwritten; change the plan instead. -->';
// A session ID is S and two digits (S01 to S99) or three with no leading zero (S100 to S999).
const SESSION_ID = '(?:S[1-9]\\d{2}|S\\d{2})';
const SESSION_TITLE = new RegExp(`^(${SESSION_ID}): `);
const SESSION_ONLY = new RegExp(`^${SESSION_ID}$`);
const SESSION_CELL = new RegExp(`^\\s*\\|?\\s*(${SESSION_ID})\\s*\\|`);

const LABELS = [
  { name: 'authority: minimum', color: 'c2e0c6', description: 'AGENTS.md authority level: read, research, plan' },
  { name: 'authority: medium', color: 'fef2c0', description: 'AGENTS.md authority level: edit and test in the branch' },
  { name: 'authority: high', color: 'f9d0c4', description: 'AGENTS.md authority level: multi-step, few interruptions' },
  { name: 'authority: max', color: 'e99695', description: 'AGENTS.md authority level: sandbox only' },
  { name: 'lane: cloud', color: 'bfdadc', description: 'Runs in a cloud session' },
  { name: 'lane: windows', color: 'bfd4f2', description: "Needs Blue's Windows PC" },
  { name: 'lane: blue', color: 'd4c5f9', description: "Needs Blue's hands or decision" },
  { name: 'plan-change', color: '5319e7', description: 'Changes docs/PLAN-1.1.md; merging approves it' },
  { name: 'needs-blue', color: 'd93f0b', description: "Waiting on Blue's answer" },
  { name: 'hold', color: 'cccccc', description: 'On hold until Blue says go' },
  { name: 'sensitive', color: 'b60205', description: 'AGENTS.md sensitive area: flag in the TLDR, second review' },
  { name: 'security-alert', color: 'b60205', description: 'Opened by the merge audit' },
  ...COLUMNS.map((c) => ({ name: `status: ${c.toLowerCase()}`, color: 'ededed', description: `Board column "${c}" (plan sync)` })),
];
const MANAGED = (name) => /^(status|authority|lane): /.test(name) || ['needs-blue', 'hold', 'sensitive'].includes(name);

// Split one markdown table row into cells. The plan's cells contain no `|`; a row with the wrong
// number of cells throws rather than shifting columns.
function cells(line) {
  const parts = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  if (parts.length !== 7) throw new Error(`plan sync: row has ${parts.length} cells, expected 7: ${line.slice(0, 60)}`);
  return parts;
}

function parseStatus(raw) {
  let m;
  if (raw === 'READY') return { kind: 'ready' };
  if ((m = /^IN PROGRESS \(#(\d+)\)$/.exec(raw))) return { kind: 'running', pr: Number(m[1]) };
  if (/^NEEDS BLUE \(.+\)$/.test(raw)) return { kind: 'needs-blue' };
  if (raw === 'HOLD (Blue)') return { kind: 'hold' };
  if (/^DONE \(#\d+\)$/.test(raw)) return { kind: 'done' };
  if (/^DROPPED \(.+\)$/.test(raw)) return { kind: 'dropped' };
  throw new Error(`plan sync: unknown status "${raw}"`);
}

function parsePlan(markdown) {
  const lines = markdown.split(/\r?\n/);
  const header = lines.findIndex((l) => /^\| # \| Session \| Done when \| Auth \| Lane \| Needs \| Status \|\s*$/.test(l));
  if (header < 0) throw new Error('plan sync: session table header not found in docs/PLAN-1.1.md');
  const separator = lines[header + 1]?.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
  if (separator?.length !== 7 || separator.some((cell) => !/^:?-+:?$/.test(cell.trim()))) {
    throw new Error('plan sync: invalid session table separator in docs/PLAN-1.1.md');
  }
  const sessions = [];
  let i = header + 2;
  for (; i < lines.length && lines[i].startsWith('|'); i++) {
    const [id, session, doneWhen, auth, lane, needs, status] = cells(lines[i]);
    if (!SESSION_ONLY.test(id)) throw new Error(`plan sync: bad session id "${id}"`);
    const t = /^\*\*(.+?)\*\*/.exec(session);
    if (!t) throw new Error(`plan sync: ${id} has no bold title`);
    sessions.push({
      id, title: t[1].replace(/\.$/, ''), session, doneWhen, auth, lane, needs, statusText: status,
      status: parseStatus(status), sensitive: /\bSensitive\b/.test(session),
    });
  }

  // A blank line or other interruption ends the Markdown table. Refuse if more session rows
  // appear before the enclosing section ends, including under any subheadings. A heading right
  // after the last row (no blank line) is an interruption even at the section's own level or
  // higher, so the scan goes on past it to the end of the section it starts.
  const heading = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
  const section = lines.slice(0, header).reverse().find((line) => heading.test(line));
  const sectionDepth = section ? heading.exec(section)[1].length : 6;
  const tableEnd = i;
  for (; i < lines.length; i++) {
    const nextHeading = heading.exec(lines[i]);
    if (nextHeading && nextHeading[1].length <= sectionDepth && i !== tableEnd) break;
    const nextSession = SESSION_CELL.exec(lines[i]);
    if (nextSession) {
      throw new Error(`plan sync: interrupted session table before ${nextSession[1]} on line ${i + 1} in docs/PLAN-1.1.md`);
    }
  }

  if (sessions.length === 0) throw new Error('plan sync: the session table is empty');
  const seen = new Set();
  for (const s of sessions) {
    if (seen.has(s.id)) throw new Error(`plan sync: ${s.id} appears twice in the table`);
    seen.add(s.id);
  }
  return sessions;
}

// Generated text never mentions anyone: `@name` becomes `at-name`, so a plan row can't ping a person
// or a bot (AGENTS.md "Security rules" on Codex's handle).
const noMentions = (text) => text.replace(/@(?=[A-Za-z0-9])/g, 'at-');

function column(s, prs) {
  switch (s.status.kind) {
    case 'ready': return 'Ready';
    case 'running': {
      const pr = prs.get(s.status.pr);
      return pr && pr.state === 'open' && !pr.draft ? 'Ready to merge' : 'Running';
    }
    case 'needs-blue': return 'Needs Blue';
    case 'hold': return 'Hold';
    case 'done': return 'Done';
    default: return null;
  }
}

function render(s, col, planUrl) {
  return noMentions([
    MARKER,
    '',
    `**Status:** ${s.statusText} (board: ${col})`,
    `**Needs:** ${s.needs}`,
    `**Authority:** ${s.auth} · **Lane:** ${s.lane}${s.sensitive ? ' · **Sensitive**' : ''}`,
    `**Done when:** ${s.doneWhen}`,
    '',
    s.session,
    '',
    `Source: [docs/PLAN-1.1.md](${planUrl}), row ${s.id}.`,
  ].join('\n'));
}

function desiredLabels(s, col, current) {
  const keep = current.filter((n) => !MANAGED(n));
  const want = [`status: ${col.toLowerCase()}`];
  const auth = s.auth.toLowerCase();
  if (['minimum', 'medium', 'high', 'max'].includes(auth)) want.push(`authority: ${auth}`);
  if (['cloud', 'windows', 'blue'].includes(s.lane)) want.push(`lane: ${s.lane}`);
  if (col === 'Needs Blue') want.push('needs-blue');
  if (col === 'Hold') want.push('hold');
  if (s.sensitive) want.push('sensitive');
  return [...keep, ...want].sort();
}

// Open plus closed items in a milestone, as GitHub's milestone object reports them (pull requests
// included). NaN when either count is missing or not a whole number, which the guard treats as
// "can't tell" and refuses.
const milestoneCount = (m) => (Number.isInteger(m.open_issues) && Number.isInteger(m.closed_issues) ? m.open_issues + m.closed_issues : NaN);

const unmanaged = (labels) => labels.filter((n) => !MANAGED(n)).sort();
const sameSet = (a, b) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

async function syncPlan({ markdown, planUrl, api, board = null, log = () => {} }) {
  const sessions = parsePlan(markdown);

  // Read everything that decides what to create before creating anything (labels included), so a
  // refused run writes nothing.
  const listedMilestone = (await api.listMilestones()).find((m) => m.title === MILESTONE);
  const listed = await api.listIssues();
  const mine = new Map();
  for (const issue of listed) {
    if (issue.pull_request || issue.user !== BOT) continue;
    const m = SESSION_TITLE.exec(issue.title);
    if (!m) continue;
    if (mine.has(m[1])) throw new Error(`plan sync: two sync issues for ${m[1]} (#${mine.get(m[1]).number}, #${issue.number}); close one`);
    mine.set(m[1], issue);
  }
  const held = listedMilestone ? milestoneCount(listedMilestone) : 0;
  // Distinct numbers: a page boundary that shifts while the run lists can return one item twice,
  // which must not cover for an item the same listing missed.
  const inMilestone = listedMilestone ? new Set(listed.filter((i) => i.milestone === listedMilestone.number).map((i) => i.number)).size : 0;
  log(`listed ${listed.length} issues and pull requests, ${mine.size} of them sync issues; milestone "${MILESTONE}" `
    + `${listedMilestone ? `holds ${Number.isNaN(held) ? 'an unreadable number of' : held} issues and pull requests, of which the listing found ${inMilestone}` : 'not found'}`);
  // The guard (S33). On 2026-10-22 a run's listing came back without any of the existing sync issues,
  // so it opened a second copy of every one (#87 to #113). Every sync issue is put in the milestone,
  // so a milestone that already holds items while the listing shows no sync issue means the listing
  // is wrong, not that the issues are gone: refuse, and create nothing.
  if (mine.size === 0 && listedMilestone && held !== 0) {
    throw new Error(`plan sync: refusing to create issues: the listing found no sync issues, but milestone "${MILESTONE}" `
      + `${Number.isNaN(held) ? 'gave no readable issue count' : `holds ${held} issues and pull requests`}. A listing that misses `
      + 'the existing sync issues would duplicate every one of them (the 2026-10-22 run did). Re-run the workflow; if this '
      + 'persists, check the sync issues still exist and were opened by github-actions[bot].');
  }
  // The partial-listing guard (issue #156). Every sync issue is put in the milestone, and GitHub counts
  // the milestone's issues and pull requests itself, so a listing that finds fewer of them than that
  // count has missed some (a dropped page would), and any sync issue among them would be opened a
  // second time: refuse, and create nothing. Only the total is compared: on 2026-11-24 GitHub's
  // open/closed split for this milestone differed from the listing's by 2 while the totals matched.
  // A listing that finds more is accepted (an item added to the milestone while the run listed does
  // that), but it is logged: it can't prove that nothing else was missed in the same listing.
  if (listedMilestone && !(inMilestone >= held)) {
    throw new Error(`plan sync: refusing to create issues: milestone "${MILESTONE}" `
      + `${Number.isNaN(held) ? 'gave no readable issue count' : `holds ${held} issues and pull requests`}, but the listing found `
      + `${inMilestone} of them, so it may be partial and would open a second copy of any sync issue it missed. Re-run the `
      + `workflow. If this persists, compare the milestone's page with Issues filtered by milestone:"${MILESTONE}" to find the `
      + 'item the listing misses; if nothing is missing and the counts stay apart, tell Blue: never bypass this check.');
  }
  if (listedMilestone && inMilestone > held) log(`the listing found ${inMilestone - held} more items in milestone "${MILESTONE}" than GitHub counts there (an item added while the run listed?); continuing`);

  const haveLabels = new Set((await api.listLabels()).map((l) => l.name));
  const prs = new Map();
  for (const s of sessions) {
    if (s.status.kind === 'running' && !prs.has(s.status.pr)) prs.set(s.status.pr, await api.getPr(s.status.pr));
  }

  const columns = board ? await board.columns() : null;
  if (board) {
    const missing = COLUMNS.filter((c) => !columns?.[c]);
    if (missing.length) throw new Error(`plan sync: the board's Status field is missing: ${missing.join(', ')}`);
  }

  for (const label of LABELS) {
    if (!haveLabels.has(label.name)) { await api.createLabel(label); log(`created label "${label.name}"`); }
  }

  let milestone = listedMilestone;
  if (!milestone) { milestone = await api.createMilestone(MILESTONE); log(`created milestone "${MILESTONE}"`); }

  const summary = [];
  for (const s of sessions) {
    const issue = mine.get(s.id);
    const col = column(s, prs);
    if (col === null) { // DROPPED
      if (issue) {
        const fields = {};
        if (issue.state !== 'closed' || issue.state_reason !== 'not_planned') Object.assign(fields, { state: 'closed', state_reason: 'not_planned' });
        if (!sameSet(issue.labels, unmanaged(issue.labels))) fields.labels = unmanaged(issue.labels);
        if (Object.keys(fields).length) {
          await api.updateIssue(issue.number, fields);
          log(`${s.id}: dropped, updated #${issue.number} (${Object.keys(fields).join(', ')})`);
        }
        if (columns) await board.remove(issue.node_id);
      }
      summary.push({ id: s.id, column: null, issue: issue ? issue.number : null });
      continue;
    }
    const want = {
      title: noMentions(`${s.id}: ${s.title}`),
      body: render(s, col, planUrl),
      labels: desiredLabels(s, col, issue ? issue.labels : []),
      milestone: milestone.number,
      state: col === 'Done' ? 'closed' : 'open',
    };
    let number, nodeId;
    if (!issue) {
      const created = await api.createIssue({ title: want.title, body: want.body, labels: want.labels, milestone: want.milestone });
      number = created.number; nodeId = created.node_id;
      if (want.state === 'closed') await api.updateIssue(number, { state: 'closed', state_reason: 'completed' });
      log(`${s.id}: created #${number} (${col})`);
    } else {
      number = issue.number; nodeId = issue.node_id;
      const fields = {};
      if (issue.title !== want.title) fields.title = want.title;
      if (issue.body !== want.body) fields.body = want.body;
      if (!sameSet(issue.labels, want.labels)) fields.labels = want.labels;
      if (issue.milestone !== want.milestone) fields.milestone = want.milestone;
      if (issue.state !== want.state) fields.state = want.state;
      if (want.state === 'closed' && issue.state_reason !== 'completed') {
        fields.state = 'closed';
        fields.state_reason = 'completed';
      }
      if (Object.keys(fields).length) {
        await api.updateIssue(number, fields);
        log(`${s.id}: updated #${number} (${Object.keys(fields).join(', ')})`);
      }
    }
    if (columns) await board.place(nodeId, columns[col]);
    summary.push({ id: s.id, column: col, issue: number });
  }
  return summary;
}

// Adapter from actions/github-script's `github` client. Lists are paginated; the issues list keeps
// pull requests, marked `pull_request: true`, because the partial-listing guard counts them.
function githubApi(github, { owner, repo }) {
  return {
    listLabels: () => github.paginate(github.rest.issues.listLabelsForRepo, { owner, repo, per_page: 100 }),
    createLabel: (label) => github.rest.issues.createLabel({ owner, repo, ...label }),
    listMilestones: () => github.paginate(github.rest.issues.listMilestones, { owner, repo, state: 'all', per_page: 100 }),
    createMilestone: async (title) => (await github.rest.issues.createMilestone({ owner, repo, title })).data,
    listIssues: async () => (await github.paginate(github.rest.issues.listForRepo, { owner, repo, state: 'all', per_page: 100 }))
      .map((i) => ({
        number: i.number, node_id: i.node_id, title: i.title, body: i.body || '', state: i.state,
        state_reason: i.state_reason || null,
        labels: i.labels.map((l) => (typeof l === 'string' ? l : l.name)),
        milestone: i.milestone ? i.milestone.number : null, user: i.user && i.user.login,
        pull_request: Boolean(i.pull_request),
      })),
    createIssue: async (fields) => (await github.rest.issues.create({ owner, repo, ...fields })).data,
    updateIssue: (issue_number, fields) => github.rest.issues.update({ owner, repo, issue_number, ...fields }),
    getPr: async (pull_number) => {
      const { data } = await github.rest.pulls.get({ owner, repo, pull_number });
      return { state: data.state, draft: data.draft };
    },
  };
}

// Adapter for a user-owned Projects (v2) board through GraphQL. `graphql` must carry a token that can
// write that project; the repository's GITHUB_TOKEN can't (checklist step 25).
function githubBoard(graphql, { login, number }) {
  let project = null;
  return {
    columns: async () => {
      project = null;
      const res = await graphql(
        `query($login: String!, $number: Int!) { user(login: $login) { projectV2(number: $number) {
          id field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name } } } } } }`,
        { login, number });
      const p = res.user && res.user.projectV2;
      if (!p) throw new Error(`plan sync: project ${login}/${number} not found or not readable`);
      if (!p.field || !p.field.options) throw new Error('plan sync: the board has no single-select "Status" field');

      // Both placement and removal use the same snapshot, including archived cards.
      const items = new Map();
      const cursors = new Set();
      let cursor = null;
      do {
        const page = await graphql(
          `query($project: ID!, $cursor: String) { node(id: $project) { ... on ProjectV2 {
            items(first: 100, after: $cursor, archivedStates: [ARCHIVED, NOT_ARCHIVED]) {
              nodes {
                id
                content { ... on Issue { id } }
                fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { optionId } }
              }
              pageInfo { hasNextPage endCursor }
            }
          } } }`, { project: p.id, cursor });
        const connection = page.node?.items;
        if (!Array.isArray(connection?.nodes) || typeof connection.pageInfo?.hasNextPage !== 'boolean') {
          throw new Error('plan sync: the board item listing is unreadable');
        }
        for (const item of connection.nodes) {
          const contentId = item?.content?.id;
          if (contentId) items.set(contentId, { id: item.id, optionId: item.fieldValueByName?.optionId });
        }
        cursor = null;
        if (connection.pageInfo.hasNextPage) {
          cursor = connection.pageInfo.endCursor;
          if (!cursor || cursors.has(cursor)) throw new Error('plan sync: the board item listing did not advance');
          cursors.add(cursor);
        }
      } while (cursor !== null);

      project = { id: p.id, fieldId: p.field.id, items };
      return Object.fromEntries(p.field.options.map((o) => [o.name, o.id]));
    },
    place: async (contentId, optionId) => {
      if (!project) throw new Error('plan sync: board.columns() must run before place()');
      let item = project.items.get(contentId);
      if (!item) {
        const added = await graphql(
          `mutation($project: ID!, $content: ID!) { addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } } }`,
          { project: project.id, content: contentId });
        item = { id: added.addProjectV2ItemById.item.id };
        project.items.set(contentId, item);
      }
      if (item.optionId === optionId) return;
      await graphql(
        `mutation($project: ID!, $item: ID!, $field: ID!, $option: String!) { updateProjectV2ItemFieldValue(input: {
          projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { projectV2Item { id } } }`,
        { project: project.id, item: item.id, field: project.fieldId, option: optionId });
      item.optionId = optionId;
    },
    remove: async (contentId) => {
      if (!project) throw new Error('plan sync: board.columns() must run before remove()');
      const item = project.items.get(contentId);
      if (!item) return;
      await graphql(
        `mutation($project: ID!, $item: ID!) { deleteProjectV2Item(input: { projectId: $project, itemId: $item }) { deletedItemId } }`,
        { project: project.id, item: item.id });
      project.items.delete(contentId);
    },
  };
}

module.exports = { syncPlan, parsePlan, githubApi, githubBoard, COLUMNS, LABELS, MILESTONE, BOT, MARKER };
