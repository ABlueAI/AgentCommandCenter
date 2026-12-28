'use strict';

// S80 (docs/COMPOSER-V1.md "V3" Fan-out and "V14" item 3): the subagents a lane's worker has running,
// for the rule "at most 3 agents at once per task, lanes and their subagents together".
//
// Pure bookkeeping in the main process, fed by the dispatch core's `onSubagent` (dispatch-server.js).
// It starts, types and stops nothing. Nothing sends it anything in the app yet: subagent-feed.js
// relays a worker's events once main.js wires it; until then `count()` answers 0 with `fed: false`.
//
// WHAT CLAUDE CODE REPORTS (checked live on 2.1.358, Linux, 2026-12-28; lane-subagents.test.js holds
// the recorded payloads): `SubagentStart` and `SubagentStop` each carry the subagent's `agent_id` and
// `agent_type`; neither can stop a subagent from starting, so past 3 the core only warns. The main
// `Stop` carries `background_tasks`, what still runs after the turn, each with a `type`: `subagent`,
// or `shell` for a background command (the two types recorded). SubagentStop's own
// `background_tasks` still lists the subagent that just ended, so it is never read.
//
// A LOST SubagentStop (Esc, a hook that failed) would leave a subagent counted. The next `Stop`
// corrects it: what it doesn't list has ended, and one it lists that was never seen is added. A
// `Stop` whose list can't be read changes nothing, so an unknown never lowers the count.
//
// REVIEWERS DON'T COUNT (V14 item 3): only the names in REVIEWERS, and only when the lane's own
// `.claude/agents` is the one on `main` and the reviewer's file gives read-only tools (reviewersIn).
// Anything else counts, planner and agent-evaluator included. An agent given on the command line
// (`--agents`), by managed settings or in a subfolder's own `.claude/agents` is not seen here: whoever
// wires reviewersOf checks for those and answers an empty Set when there is one.
// That a reviewer looks at the lane's own PR can't be read from these events, so it isn't checked.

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
 * onMain() and inLane() each answer every file under `.claude/agents`, subfolders included, on `main`
 * and in the lane's worktree: { 'pr-reviewer.md': text, ... }. Claude Code names an agent by its front
 * matter, not its file name, so one more file could take a reviewer's name: when the two folders
 * differ in anything but line endings, or one can't be read, no name is left out and all count.
 */
function reviewersIn(read) {
  const lf = (t) => t.replace(/\r\n/g, '\n');
  let main, lane;
  try { main = Object.entries(read.onMain()); lane = new Map(Object.entries(read.inLane())); } catch { return new Set(); }
  if (main.length !== lane.size) return new Set();
  for (const [file, text] of main) if (typeof text !== 'string' || typeof lane.get(file) !== 'string' || lf(text) !== lf(lane.get(file))) return new Set();
  const named = (name) => main.filter(([, text]) => new RegExp(`^name:[ \\t]*["']?${name}["']?[ \\t]*$`, 'm').test(lf(text)));
  return new Set(REVIEWERS.filter((name) => {
    const files = named(name);
    return files.length === 1 && files[0][0] === `${name}.md` && isReadOnlyReviewer(name, lf(files[0][1]));
  }));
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
  // A type Mako doesn't know could be an agent, so it makes the list unreadable, never shorter.
  if (!Array.isArray(tasks) || tasks.some((t) => !t || typeof t !== 'object' || (t.type !== 'subagent' && t.type !== 'shell'))) return { kind: 'turn_end', running: null };
  const running = tasks.filter((t) => t.type === 'subagent').map((t) => ({ id: id(t.id), type: type(t.agent_type) }));
  return { kind: 'turn_end', running: running.some((r) => r.id === null) ? null : running };
}

/**
 * deps.reviewersOf(paneId) -> the Set reviewersIn made for that pane's lane. Left out or throwing:
 * every subagent counts.
 */
function createLaneSubagents(deps) {
  const d = deps || {};
  // pane id -> { agents: Map(agent id -> { reviewer }), fed, unreadable }
  const panes = new Map();
  let unnamed = 0;

  function isReviewer(paneId, type) {
    if (!REVIEWERS.includes(type) || typeof d.reviewersOf !== 'function') return false;
    try {
      const names = d.reviewersOf(paneId);
      return names instanceof Set && names.has(type);
    } catch { return false; }
  }
  const entry = (paneId, type) => ({ reviewer: isReviewer(paneId, type) });

  return {
    // event: readSubagentEvent's answer. Returns false when it isn't one.
    on(paneId, event) {
      if (!event || !['start', 'stop', 'turn_end'].includes(event.kind)) return false;
      if (!panes.has(paneId)) panes.set(paneId, { agents: new Map(), fed: false, unreadable: false });
      const p = panes.get(paneId);
      if (event.kind === 'turn_end' ? event.running === null : event.id === null) {
        // Something happened that can't be read. A start still counts; an end lowers nothing.
        p.unreadable = true;
        if (event.kind === 'start') p.agents.set(`unnamed ${++unnamed}`, entry(paneId, event.type));
        return true;
      }
      p.fed = true;
      if (event.kind === 'start') p.agents.set(event.id, entry(paneId, event.type));
      else if (event.kind === 'stop') p.agents.delete(event.id);
      else {
        p.agents = new Map(event.running.map((r) => [r.id, p.agents.get(r.id) || entry(paneId, r.type)]));
        p.unreadable = false;
      }
      return true;
    },
    // The pane reads as gone. That isn't final: a new session in the same pane (`/clear`) brings it
    // back under its id. So its subagents are kept, as unsure, until its next readable turn end; the
    // core leaves a pane that stays gone out of the count itself.
    paneGone(paneId) { const p = panes.get(paneId); if (p) p.unreadable = true; },
    // The subagents running in these panes: those that count toward the 3, and the reviewers.
    //   fed         false when a pane has reported nothing readable yet: its 0 means "not known"
    //   unreadable  true when a pane's last word couldn't be read or it was gone: the count may be wrong
    count(paneIds) {
      const all = paneIds.map((id) => panes.get(id));
      const agents = all.flatMap((p) => (p ? [...p.agents.values()] : []));
      const reviewers = agents.filter((a) => a.reviewer).length;
      return { counted: agents.length - reviewers, reviewers, fed: all.every((p) => !!p && p.fed), unreadable: all.some((p) => !!p && p.unreadable) };
    },
  };
}

module.exports = { REVIEWERS, reviewersIn, readSubagentEvent, createLaneSubagents };
