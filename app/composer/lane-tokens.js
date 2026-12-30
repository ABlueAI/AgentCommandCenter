'use strict';

// S80 part 3 (docs/COMPOSER-V1.md V14, "Metrics"): how many tokens a Claude lane has used so far, from
// Claude Code's own session record. V14 leaves the source to S80 ("Claude Code's hook input or session
// record"): the Stop hook's input carries no count, the session record does.
//
//   const r = await createLaneTokens({ projectsDir, fs }).read(sessionId)
//     { ok: true, tokens, cached }   tokens: what went in new, what was put in the cache, and what came
//                                    out; cached: what was read again from the cache, kept apart because
//                                    it is many times larger and costs about a tenth
//     { ok: false, reason, code? }   a code from REASONS: the lane is "tokens unknown", never 0; code is
//                                    the system's own (EBUSY) or the error's name, for 'unreadable'
//   laneTokenCounter({ env, home, log })   what main.js uses: async (sessionId) -> tokens or null, with the
//                                    reason in Logs
//
// The record holds the whole conversation. Only its counts leave this file: no text, no path, no error
// message. It writes nothing.
//
// Checked on Claude Code 2.1.358 (Linux, 2026-12-30), not a documented format:
//   <projectsDir>/<folder>/<session id>.jsonl                      one JSON object a line
//   <projectsDir>/<folder>/<session id>/subagents/**/agent-*.jsonl  the same, for each subagent
//   One reply is written as several "assistant" lines with the same message.id, each with the whole
//   reply's usage, so a reply is counted once.
// The record is whole, the last reply included, when the Stop hook runs (4 of 4 runs of 2.1.358); the
// hook's own input has only the size of the context window. A helper still at work can be caught in the
// middle of a line, so a broken line is looked at once more.
// The folder is not worked out from the lane's worktree: the id is unique, so every folder is looked in.
//
// A record that can't be read whole gives no number: a sum with a line missing would look like a real one.

const nodeFs = require('node:fs');
const path = require('node:path');
const { sliceWhole } = require('../slice-whole');
const { schemas } = require('./contracts');

const LIMITS = Object.freeze({ bytes: 256 * 1024 * 1024, lineBytes: 32 * 1024 * 1024, files: 1000, depth: 4, ms: 2000 });
const AGAIN_MS = 200;
const CHUNK = 1024 * 1024;
const REASONS = Object.freeze(['bad-session-id', 'no-record', 'no-usage', 'unreadable', 'unreadable-line', 'unreadable-usage', 'too-large', 'too-many-files', 'too-slow', 'unexpected-file']);
const AGENT_FILE = /^agent-[A-Za-z0-9_-]{1,200}\.jsonl$/;

class Unknown extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}
const isCount = (n) => Number.isSafeInteger(n) && n >= 0;
const gone = (e) => Boolean(e) && (e.code === 'ENOENT' || e.code === 'ENOTDIR');

// One reply's four counts, or null for a line that is no reply. The two cache counts may be absent.
function usageOf(line) {
  let r;
  try { r = JSON.parse(line); } catch { throw new Unknown('unreadable-line'); }
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Unknown('unreadable-line');
  if (r.type !== 'assistant') return null;
  const m = r.message;
  if (m && m.model === '<synthetic>') return null; // Claude Code's own notice (an API error): no model ran
  const u = m && m.usage;
  if (!u || typeof u !== 'object' || typeof m.id !== 'string' || !m.id) throw new Unknown('unreadable-usage');
  const counts = [u.input_tokens, u.cache_creation_input_tokens ?? 0, u.output_tokens, u.cache_read_input_tokens ?? 0];
  if (!counts.every(isCount)) throw new Unknown('unreadable-usage');
  return { id: m.id, counts };
}

/**
 * createLaneTokens({ projectsDir, fs, now, limits }) -> { read(sessionId) }
 * projectsDir: Claude Code's own `projects` folder. read() never throws, and answers within limits.ms even
 * when the disk doesn't.
 */
function createLaneTokens(deps) {
  const d = deps || {};
  if (typeof d.projectsDir !== 'string' || !path.isAbsolute(d.projectsDir)) throw new TypeError('lane tokens needs projectsDir, an absolute path');
  const fsp = (d.fs || nodeFs).promises;
  const now = typeof d.now === 'function' ? d.now : () => performance.now();
  const max = { ...LIMITS, ...(d.limits || {}) };

  async function count(sessionId, end) {
    const inTime = () => { if (now() > end) throw new Unknown('too-slow'); };
    const replies = new Map();
    let bytes = 0;
    let files = 0;

    function add(line, other) {
      if (!line.trim()) return;
      const u = usageOf(line);
      if (!u) return;
      if (other) throw new Unknown('unexpected-file');
      const had = replies.get(u.id);
      replies.set(u.id, had ? had.map((n, i) => Math.max(n, u.counts[i])) : u.counts);
    }

    // other: a file under a name not known here. Without a reply in it (a workflow's journal.jsonl) it is no
    // session record and changes nothing; with one, a part would be left out unseen, so: no number.
    async function readFile(file, other) {
      if (++files > max.files) throw new Unknown('too-many-files');
      const h = await fsp.open(file, 'r');
      try {
        const buf = Buffer.allocUnsafe(CHUNK);
        let parts = []; // the line so far: a line can span many chunks
        let held = 0;
        for (;;) {
          inTime();
          const { bytesRead } = await h.read(buf, 0, CHUNK, null);
          if (!bytesRead) break;
          bytes += bytesRead;
          if (bytes > max.bytes) throw new Unknown('too-large');
          let from = 0;
          for (let nl = buf.indexOf(10); nl !== -1 && nl < bytesRead; nl = buf.indexOf(10, from)) {
            const piece = buf.subarray(from, nl);
            add((parts.length ? Buffer.concat([...parts, piece]) : piece).toString('utf8'), other);
            parts = [];
            held = 0;
            from = nl + 1;
          }
          if (from < bytesRead) {
            held += bytesRead - from;
            if (held > max.lineBytes) throw new Unknown('too-large');
            parts.push(Buffer.from(buf.subarray(from, bytesRead)));
          }
        }
        if (parts.length) add(Buffer.concat(parts).toString('utf8'), other);
      } finally { await h.close(); }
    }

    // Links are never followed: a worker can write here, and only this session's own files count. A link
    // could hide a part of the record, so it means no number.
    const is = async (p, kind) => {
      inTime();
      let st;
      try { st = await fsp.lstat(p); } catch (e) { if (gone(e)) return false; throw e; }
      if (kind === 'file' ? st.isFile() : st.isDirectory()) return true;
      throw new Unknown('unexpected-file');
    };
    async function readAgents(dir, depth) {
      if (depth > max.depth) throw new Unknown('too-many-files');
      for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
        inTime();
        const p = path.join(dir, e.name);
        if (e.isDirectory()) await readAgents(p, depth + 1);
        else if (e.isFile() && AGENT_FILE.test(e.name)) await readFile(p);
        else if (!e.isFile()) throw new Unknown('unexpected-file');
        else if (e.name.endsWith('.jsonl')) await readFile(p, true);
      }
    }

    let found = false;
    let folders;
    try { folders = await fsp.readdir(d.projectsDir, { withFileTypes: true }); } catch (e) { if (gone(e)) throw new Unknown('no-record'); throw e; }
    for (const f of folders) {
      if (!f.isDirectory()) continue;
      const base = path.join(d.projectsDir, f.name, sessionId);
      if (!await is(`${base}.jsonl`, 'file')) continue;
      found = true;
      await readFile(`${base}.jsonl`);
      const agents = path.join(base, 'subagents');
      if (await is(base, 'dir') && await is(agents, 'dir')) await readAgents(agents, 1);
    }
    if (!found) throw new Unknown('no-record');

    const sum = [0, 0, 0, 0];
    for (const c of replies.values()) c.forEach((n, i) => { sum[i] += n; });
    const tokens = sum[0] + sum[1] + sum[2];
    if (!isCount(tokens) || !isCount(sum[3])) throw new Unknown('unreadable-usage');
    if (tokens === 0) throw new Unknown('no-usage');
    return { ok: true, tokens, cached: sum[3] };
  }

  const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  async function read(sessionId) {
    if (!schemas.SessionId.safeParse(sessionId).success) return { ok: false, reason: 'bad-session-id' };
    const end = now() + max.ms;
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, reason: 'too-slow' }), max.ms); });
    const counted = count(sessionId, end)
      .catch((e) => { if (e instanceof Unknown && e.reason === 'unreadable-line') return sleep(AGAIN_MS).then(() => count(sessionId, end)); throw e; })
      .catch((e) => (e instanceof Unknown ? { ok: false, reason: e.reason } : { ok: false, reason: 'unreadable', code: codeOf(e) }));
    try { return await Promise.race([counted, late]); } finally { clearTimeout(timer); }
  }
  return { read };
}

// Fixed words only: an error's message can hold a path.
const codeOf = (e) => [e && e.code, e && e.name].find((c) => typeof c === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(c)) || 'unknown';

// env: main's, which a worker's pane inherits (pty-env.js); home(): Blue's own folder, asked when needed.
function laneTokenCounter({ env, home, log }) {
  return async (sessionId) => {
    const claudeDir = env.CLAUDE_CONFIG_DIR || path.join(env.USERPROFILE || home(), '.claude');
    const r = await createLaneTokens({ projectsDir: path.resolve(claudeDir, 'projects') }).read(sessionId);
    if (r.ok) return r.tokens;
    log(`[composer] the tokens of the worker with session ${sliceWhole(String(sessionId), 8)} are unknown: ${r.reason}${r.code ? ` (${r.code})` : ''}`);
    return null;
  };
}

module.exports = { createLaneTokens, laneTokenCounter, LIMITS, REASONS };
