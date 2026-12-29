'use strict';

// What merge-list-read.test.js and merge-list-run.test.js read (S80 part 3): a real repository made here, and a
// stand-in for GitHub that answers the reader's real requests.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { QUERIES } = require('../composer/merge-list-read.js');
const { REPO } = require('../commander-read.js');
const helpers = require('../helper-programs.js');

// ---------- a real repository ----------

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-merge-read-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(tmp, 'none') };
function git(cwd, args, input) {
  const r = helpers.spawnSync(helpers.path('git'), args, { cwd, env, input, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}
const must = (cwd, args, input) => { const r = git(cwd, args, input); if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`); return r.stdout.trim(); };
const origin = path.join(tmp, 'origin.git'), clone = path.join(tmp, 'clone');
must(tmp, ['init', '-q', '--bare', '-b', 'main', origin]);
must(origin, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);

const lines = (over = {}) => `${Array.from({ length: 30 }, (x, n) => over[n + 1] || `line ${n + 1}`).join('\n')}\n`;
let stream = '', mark = 0;
const text = (s) => `data ${Buffer.byteLength(s)}\n${s}\n`;
// A commit on its first parent's files: `files` maps a path to its new text, or to null when it goes.
function commit(parents, files) {
  stream += `commit refs/heads/x${++mark}\nmark :${mark}\ncommitter t <t@invalid> ${1790000000 + mark} +0000\n${text(`c${mark}`)}`
    + parents.map((p, n) => `${n ? 'merge' : 'from'} :${p}\n`).join('')
    + Object.entries(files).map(([f, s]) => (s === null ? `D ${f}\n` : `M 100644 inline ${f}\n${text(s)}`)).join('') + '\n';
  return mark;
}
const m0 = commit([], { 'a.txt': lines(), 'b.txt': lines(), 'AGENTS.md': lines(), 'old/one.txt': lines({ 3: 'one' }), 'old/two.txt': lines({ 3: 'two' }) });
const m1 = commit([m0], { 'a.txt': lines({ 5: 'main' }), 'AGENTS.md': lines({ 5: 'main' }) });
const own = (files) => commit([m0], files);
const p1 = own({ 'b.txt': lines({ 9: 'one' }) });
const p2 = own({ 'a.txt': lines({ 5: 'two' }) });
const p3 = own({ 'a.txt': lines({ 5: 'three' }) });
const p4 = own({ 'AGENTS.md': lines({ 5: 'four' }) });
const p5 = own({ 'e.txt': 'five\n' });
const p8 = own({ c: 'a file\n' });
const heads = {
  1: commit([p1, m1], { 'a.txt': lines({ 5: 'main' }), 'AGENTS.md': lines({ 5: 'main' }) }),                    // main merged in, nothing else
  2: commit([p2, m1], { 'a.txt': lines({ 5: 'two and main' }), 'AGENTS.md': lines({ 5: 'main' }) }),            // a conflict, resolved
  3: commit([p3, m1], { 'a.txt': lines({ 5: 'both', 20: 'more' }), 'AGENTS.md': lines({ 5: 'main' }) }),        // and more changed in that file
  4: commit([p4, m1], { 'a.txt': lines({ 5: 'main' }), 'AGENTS.md': lines({ 5: 'four and main' }) }),           // a conflict in a sensitive file
  5: commit([p5, m1], { 'a.txt': lines({ 5: 'main' }), 'AGENTS.md': lines({ 5: 'main' }), 'e.txt': 'changed\n' }), // more changed in a clean merge
  6: own({ 'a.txt': lines({ 5: 'six' }) }),                                                                     // conflicts with main
  7: own({ 'b.txt': lines({ 9: 'seven' }) }),                                                                   // conflicts with 1
  8: p8,
  9: own({ 'c/d.txt': 'a folder where 8 has a file\n' }),
  10: own({ 'old/one.txt': null, 'old/two.txt': null, 'new/one.txt': lines({ 3: 'one' }), 'new/two.txt': lines({ 3: 'two' }) }), // moves a folder
  11: own({ 'old/three.txt': 'added to the folder 10 moved\n' }),
  12: own({ 'b.txt': lines({ 9: 'twelve' }) }),                                                                 // waits-for-merge
};
must(origin, ['fast-import', '--quiet'], stream);
const shaOf = (m) => must(origin, ['rev-parse', `refs/heads/x${m}`]);
const MAIN = shaOf(m1);
const HEAD = Object.fromEntries(Object.entries(heads).map(([n, m]) => [n, shaOf(m)]));
must(origin, ['update-ref', 'refs/heads/main', MAIN]);
must(tmp, ['clone', '-q', '--no-checkout', '--single-branch', '--no-tags', origin, clone]);
const refsBefore = must(clone, ['for-each-ref']);

// ---------- a stand-in for GitHub ----------

const at = (min) => new Date(Date.parse('2026-12-28T00:00:00Z') + min * 60000).toISOString();
const AGENT = { __typename: 'User', login: 'ABlueAgent' }, CODEX = { __typename: 'Bot', login: 'chatgpt-codex-connector' };
const never = { lastEditedAt: null, userContentEdits: null };
const said = (author, min, body, o) => ({ author, body, createdAt: at(min), ...never, ...o });
const edit = (min, who) => ({ editedAt: at(min), editor: who });
const edits = (...nodes) => ({ lastEditedAt: nodes.at(-1).editedAt, userContentEdits: { pageInfo: { hasNextPage: false }, nodes } });
const verdict = (sha) => `## Independent review (Opus)\n\nReview verdict: loop done on ${sha}; open high or medium findings: 0\n`;
const pass = (sha) => `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: sha, has_any_findings: false, has_unresolved_findings: false, status: 'completed' } })} -->`;
const NOTICE = 'You have reached your Codex usage limits for code reviews.';
const BODY = '## TLDR\n\n- **Ready to merge:** yes: READY TO MERGE\n- **Sensitive:** no\n';
const FILES = { 4: 'AGENTS.md' };

// A PR that meets every rule, but for what `o` changes: pushed at 10, reviewed at 20, ready at 35, Codex at 40.
function pull(number, o = {}) {
  const head = HEAD[number];
  return { number, head, branch: `claude/x${number}`, labels: [], ready: at(35), body: BODY, state: 'OPEN', draft: false,
    files: [{ filename: FILES[number] || `app/x${number}.js` }],
    pushes: [{ after: head, timestamp: at(10), actor: { login: 'ABlueAgent' } }],
    comments: [said(AGENT, 20, verdict(head)), said(CODEX, 30, pass(head), edits(edit(30, CODEX), edit(40, CODEX)))],
    reviews: [], threads: [], reactions: [{ user: { login: 'chatgpt-codex-connector[bot]' }, content: '+1', created_at: at(40) }],
    runs: ['App tests', 'Pester'].map((name) => ({ name, status: 'completed', conclusion: 'success', app: { id: 7 } })), statuses: [], ...o };
}
const REQUIRED = [{ type: 'deletion' }, { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'App tests', integration_id: 7 }, { context: 'Pester', integration_id: 7 }] } }];
const paged = (nodes, after, size) => { const from = after ? Number(after) : 0; return { pageInfo: { hasNextPage: from + size < nodes.length, endCursor: String(from + size) }, nodes: nodes.slice(from, from + size) }; };

function github(prs, o = {}) {
  const repo = o.repo || REPO, home = `https://api.github.com/repos/${repo}`;
  const asked = [];
  let mains = 0, lists = 0;
  const row = (p) => ({ number: p.number, draft: p.draft, head: { sha: p.head, repo: { full_name: repo } }, base: { repo: { full_name: repo } } });
  const newest = (all, q) => {
    if (q.get('sort') !== 'updated' || q.get('direction') !== 'desc') throw new Error('not the newest first');
    return (all || []).filter((c) => c.updated_at >= q.get('since')).sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
  };
  const page = (all, q) => all.slice((q.get('page') - 1) * 100, q.get('page') * 100);
  function rest(url) {
    const u = new URL(url), q = u.searchParams, rel = url.slice(home.length).split('?')[0];
    if (!url.startsWith(`${home}/`)) throw new Error('another repository');
    if (rel === '/pulls') { lists++; return page([...prs.map(row), ...(o.later && lists > 1 ? o.later : [])].filter((r) => !(o.gone === r.number && lists > 1)), q); }
    if (rel === '/git/ref/heads/main') { mains++; return { object: { sha: o.mainMoves && mains > 1 ? HEAD[5] : MAIN } }; }
    if (rel === '/rules/branches/main') return page(o.rules || REQUIRED, q);
    if (rel === '/issues/comments') return page(newest(o.said, q), q);
    if (rel === '/pulls/comments') return page(newest(o.inline, q), q);
    if (rel === '/activity') return page(prs.find((p) => q.get('ref') === `refs/heads/${p.branch}`).pushes, q);
    let m;
    if ((m = /^\/pulls\/(\d+)\/files$/.exec(rel))) return page(prs.find((p) => p.number === +m[1]).files, q);
    if ((m = /^\/issues\/(\d+)\/reactions$/.exec(rel))) return page(prs.find((p) => p.number === +m[1]).reactions, q);
    if ((m = /^\/commits\/(\w+)\/(check-runs|status)$/.exec(rel))) {
      const p = prs.find((x) => x.head === m[1]), all = m[2] === 'status' ? p.statuses : p.runs;
      return { total_count: o.count || all.length, [m[2] === 'status' ? 'statuses' : 'check_runs']: page(all, q) };
    }
    throw new Error(`not asked for: ${url}`);
  }
  function graph({ query, variables: v }) {
    if (query === QUERIES.blue) return o.noBlue ? null : { issueComments: paged([...(o.blue || [])].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)), v.after, 50) };
    if (`${v.owner}/${v.name}` !== repo) throw new Error('another repository');
    if (query === QUERIES.reviewed) return { pullRequests: paged(o.reviewed || [], v.after, 50) };
    const p = prs.find((x) => x.number === v.number);
    const list = (k) => ({ [k]: paged(p[k], v.after, 50) });
    for (const k of ['comments', 'reviews', 'threads']) if (query === QUERIES[k]) return { pullRequest: list(k) };
    if (query !== QUERIES.pr) throw new Error('another query');
    return { pullRequest: { number: p.number, state: p.state, isDraft: p.draft, baseRefName: 'main', headRefName: p.branch, headRefOid: p.nowHead || p.head, body: p.body, author: p.author || AGENT,
      labels: { pageInfo: { hasNextPage: false }, nodes: p.labels.map((name) => ({ name })) }, ready: { nodes: p.ready ? [{ createdAt: p.ready }] : [] }, ...list('comments'), ...list('reviews'), ...list('threads') } };
  }
  const answer = (status, data, headers) => ({ ok: status === 200, status, headers: new Headers(headers), text: async () => JSON.stringify(data), json: async () => JSON.parse(JSON.stringify(data)) });
  return { asked, fetch: async (url, options) => {
    asked.push(`${options.method || 'GET'} ${url}`);
    const odd = o.odd && o.odd(url, options);
    if (odd) { if (odd.throws) throw new Error('secret words'); return answer(odd.status || 200, odd.data, odd.headers); }
    return answer(200, url === 'https://api.github.com/graphql' ? { data: { [JSON.parse(options.body).query === QUERIES.blue ? 'user' : 'repository']: graph(JSON.parse(options.body)) } } : rest(url));
  } };
}

module.exports = { AGENT, CODEX, HEAD, MAIN, NOTICE, at, clone, commit, edit, edits, env, git, github, must, origin, p2, p4, pass, pull, refsBefore, said, shaOf, tmp, verdict };
