'use strict';

// S80 (docs/COMPOSER-V1.md "V3" Fan-out and "V14" item 3): the subagents a lane's worker has running,
// for the rule "at most 3 agents at once per task, lanes and their subagents together".
//
// Pure bookkeeping in the main process, fed by the dispatch core's `onSubagent` (dispatch-server.js).
// It starts, types and stops nothing. Nothing sends it anything in the app yet: the hook that relays
// a worker's events is the next step, so until then `count()` answers 0 with `fed: false`.
//
// WHAT CLAUDE CODE REPORTS (checked live on 2.1.358, Linux, 2026-12-28; lane-subagents.test.js holds
// the recorded payloads): `SubagentStart` and `SubagentStop` each carry the subagent's `agent_id` and
// `agent_type`; neither can stop a subagent from starting, so past 3 the core only warns. The main
// `Stop` carries `background_tasks`, the subagents still running after the turn. SubagentStop's own
// `background_tasks` still lists the subagent that just ended, so it is never read.
//
// A LOST SubagentStop (Esc, a hook that failed) would leave a subagent counted. The next `Stop`
// corrects it: what it doesn't list has ended, and one it lists that was never seen is added. A
// `Stop` whose list can't be read changes nothing, so an unknown never lowers the count.
//
// REVIEWERS DON'T COUNT (V14 item 3): only the names in REVIEWERS, and only when the lane's own copy
// of that agent file is the one on `main` and gives read-only tools (reviewersIn). Anything else
// counts, planner and agent-evaluator included. That a reviewer looks at the lane's own PR can't be
// read from these events, so it isn't checked.

const { sliceWhole } = require('../slice-whole');

const REVIEWERS = Object.freeze(['pr-reviewer', 'pr-test-analyzer', 'security-reviewer', 'silent-failure-hunter', 'typescript-reviewer']);
const READ_ONLY_TOOLS = new Set(['Read', 'Grep', 'Glob']);
// Any other key (hooks, mcpServers, permissionMode...) could give the agent more than its tools line.
const AGENT_FILE_KEYS = new Set(['name', 'description', 'tools', 'model', 'effort', 'omitClaudeMd']);
const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

// A reviewer's agent file: its front matter names `name` and lists only read-only tools.
function isReadOnlyReviewer(name, text) {
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!m) return false;
  const fields = new Map();
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/.exec(line);
    // A continued or nested line isn't read, so the file isn't trusted.
    if (!kv || !AGENT_FILE_KEYS.has(kv[1]) || fields.has(kv[1])) return false;
    fields.set(kv[1], kv[2].trim());
  }
  if (fields.get('name') !== name || !fields.get('tools')) return false;
  return fields.get('tools').split(',').every((t) => READ_ONLY_TOOLS.has(t.trim()));
}

/**
 * reviewersIn({ onMain, inLane }) -> Set of the reviewer names that don't count for one lane.
 * onMain(name) and inLane(name) answer the text of `.claude/agents/<name>.md` on `main` and in the
 * lane's worktree. A file that is missing, differs or can't be read leaves its name out: it counts.
 */
function reviewersIn(read) {
  const lf = (t) => (typeof t === 'string' ? t.replace(/\r\n/g, '\n') : null);
  const out = new Set();
  for (const name of REVIEWERS) {
    let main, lane;
    try { main = lf(read.onMain(name)); lane = lf(read.inLane(name)); } catch { continue; }
    if (main !== null && main === lane && isReadOnlyReviewer(name, main)) out.add(name);
  }
  return out;
}

/**
 * readSubagentEvent(payload) -> what a hook payload says about subagents, or null for another event.
 *   { kind: 'start', id, type } | { kind: 'stop', id } | { kind: 'turn_end', running: [{ id, type }] | null }
 * Takes only these fields: no message, prompt, path or description is carried on. `running` is null,
 * and an id or type is null, when it can't be read.
 */
function readSubagentEvent(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const id = (v) => (typeof v === 'string' && AGENT_ID.test(v) ? v : null);
  const type = (v) => (typeof v === 'string' && v ? sliceWhole(v, 80) : null);
  if (payload.hook_event_name === 'SubagentStart') return { kind: 'start', id: id(payload.agent_id), type: type(payload.agent_type) };
  if (payload.hook_event_name === 'SubagentStop') return { kind: 'stop', id: id(payload.agent_id) };
  if (payload.hook_event_name !== 'Stop') return null;
  const tasks = payload.background_tasks;
  if (!Array.isArray(tasks) || tasks.some((t) => !t || typeof t !== 'object' || typeof t.type !== 'string')) return { kind: 'turn_end', running: null };
  const running = tasks.filter((t) => t.type === 'subagent').map((t) => ({ id: id(t.id), type: type(t.agent_type) }));
  return { kind: 'turn_end', running: running.some((r) => r.id === null) ? null : running };
}

/**
 * deps.reviewersOf(paneId) -> the Set reviewersIn made for that pane's lane. Left out or throwing:
 * every subagent counts.
 */
function createLaneSubagents(deps) {
  const d = deps || {};
  const panes = new Map(); // pane id -> Map(agent id -> { type, reviewer })
  let unnamed = 0;

  function isReviewer(paneId, type) {
    if (!REVIEWERS.includes(type) || typeof d.reviewersOf !== 'function') return false;
    try {
      const names = d.reviewersOf(paneId);
      return names instanceof Set && names.has(type);
    } catch { return false; }
  }
  const entry = (paneId, type) => ({ type, reviewer: isReviewer(paneId, type) });

  return {
    // event: readSubagentEvent's answer. Returns false when it isn't one.
    on(paneId, event) {
      if (!event || !['start', 'stop', 'turn_end'].includes(event.kind)) return false;
      if (!panes.has(paneId)) panes.set(paneId, new Map());
      const running = panes.get(paneId);
      if (event.kind === 'start') {
        // A start with no readable id still counts, until the next readable turn end.
        running.set(event.id === null ? `unnamed ${++unnamed}` : event.id, entry(paneId, event.type));
      } else if (event.kind === 'stop') {
        if (event.id !== null) running.delete(event.id);
      } else if (event.running) {
        const next = new Map(event.running.map((r) => [r.id, running.get(r.id) || entry(paneId, r.type)]));
        panes.set(paneId, next);
      }
      return true;
    },
    forget(paneId) { panes.delete(paneId); },
    // The subagents running in these panes: those that count toward the 3, and the reviewers. `fed`
    // is false when a pane has reported nothing yet, so its 0 means "not known", not "none".
    count(paneIds) {
      let counted = 0;
      let reviewers = 0;
      for (const id of paneIds) for (const a of (panes.get(id) || new Map()).values()) { if (a.reviewer) reviewers++; else counted++; }
      return { counted, reviewers, fed: paneIds.every((id) => panes.has(id)) };
    },
  };
}

module.exports = { REVIEWERS, reviewersIn, readSubagentEvent, createLaneSubagents };
