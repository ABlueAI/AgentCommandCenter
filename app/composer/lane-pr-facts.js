'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14 item 3): reads from GitHub what decides whether the app may mark a
// lane's PR ready. Nothing calls this yet. It only reads: it judges nothing, and its one POST is
// GitHub's GraphQL address with the fixed queries below, none of them a mutation.
//
//   const reader = createLanePrReader({ call, login, git, mergeOrder })
//     call(path, body)   one request to api.github.com with the agent token -> { status, headers, message,
//                        data }, whatever the status; a GET without a body, else a POST; throws when no
//                        answer came. It has a time limit of its own
//     login()            the login that token has
//     git(args)          runs git in a clone whose `origin` is this repository -> { status, stdout,
//                        stderr }, with a time limit of its own
//     mergeOrder(input)  AGENTS.md's test-merges (lane-pr-ready.js, PR #1092)
//   await reader.read({ repo, lane, app_hold }) -> { facts, unread: [{ part, why }] }
//     repo      GitHub's 'owner/name'; lane { pr_number, branch }, as the app recorded them; app_hold:
//               true when Blue asked in Mako for this PR to wait
//     facts     what lane-pr-ready.js's decideReady() takes
//     unread    each part that could not be read, for Logs. That part is null in `facts`, so the
//               decision says no and names it; nothing is guessed, and nothing is tried a second time
//
// It throws, and gives no facts, when GitHub names a rate limit (the error has GitHub's `status`,
// `headers` and `message`, so the write gate can stop everything), and when the PR changed while it was
// read (`code` 'moved'). Facts are true for the moment they were read: read again just before acting.
// GitHub may not count every small change (a resolved thread, an edited reply) as a change of the PR.
//
// Text written by people is passed on in `facts` and never put in `unread` or in an error.

const { sameLogin, isAgentLogin } = require('../../.github/scripts/agent-logins');

const CODEX = 'chatgpt-codex-connector[bot]';
const SHA = /^[0-9a-f]{40}$/;
const REPO = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/((?!\.{1,2}$)[\w.-]{1,100})$/;
const MAX_PAGES = 40;
const MAX_MERGES = 20; // merges of main looked through, back from the head

class Unread extends Error {}
const need = (ok, why) => { if (!ok) throw new Unread(why); };
const isStr = (v) => typeof v === 'string' && v !== '';
const WRONG_SHAPE = 'GitHub\'s answer could not be read';

function header(headers, name) {
  if (!headers) return null;
  return typeof headers.get === 'function' ? headers.get(name) : headers[name];
}
function namesLimit(r) {
  if (r.status === 429) return true;
  return r.status === 403 && saysLimit(r.headers, r.message);
}
const LIMIT_WORDS = /rate[ _-]?limit|abuse/i;
const saysLimit = (headers, ...words) => header(headers, 'x-ratelimit-remaining') === '0' || !!header(headers, 'retry-after')
  || words.some((w) => typeof w === 'string' && LIMIT_WORDS.test(w));
class RateLimited extends Error {
  constructor(r) { super(r.message || 'rate limit'); Object.assign(this, { code: 'rate_limited', status: r.status, headers: r.headers }); }
}

// GraphQL names an app without the "[bot]" that REST, and every list of logins here, gives it. An
// account that was deleted is GitHub's "ghost".
const PERSON = '{ __typename login }';
function loginOf(who) {
  if (who === null) return 'ghost';
  need(who && isStr(who.login) && isStr(who.__typename), WRONG_SHAPE);
  return who.__typename === 'Bot' && !who.login.endsWith('[bot]') ? `${who.login}[bot]` : who.login;
}

const SAID = `author ${PERSON} body createdAt lastEditedAt
  userContentEdits(first: 50) { pageInfo { hasNextPage } nodes { editedAt editor ${PERSON} } }`;
const PR = 'pullRequest(number: $number)';
const LISTS = Object.freeze({
  comments: [PR, 'comments', 50, SAID],
  reviews: [PR, 'reviews', 50, `${SAID} state submittedAt`],
  threads: [PR, 'reviewThreads', 20, `isResolved comments(first: 50) { pageInfo { hasNextPage } nodes { ${SAID} state publishedAt } }`],
  open: [null, 'pullRequests', 50, `number isDraft isCrossRepository headRefOid author ${PERSON} labels(first: 100) { pageInfo { hasNextPage } nodes { name } }`],
});
function listQuery([inside, name, size, fields]) {
  const list = `items: ${name}(first: ${size}, after: $after${inside ? '' : ', states: OPEN'}) { pageInfo { hasNextPage endCursor } nodes { ${fields} } }`;
  return `query($owner: String!, $name: String!, ${inside ? '$number: Int!, ' : ''}$after: String) {
  repository(owner: $owner, name: $name) { ${inside ? `on: ${inside} { ${list} }` : list} } }`;
}
const HEAD = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
  main: ref(qualifiedName: "refs/heads/main") { target { oid } }
  ${PR} { number state isDraft baseRefName headRefName headRefOid isCrossRepository mergeable updatedAt body
    author ${PERSON} labels(first: 100) { pageInfo { hasNextPage } nodes { name } } } } }`;
const QUERIES = Object.freeze({ head: HEAD, ...Object.fromEntries(Object.entries(LISTS).map(([k, l]) => [k, listQuery(l)])) });

// The whole of a short list inside another one, or an error: never a part of it.
function whole(c) {
  need(c && c.pageInfo && Array.isArray(c.nodes) && c.nodes.every(Boolean), WRONG_SHAPE);
  need(c.pageInfo.hasNextPage === false, 'a list is longer than Mako reads');
  return c.nodes;
}
const labelsOf = (x) => whole(x.labels).map((l) => l.name);

// One thing said, as decideReady takes it. `editors` is null when who edited it isn't known.
function said(c, at) {
  need(c && typeof c.body === 'string' && isStr(at) && c.lastEditedAt !== undefined, WRONG_SHAPE);
  const edits = c.userContentEdits;
  const known = !!edits && !!edits.pageInfo && edits.pageInfo.hasNextPage === false && Array.isArray(edits.nodes)
    && edits.nodes.every((e) => e && e.editor && isStr(e.editedAt));
  const nodes = known ? edits.nodes : [];
  // An edit in the history counts even if GitHub gives no "last edited".
  const edited = c.lastEditedAt || nodes.map((e) => e.editedAt).sort().pop() || null;
  // Never edited: GitHub gives an empty history, or none at all.
  const editors = known && (edited === null || nodes.length) ? [...new Set(nodes.map((e) => loginOf(e.editor)))]
    : edited === null && !edits ? [] : null;
  return { author: loginOf(c.author), at, edited_at: edited, body: c.body, editors };
}

// A finding of Codex's is open while its thread isn't resolved and an agent hasn't had the last word in
// it. Whether that answer is a good one is the reviewer's to judge, not this file's.
function isOpenFinding(t) {
  if (t.resolved || !t.said.length || !sameLogin(t.said[0].author, CODEX)) return false;
  const last = t.said.filter((c) => sameLogin(c.author, CODEX)
    || (isAgentLogin(c.author) && c.editors !== null && c.editors.every((e) => sameLogin(e, c.author)))).pop();
  return sameLogin(last.author, CODEX);
}

// The kind of fault git named, in this file's words: its own can hold an address.
function gitSaid(stderr) {
  const s = String(stderr || '');
  if (/not our ref|unadvertised object|bad object/i.test(s)) return ': GitHub no longer has one of the commits';
  if (/authentication|could not read username|permission denied|repository not found/i.test(s)) return ': GitHub refused the sign-in';
  if (/could not resolve|unable to access|timed out|connection/i.test(s)) return ': GitHub was not reached';
  return '';
}

function createLanePrReader(deps) {
  const d = deps || {};
  for (const n of ['call', 'login', 'git', 'mergeOrder']) if (typeof d[n] !== 'function') throw new TypeError(`the lane PR reader needs ${n}`);

  async function get(path, body) {
    const r = await d.call(path, body);
    if (r && namesLimit(r)) throw new RateLimited(r);
    need(r && r.status === 200, `GitHub answered ${(r && r.status) || 'nothing'}`);
    need(r.data && typeof r.data === 'object', WRONG_SHAPE);
    return r;
  }
  async function graphql(query, variables) {
    const { data, headers, message } = await get('/graphql', { query, variables });
    // GraphQL names a rate limit, and every other fault, with a 200. Which words it uses for a limit
    // isn't certain, so its type, its code, its message and the headers all count.
    const errors = Array.isArray(data.errors) ? data.errors.filter(Boolean) : [];
    if (errors.length || !data.data) {
      if (saysLimit(headers, message, ...errors.flatMap((e) => [e.type, e.code, e.extensions && e.extensions.code, e.message]))) {
        throw new RateLimited({ status: 429, headers, message: 'GitHub named a rate limit' });
      }
      const type = errors.map((e) => e.type).find((t) => /^[A-Z_]{1,40}$/.test(t));
      need(!errors.length, `GitHub answered with an error${type ? ` (${type})` : ''}`);
    }
    need(data.data && data.data.repository, WRONG_SHAPE);
    return data.data.repository;
  }
  async function listed(key, vars) {
    const all = [];
    let after = null;
    for (let n = 0; n < MAX_PAGES; n++) {
      const repository = await graphql(QUERIES[key], { ...vars, after });
      const { items } = (LISTS[key][0] ? repository.on : repository) || {};
      need(items && items.pageInfo && Array.isArray(items.nodes) && items.nodes.every(Boolean), WRONG_SHAPE);
      all.push(...items.nodes);
      if (items.pageInfo.hasNextPage === false) return all;
      need(isStr(items.pageInfo.endCursor) && items.pageInfo.endCursor !== after, WRONG_SHAPE);
      after = items.pageInfo.endCursor;
    }
    throw new Unread('a list is longer than Mako reads');
  }
  // A REST list, whole. `pick` takes the list out of one page's data.
  async function paged(path, pick = (x) => x) {
    const all = [];
    for (let n = 1; n <= MAX_PAGES; n++) {
      const { data, headers } = await get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${n}`);
      const page = pick(data);
      need(Array.isArray(page) && page.every(Boolean), WRONG_SHAPE);
      all.push(...page);
      if (page.length < 100 && !/\brel="?next\b/.test(header(headers, 'link') || '')) return all;
    }
    throw new Unread('a list is longer than Mako reads');
  }

  async function ciOf(repo, sha) {
    const at = `/repos/${repo}/commits/${sha}`;
    let total = null;
    const runs = await paged(`${at}/check-runs`, (x) => { total = x.total_count; return x.check_runs; });
    need(runs.length === total, 'some of CI\'s checks are missing from GitHub\'s answer');
    const statuses = await paged(`${at}/status`, (x) => { total = x.total_count; return x.statuses; });
    need(statuses.length === total, 'some of CI\'s statuses are missing from GitHub\'s answer');
    const rules = (await paged(`/repos/${repo}/rules/branches/main`)).filter((r) => r.type === 'required_status_checks');
    const required = rules.flatMap((r) => { need(r.parameters && Array.isArray(r.parameters.required_status_checks), WRONG_SHAPE); return r.parameters.required_status_checks; });
    need(required.every((q) => q && isStr(q.context)), WRONG_SHAPE);
    // A run that has a required check's name but isn't from the app `main` names is not that check. It
    // still counts as a check that can fail.
    // A status doesn't say which app it is from, so it never is.
    const nameOf = (n, app) => (required.some((q) => q.context === n && q.integration_id && (!app || app.id !== q.integration_id)) ? `${n} (not the required app's)` : n);
    return { sha, required: [...new Set(required.map((q) => q.context))],
      runs: runs.map((r) => ({ name: nameOf(r.name, r.app), status: r.status, conclusion: r.conclusion })),
      statuses: statuses.map((s) => ({ context: nameOf(s.context, null), state: s.state })) };
  }

  // GitHub's activity list names who pushed; a commit's author line is whatever the pusher wrote.
  async function pusherOf(repo, p) {
    need(p.isCrossRepository === false, 'its branch is in a fork');
    const { data } = await get(`/repos/${repo}/activity?ref=${encodeURIComponent(`refs/heads/${p.headRefName}`)}&per_page=1`);
    need(Array.isArray(data) && data[0] && data[0].after === p.headRefOid, 'GitHub doesn\'t list the push of the latest head');
    need(data[0].actor && isStr(data[0].actor.login), WRONG_SHAPE);
    return data[0].actor.login;
  }

  async function filesOf(repo, n) {
    const files = await paged(`/repos/${repo}/pulls/${n}/files`);
    need(files.length < 3000, 'a PR changes more files than GitHub lists');
    need(files.every((f) => isStr(f.filename)), WRONG_SHAPE);
    return [...new Set(files.flatMap((f) => (f.previous_filename ? [f.filename, f.previous_filename] : [f.filename])))];
  }

  async function run(args) {
    let r;
    try { r = await d.git(args); } catch (e) { throw new Unread(`git could not run${e && /^[A-Z_]{2,30}$/.test(e.code) ? ` (${e.code})` : ''}`); }
    need(r && Number.isInteger(r.status) && typeof r.stdout === 'string', 'git could not run');
    return r;
  }
  const out = async (args) => { const r = await run(args); need(r.status === 0, `git ${args[0]} answered ${r.status}${gitSaid(r.stderr)}`); return r.stdout.trim(); };

  // The earlier heads whose review still counts: the head, and each before it, only merged `main` in, and
  // git makes the very same files of that merge by itself. One with a conflict isn't in the list, since
  // nothing here can tell what its resolution changed: that PR stays a draft until it is reviewed again.
  async function sameContent(head, main) {
    const same = [];
    for (let sha = head; same.length < MAX_MERGES;) {
      const parents = (await out(['rev-list', '--parents', '-n', '1', sha])).split(/\s+/).slice(1);
      if (parents.length !== 2) break;
      const onMain = await run(['merge-base', '--is-ancestor', parents[1], main]);
      need(onMain.status === 0 || onMain.status === 1, `git merge-base answered ${onMain.status}`);
      if (onMain.status === 1) break;
      const again = await run(['merge-tree', '--write-tree', '--no-messages', parents[0], parents[1]]);
      need(again.status === 0 || again.status === 1, `git merge-tree answered ${again.status}`);
      if (again.status === 1 || again.stdout.trim() !== await out(['rev-parse', `${sha}^{tree}`])) break;
      [sha] = parents;
      same.push(sha);
    }
    return same;
  }

  return {
    async read({ repo, lane, app_hold: appHold } = {}) {
      const [, owner, name] = (typeof repo === 'string' && REPO.exec(repo)) || [];
      if (!owner || !lane || !Number.isSafeInteger(lane.pr_number) || lane.pr_number < 1) throw new TypeError('the lane PR reader needs a repository and the lane\'s PR number');
      const vars = { owner, name };
      const pr = { ...vars, number: lane.pr_number };
      const unread = [];
      // One part. A fault in it leaves it null; only a rate limit ends the whole read.
      const part = async (what, read) => {
        try { return await read(); } catch (e) {
          if (e instanceof RateLimited || (e && namesLimit(e))) throw e;
          unread.push({ part: what, why: e instanceof Unread ? e.message : `it could not be read (${(e && (e.code || e.name)) || 'error'})` });
          return null;
        }
      };
      const headNow = async () => {
        const r = await graphql(QUERIES.head, pr);
        const main = r.main && r.main.target && r.main.target.oid;
        need(r.pullRequest && SHA.test(r.pullRequest.headRefOid) && SHA.test(main) && isStr(r.pullRequest.updatedAt), WRONG_SHAPE);
        return { p: r.pullRequest, main };
      };

      const login = await part('account', d.login);
      const first = await part('pr', headNow);
      const facts = { login, lane, pr: null, ci: null, comments: null, same_content: null, open_findings: null,
        app_hold: typeof appHold === 'boolean' ? appHold : null, merge_order: null };
      if (!first) return { facts, unread };
      const { p, main } = first;
      const head = p.headRefOid;

      facts.pr = await part('pr', async () => ({ number: p.number, state: String(p.state).toLowerCase(), draft: p.isDraft, base: p.baseRefName,
        branch: p.headRefName, from_this_repo: p.isCrossRepository === false, author: loginOf(p.author), head_sha: head,
        pushed_by: null, labels: labelsOf(p), body: p.body }));
      const pushedBy = await part('pushed_by', () => pusherOf(repo, p));
      if (facts.pr) facts.pr.pushed_by = pushedBy;
      facts.ci = await part('ci', () => ciOf(repo, head));

      const threads = await part('threads', async () => (await listed('threads', pr)).map((t) => {
        need(typeof t.isResolved === 'boolean', WRONG_SHAPE);
        // PENDING: written, but not sent yet, and only its own author sees it.
        return { resolved: t.isResolved, said: whole(t.comments).filter((c) => c.state !== 'PENDING').map((c) => said(c, c.publishedAt || c.createdAt)) };
      }));
      facts.open_findings = threads && threads.filter(isOpenFinding).length;
      facts.comments = threads && await part('comments', async () => [
        ...(await listed('comments', pr)).map((c) => said(c, c.createdAt)),
        ...(await listed('reviews', pr)).filter((c) => c.state !== 'PENDING').map((c) => said(c, c.submittedAt)),
        ...threads.flatMap((t) => t.said),
      ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)));

      const ready = await part('ready_prs', async () => (await listed('open', vars)).filter((o) => o.isDraft !== true)
        .map((o) => ({ number: o.number, head_sha: o.headRefOid, author: loginOf(o.author), labels: labelsOf(o), from_this_repo: o.isCrossRepository === false })));
      // The commits themselves, by name: no branch and no FETCH_HEAD in the clone moves. When this
      // fails, the commits may still be there; if not, mergeOrder says so and compares files instead.
      // A fork's commits are never fetched: its PR isn't the lane's, and the decision says so.
      if (p.isCrossRepository !== false) return finish(facts, unread, p, part, headNow);
      const heads = [...new Set([main, head, ...(ready || []).filter((o) => o.from_this_repo && SHA.test(o.head_sha)).map((o) => o.head_sha)])];
      await part('git_fetch', () => out(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--refmap=', 'origin', ...heads]));
      facts.same_content = await part('same_content', () => sameContent(head, main));
      // mergeOrder turns a fault in reading files into an answer of its own; a rate limit must not end there.
      let limit = null;
      const files = async (n) => { try { return await filesOf(repo, n); } catch (e) { if (e instanceof RateLimited || namesLimit(e)) limit = e; throw e; } };
      facts.merge_order = ready && await part('merge_order', () => d.mergeOrder({ git: d.git, main, head, number: p.number, ready,
        files, mergeable: { MERGEABLE: true, CONFLICTING: false }[p.mergeable] }));
      if (limit) throw limit;
      if (facts.merge_order && facts.merge_order.state === 'unread') unread.push({ part: 'merge_order', why: 'neither git nor the lists of changed files gave an answer' });
      return finish(facts, unread, p, part, headNow);
    },
  };

  // What was read belongs together only if the PR is still what it was at the start.
  async function finish(facts, unread, p, part, headNow) {
    const last = await part('pr_again', headNow);
    if (!last) facts.pr = null;
    else if (last.p.headRefOid !== p.headRefOid || last.p.updatedAt !== p.updatedAt) throw Object.assign(new Error('the PR changed while it was read'), { code: 'moved' });
    // With main as it is now, so that a main that moved meanwhile makes the merge-order check an old one.
    else if (facts.merge_order) facts.merge_order = { ...facts.merge_order, main_sha: last.main };
    return { facts, unread };
  }
}

module.exports = { createLanePrReader, QUERIES };
