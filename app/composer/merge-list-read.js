'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14 item 4): reads from GitHub what the READY TO MERGE list is worked
// out from. Nothing calls this yet. It only reads, and it judges nothing: the rules are merge-list.js's.
//
//   const reader = createMergeListReader({ repo, fetch, git, now? })
//     repo                 "<owner>/<name>"; one reader, and one list, per repository
//     fetch(url, options)  a fetch that adds the agent token, with a time limit of its own. It is asked for
//                          api.github.com only; the one POST is GitHub's GraphQL address with the fixed
//                          queries below, none of them a mutation
//     git(args)            runs git (2.38 or later) in a clone whose `origin` is this repository, with a time
//                          limit of its own -> { status, stdout }
//   await mergeList(reader)   -> the list, or "merge list unavailable (<code>)"
//
// `details` throws whenever anything can't be read whole, so there is never a list from a part of it:
// commander-read.js's ReadError with its fixed codes. A fault git has, a part that is missing and a PR or a
// `main` that moved meanwhile are `bad-response`; `reason` says which, in this file's words, for Logs. Nothing
// is tried a second time.
//
// The test-merges are AGENTS.md "Merge order"'s. They leave unnamed commits in the clone, which git clears by
// itself, and move no branch. Two PRs that change no file in common, and could not move or replace each
// other's folders, can't conflict; git isn't asked about those, because every pair of 70 PRs is 2,415 merges.

const { isSensitivePath } = require('./dispatch-policy');
const { codexSays, isRepo, sameRepo } = require('./merge-list');
const { sameLogin } = require('../../.github/scripts/agent-logins');
const { getJson, getAll, ReadError, rateLimitReset } = require('../commander-read');

const CODEX = 'chatgpt-codex-connector[bot]';
const GRAPHQL = 'https://api.github.com/graphql';
const SHA = /^[0-9a-f]{40}$/;
const MAX_PAGES = 20;
const MAX_MERGES = 20; // merges of `main` looked through, back from a head; an older head just doesn't count
const AT_ONCE = 4; // PRs read side by side
const PAIRS_AT_ONCE = 4;

function unread(reason) { return Object.assign(new ReadError('bad-response', 0), { reason }); }
const need = (ok, reason) => { if (!ok) throw unread(reason); };
const isStr = (v) => typeof v === 'string' && v !== '';
const SHAPE = 'GitHub\'s answer could not be read';

// ---------- the fixed queries ----------

const WHO = '{ __typename login }';
const PAGE = 'pageInfo { hasNextPage endCursor }';
const EDITS = `lastEditedAt userContentEdits(first: 50) { pageInfo { hasNextPage } nodes { editedAt editor ${WHO} } }`;
const LISTS = Object.freeze({
  comments: ['comments', 50, `author ${WHO} body createdAt ${EDITS}`],
  reviews: ['reviews', 50, `author ${WHO} body state submittedAt`],
  threads: ['reviewThreads', 50, `isResolved comments(first: 50) { pageInfo { hasNextPage } nodes { author ${WHO} state createdAt publishedAt } }`],
});
const listed = (key, after) => { const [name, size, fields] = LISTS[key]; return `${key}: ${name}(first: ${size}${after ? ', after: $after' : ''}) { ${PAGE} nodes { ${fields} } }`; };
const onPr = (args, fields) => `query($owner: String!, $name: String!, $number: Int!${args}) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${fields} } } }`;
const QUERIES = Object.freeze({
  pr: onPr('', `number state isDraft baseRefName headRefName headRefOid body author ${WHO}
    labels(first: 100) { pageInfo { hasNextPage } nodes { name } }
    ready: timelineItems(last: 1, itemTypes: [READY_FOR_REVIEW_EVENT]) { nodes { ... on ReadyForReviewEvent { createdAt } } }
    ${Object.keys(LISTS).map((k) => listed(k)).join('\n    ')}`),
  ...Object.fromEntries(Object.keys(LISTS).map((k) => [k, onPr(', $after: String!', listed(k, true))])),
  // Reviews on any PR, open or closed, the latest changed first.
  reviewed: `query($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) {
    pullRequests(first: 50, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) { ${PAGE} nodes { updatedAt
      reviews(last: 50) { pageInfo { hasPreviousPage } nodes { author ${WHO} submittedAt } } } } } }`,
  // Blue's own comments anywhere on GitHub that the token can see, the latest changed first.
  blue: `query($after: String) { user(login: "ABlueAI") { issueComments(first: 50, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
    ${PAGE} nodes { body createdAt lastEditedAt updatedAt issue { number } repository { nameWithOwner } } } } }`,
});

// ---------- one thing GitHub said ----------

// GraphQL names an app without the "[bot]" that REST, and every list of logins here, gives it. An account that
// was deleted is GitHub's "ghost".
function loginOf(who) {
  if (who === null) return 'ghost';
  need(who && isStr(who.login) && isStr(who.__typename), SHAPE);
  return who.__typename === 'Bot' && !who.login.endsWith('[bot]') ? `${who.login}[bot]` : who.login;
}
const nodesOf = (c) => { need(c && Array.isArray(c.nodes) && c.nodes.every(Boolean), SHAPE); return c.nodes; };
// The whole of a short list inside another one, never a part of it.
function whole(c) {
  const nodes = nodesOf(c);
  need(c.pageInfo && c.pageInfo.hasNextPage === false, 'a list is longer than Mako reads');
  return nodes;
}
// `editors` is null when who edited it isn't known: more edits than one page, or an editor whose account is gone.
function comment(c) {
  need(typeof c.body === 'string' && isStr(c.createdAt) && c.lastEditedAt !== undefined, SHAPE);
  const h = c.userContentEdits; // null, or empty, when it was never edited
  const nodes = h ? nodesOf(h) : [];
  const edited = c.lastEditedAt || nodes.map((e) => e.editedAt).sort().pop() || null;
  const known = edited === null || (nodes.length > 0 && h.pageInfo && h.pageInfo.hasNextPage === false && nodes.every((e) => e.editor));
  return { author: loginOf(c.author), at: c.createdAt, edited_at: edited, body: c.body,
    editors: known ? [...new Set(nodes.map((e) => loginOf(e.editor)))] : null };
}
const review = (r) => ({ author: loginOf(r.author), at: r.submittedAt, body: r.body, state: r.state });
const sent = (x) => x.state !== 'PENDING'; // written but not sent: only its own author sees it
function thread(t) {
  const [first, ...replies] = whole(t.comments).filter(sent).map((c) => ({ author: loginOf(c.author), at: c.publishedAt || c.createdAt }));
  return first && { ...first, resolved: t.isResolved, replies };
}

async function pool(items, size, work) {
  const out = new Array(items.length);
  let next = 0, failed = false;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length && !failed) {
      const n = next++;
      try { out[n] = await work(items[n], n); } catch (e) { failed = true; throw e; } // the others stop asking too
    }
  }));
  return out;
}

function createMergeListReader(deps) {
  const d = deps || {};
  for (const n of ['fetch', 'git']) if (typeof d[n] !== 'function') throw new TypeError(`the merge list's reader needs ${n}`);
  if (!isRepo(d.repo)) throw new TypeError('the merge list\'s reader needs a repository, as "<owner>/<name>"');
  const { repo } = d;
  const [owner, name] = repo.split('/');
  const API = `https://api.github.com/repos/${repo}`;
  const clock = d.now || Date.now;

  // One answer that is no list, through commander-read.js's own reading of GitHub's errors and limits.
  async function ask(url, body) {
    let headers = null;
    const [data] = await getJson(async (u, o) => {
      const res = await d.fetch(u, body === undefined ? o : { ...o, method: 'POST', body: JSON.stringify(body), headers: { ...o.headers, 'Content-Type': 'application/json' } });
      headers = res.headers;
      return { ok: res.ok, status: res.status, headers: res.headers, text: () => res.text(), json: async () => [await res.json()] };
    }, url);
    need(data && typeof data === 'object', SHAPE);
    return { data, headers };
  }
  async function graphql(query, variables, root = 'repository') {
    const { data, headers } = await ask(GRAPHQL, { query, variables: { owner, name, ...variables } });
    const errors = Array.isArray(data.errors) ? data.errors.filter(Boolean) : [];
    // GraphQL names a limit with a 200. Its words for it aren't certain, so its type and its message both count.
    if (errors.some((e) => [e.type, e.message].some((w) => /rate[ _-]?limit|abuse/i.test(String(w))))) throw new ReadError('rate-limited', 200, rateLimitReset({ headers }, clock()));
    need(!errors.length && data.data && data.data[root], SHAPE);
    return data.data[root];
  }
  async function rest(name, first, number) {
    const all = [];
    for (let page = first, n = 0; ; n++) {
      all.push(...nodesOf(page));
      need(page.pageInfo && typeof page.pageInfo.hasNextPage === 'boolean', SHAPE);
      if (!page.pageInfo.hasNextPage) return all;
      need(n < MAX_PAGES && isStr(page.pageInfo.endCursor), 'a list is longer than Mako reads');
      const { pullRequest } = await graphql(QUERIES[name], { number, after: page.pageInfo.endCursor });
      page = pullRequest && pullRequest[name];
    }
  }
  // Every page of a list that GitHub gives inside an object with its own count.
  async function counted(url, key) {
    const all = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { data } = await ask(`${url}?per_page=100&page=${page}`);
      need(Array.isArray(data[key]) && data[key].every(Boolean) && Number.isInteger(data.total_count), SHAPE);
      all.push(...data[key]);
      if (all.length >= data.total_count) return all;
      need(data[key].length > 0, 'some of CI\'s checks are missing from GitHub\'s answer');
    }
    throw unread('a list is longer than Mako reads');
  }

  // ---------- git ----------

  async function run(args, fine = [0]) {
    let r;
    try { r = await d.git(args); } catch { throw unread('git could not run'); }
    need(r && typeof r.stdout === 'string' && fine.includes(r.status), `git ${args[0]} answered ${(r && r.status) ?? 'nothing'}`);
    return r;
  }
  const out = async (...args) => (await run(args)).stdout.trim();
  // A test-merge: the tree git makes, and the files in conflict when it can't make one by itself.
  async function testMerge(a, b) {
    const r = await run(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', a, b], [0, 1]);
    const [tree, ...files] = r.stdout.split('\0').map((x) => x.trim()).filter(Boolean);
    need(SHA.test(tree) && (r.status === 1) === (files.length > 0), 'git merge-tree gave no answer');
    return { clean: r.status === 0, tree, files };
  }
  const changed = async (a, b) => (await run(['diff', '--name-status', '--no-renames', '-z', a, b])).stdout.split('\0').filter(Boolean);

  // Whether a file's conflict was resolved and nothing else in it touched: every line outside git's marks is
  // still there, in the same order. A conflict with no marks (a deleted or moved file, a binary) can't be told.
  async function onlyConflict(file, tree, commit, [ours, theirs]) {
    const read = async (at) => { const r = await run(['show', `${at}:${file}`], [0, 128]); return r.status ? null : r.stdout; };
    const [marked, now] = [await read(tree), await read(commit)];
    if (marked === null || now === null) return false;
    const kept = [[]];
    let inside = false;
    for (const line of marked.split('\n')) {
      const bare = line.replace(/\r$/, '');
      if (!inside && bare.startsWith('<<<<<<< ') && bare.includes(ours)) inside = true;
      else if (inside && bare.startsWith('>>>>>>> ') && bare.includes(theirs)) { inside = false; kept.push([]); }
      else if (!inside) kept.at(-1).push(line);
    }
    if (inside || kept.length < 2) return false;
    const lines = now.split('\n');
    const same = (part, at) => at >= 0 && part.every((l, n) => lines[at + n] === l);
    const [first, last] = [kept[0], kept.at(-1)];
    if (first.length + last.length > lines.length || !same(first, 0) || !same(last, lines.length - last.length)) return false;
    let at = first.length;
    for (const part of kept.slice(1, -1)) {
      while (at + part.length <= lines.length - last.length && !same(part, at)) at++;
      if (at + part.length > lines.length - last.length) return false;
      at += part.length;
    }
    return true;
  }

  // The latest head, and each before it after which only `main` was merged in. A commit that was pushed together
  // with a later one arrived in that push.
  async function headsOf(head, main, pushes) {
    const pushedAt = (sha, later) => { const p = pushes.find((x) => x.after === sha); return p ? p.timestamp : later; };
    const heads = [{ sha: head, pushed_at: pushedAt(head), then: null }];
    for (let n = 0; n < MAX_MERGES; n++) {
      const { sha, pushed_at: later } = heads.at(-1);
      const parents = (await out('rev-list', '--parents', '-n', '1', sha)).split(/\s+/).slice(1);
      if (parents.length !== 2 || (await run(['merge-base', '--is-ancestor', parents[1], main], [0, 1])).status === 1) break;
      const again = await testMerge(...parents);
      const differs = (await changed(again.tree, sha)).filter((x, i) => i % 2);
      let then = 'clean';
      if (again.clean) { if (differs.length) break; } else {
        if (!differs.every((f) => again.files.includes(f))) break;
        let only = true;
        for (const f of again.files) only = only && await onlyConflict(f, again.tree, sha, parents);
        if (!only) break;
        then = again.files.some((f) => isSensitivePath(f)) ? 'conflict_sensitive' : 'conflict';
      }
      heads.push({ sha: parents[0], pushed_at: pushedAt(parents[0], later), then });
    }
    return heads;
  }

  // AGENTS.md "Merge order"'s test-merges.
  async function mergesOf(prs, main) {
    const onMain = await pool(prs, PAIRS_AT_ONCE, async (p) => {
      const m = await testMerge(main, p.head_sha);
      if (!m.clean) return { p, clean: false };
      const commit = await out('-c', 'user.name=merge-check', '-c', 'user.email=merge-check@invalid', 'commit-tree', m.tree, '-p', main, '-p', p.head_sha, '-m', 'test');
      need(SHA.test(commit), 'git commit-tree gave no answer');
      const rows = await changed(main, m.tree); // status, file, status, file, ...
      const files = rows.filter((x, i) => i % 2);
      const kinds = new Set(rows.filter((x, i) => !(i % 2)));
      const folders = new Set(files.flatMap((f) => f.split('/').slice(0, -1).map((x, i, all) => all.slice(0, i + 1).join('/'))));
      return { p, clean: true, commit, files: new Set(files), folders, moves: kinds.has('D') && kinds.has('A') };
    });
    const waits = (p) => p.labels.some((l) => l.toLowerCase() === 'waits-for-merge');
    const ok = onMain.filter((x) => x.clean && !waits(x.p));
    const pairs = ok.flatMap((a, i) => ok.slice(i + 1).map((b) => [a, b]));
    const meets = (a, b) => a.moves || b.moves || [...a.files].some((f) => b.files.has(f) || b.folders.has(f)) || [...b.files].some((f) => a.folders.has(f));
    return { main_sha: main, with_main: onMain.map((x) => ({ number: x.p.number, head_sha: x.p.head_sha, clean: x.clean })),
      pairs: await pool(pairs, PAIRS_AT_ONCE, async ([a, b]) => ({ a: a.p.number, b: b.p.number, a_sha: a.p.head_sha, b_sha: b.p.head_sha,
        clean: !meets(a, b) || (await testMerge(a.commit, b.p.head_sha)).clean })) };
  }

  // ---------- one PR ----------

  const mainNow = async () => { const { data } = await ask(`${API}/git/ref/heads/main`); need(data.object && SHA.test(data.object.sha), SHAPE); return data.object.sha; };
  async function requiredOnMain() {
    const rules = (await getAll(d.fetch, `${API}/rules/branches/main?`)).filter((r) => r && r.type === 'required_status_checks');
    const all = rules.flatMap((r) => { need(r.parameters && Array.isArray(r.parameters.required_status_checks), SHAPE); return r.parameters.required_status_checks; });
    need(all.length > 0 && all.every((c) => c && isStr(c.context)), 'the checks `main` requires');
    return all;
  }
  async function ciOf(sha, required) {
    const runs = await counted(`${API}/commits/${sha}/check-runs`, 'check_runs');
    const statuses = await counted(`${API}/commits/${sha}/status`, 'statuses');
    // A run with a required check's name from another app than the one `main` names is not that check. It
    // still counts as one that can fail.
    const name = (r) => (required.some((q) => q.context === r.name && q.integration_id && !(r.app && r.app.id === q.integration_id)) ? `${r.name} (not the required app's)` : r.name);
    return { sha, required: [...new Set(required.map((q) => q.context))], runs: runs.map((r) => ({ name: name(r), status: r.status, conclusion: r.conclusion })), statuses: statuses.map((s) => ({ state: s.state })) };
  }

  async function onePr(row, main, required) {
    const { number } = row;
    const { pullRequest: p } = await graphql(QUERIES.pr, { number });
    need(p && p.number === number && p.headRefOid === row.head.sha, `#${number} changed while it was read`);
    const [comments, reviews, threads] = [await rest('comments', p.comments, number), await rest('reviews', p.reviews, number), await rest('threads', p.threads, number)];
    const files = await getAll(d.fetch, `${API}/pulls/${number}/files?`);
    // By REST: GraphQL gives no name for an app's reaction.
    const reactions = await getAll(d.fetch, `${API}/issues/${number}/reactions?`);
    // GitHub's own list of pushes: a commit's author line is whatever its writer put there.
    const pushes = await getAll(d.fetch, `${API}/activity?ref=${encodeURIComponent(`refs/heads/${p.headRefName}`)}`);
    const push = pushes.find((x) => x && x.after === p.headRefOid);
    need(push && push.actor && isStr(push.actor.login) && isStr(push.timestamp), `GitHub doesn't list the push of #${number}'s latest head`);
    const [ready] = nodesOf(p.ready);
    return { number, state: String(p.state).toLowerCase(), draft: p.isDraft, base: p.baseRefName, branch: p.headRefName, author: loginOf(p.author),
      labels: whole(p.labels).map((l) => l.name), body: p.body, files: files.map((f) => ({ path: f.filename, previous: f.previous_filename || null })),
      head_sha: p.headRefOid, pushed_by: push.actor.login, heads: await headsOf(p.headRefOid, main, pushes), marked_ready_at: ready ? ready.createdAt : null,
      ci: await ciOf(p.headRefOid, required), comments: comments.map(comment), reviews: reviews.filter(sent).map(review), threads: threads.map(thread).filter(Boolean),
      reactions: reactions.map((r) => ({ author: r.user ? r.user.login : 'ghost', content: r.content, at: r.created_at })) };
  }

  // When Codex last gave a review, findings or a pass on any PR. Only a usage-limit notice makes it matter, so
  // without one on these PRs it isn't read. A lone thumbs-up on another PR isn't seen: GitHub has no list of
  // reactions, and Codex posts its summary beside each.
  async function codexLastWord(prs) {
    const notices = prs.flatMap((p) => p.comments).filter((c) => sameLogin(c.author, CODEX) && codexSays(c).kind === 'quota').map((c) => Date.parse(c.at));
    if (!notices.length) return null;
    // Newest first and only down to the first word found: a notice can be weeks old, with thousands of comments since.
    let from = Math.min(...notices), last = null;
    const heard = (at) => { last = at; from = Date.parse(at); };
    for (const list of ['issues', 'pulls']) {
      const since = encodeURIComponent(new Date(from).toISOString());
      for (let page = 1, more = true; more; page++) {
        need(page <= MAX_PAGES, 'a list is longer than Mako reads');
        const rows = await getJson(d.fetch, `${API}/${list}/comments?sort=updated&direction=desc&since=${since}&per_page=100&page=${page}`);
        need(rows.every((c) => c && isStr(c.updated_at) && Number.isFinite(Date.parse(c.updated_at)) && typeof c.body === 'string'), SHAPE);
        const word = rows.find((c) => c.user && sameLogin(c.user.login, CODEX) && (list === 'pulls' || !['quota', 'progress'].includes(codexSays(c).kind)));
        if (word && Date.parse(word.updated_at) >= from) heard(word.updated_at);
        more = !word && rows.length === 100;
      }
    }
    for (let after = null, n = 0, more = true; more; n++) {
      need(n < MAX_PAGES, 'a list is longer than Mako reads');
      const { pullRequests: page } = await graphql(QUERIES.reviewed, { after });
      for (const p of nodesOf(page)) {
        need(isStr(p.updatedAt), SHAPE);
        if (Date.parse(p.updatedAt) < from) { more = false; break; }
        const reviews = nodesOf(p.reviews).filter((r) => r.submittedAt);
        const codex = reviews.filter((r) => sameLogin(loginOf(r.author), CODEX));
        need(codex.length || !p.reviews.pageInfo.hasPreviousPage || reviews.some((r) => Date.parse(r.submittedAt) < from), 'a list is longer than Mako reads');
        for (const r of codex) if (Date.parse(r.submittedAt) >= from) heard(r.submittedAt);
      }
      if (more && !(page.pageInfo && page.pageInfo.hasNextPage)) more = false;
      after = page.pageInfo && page.pageInfo.endCursor;
    }
    return last;
  }

  // What Blue wrote on another PR or issue, down to the oldest change among these PRs. What he wrote in another
  // repository is dropped here.
  async function blueElsewhere(prs) {
    if (!prs.length) return [];
    const from = Math.min(...prs.map((p) => Date.parse(p.heads.at(-1).pushed_at)));
    const all = [];
    for (let after = null, n = 0; ; n++) {
      need(n < MAX_PAGES, 'a list is longer than Mako reads');
      const { issueComments: page } = await graphql(QUERIES.blue, { after }, 'user');
      for (const c of nodesOf(page)) {
        need(isStr(c.updatedAt) && isStr(c.createdAt) && c.lastEditedAt !== undefined && c.repository && isStr(c.repository.nameWithOwner), SHAPE);
        if (Date.parse(c.updatedAt) < from) return all;
        if (!sameRepo(c.repository.nameWithOwner, repo)) continue;
        need(typeof c.body === 'string' && c.issue && Number.isInteger(c.issue.number), SHAPE);
        all.push({ on: c.issue.number, at: c.createdAt, edited_at: c.lastEditedAt, body: c.body });
      }
      need(page.pageInfo && typeof page.pageInfo.hasNextPage === 'boolean', SHAPE);
      if (!page.pageInfo.hasNextPage) return all;
      need(isStr(page.pageInfo.endCursor), SHAPE);
      after = page.pageInfo.endCursor;
    }
  }

  return {
    repo,
    fetch: d.fetch,
    async details(rows) {
      const read_at = new Date(clock()).toISOString();
      const main_sha = await mainNow();
      const required = await requiredOnMain();
      // The commits themselves, by name: no branch and no FETCH_HEAD in the clone moves.
      await run(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--refmap=', 'origin', main_sha, ...new Set(rows.map((r) => r.head.sha))]);
      const prs = await pool(rows, AT_ONCE, (r) => onePr(r, main_sha, required));
      const codex_last_word_at = await codexLastWord(prs);
      const blue_elsewhere = await blueElsewhere(prs);
      const merges = await mergesOf(prs, main_sha);
      // The list is about one moment: still the same `main`, and the same PRs on the same heads.
      need(await mainNow() === main_sha, '`main` moved while it was read');
      const now = new Map((await getAll(d.fetch, `${API}/pulls?state=open`)).map((p) => [p && p.number, p]));
      for (const r of rows) { const p = now.get(r.number); need(p && p.draft === false && p.head && p.head.sha === r.head.sha, `#${r.number} changed while it was read`); }
      return { repo, read_at, main_sha, prs, codex_last_word_at, blue_elsewhere, merges };
    },
  };
}

module.exports = { createMergeListReader, QUERIES };
