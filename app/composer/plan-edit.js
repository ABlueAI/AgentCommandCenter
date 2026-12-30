'use strict';
// S80 (docs/COMPOSER-V1.md V3): "Blue may Edit any field before start". The rules of one edit to one
// lane of a plan the dispatch core already accepted. Pure: it reads a plan and Blue's changes and
// answers the new lane or a refusal; dispatch-server.js editLane keeps the result.
//
//   applyEdit(plan, laneId, changes, before) -> { lane, fields, lane_check, blueFields } | { refusal: { code, reason } }
//       `before`: the fields Blue changed in earlier edits. The edited lane passes every check
//       propose_plan makes on it (schema, model rule, sensitive paths, Codex's read-only rule). A
//       lane that has started is never edited. An edit may leave a file conflict the plan already
//       had, never add one: other lanes of the plan may be running. A Tier 3 lane keeps its tier.
//   editLines(lane, blueFields, spokenSince) -> string[]   the lines every brief to that lane carries: the texts and
//       files Blue changed, so the worker works to them even where the Composer's brief still says
//       the old thing (the Composer isn't told of an edit). The core puts them below Blue's words of
//       that brief, which can be older than the edit, unless Blue has spoken since the edit
//       (`spokenSince`). The core can't tell which words the Composer quotes then, so they go above and
//       say how to read both.
//
// What can't be edited: the lane's id, its provider (a Codex lane is the review lane), the lanes it
// waits for, and the build mode's fields. Those change the plan's shape, which is a new plan.

const { sliceWhole } = require('../slice-whole');
const spotlight = require('../spotlight');
const contracts = require('./contracts');
const policy = require('./dispatch-policy');
const { MODEL_TO_PTY } = require('./lane-pty-opts');

const EDITABLE = Object.freeze(['does', 'files', 'check', 'context', 'model', 'effort', 'tier']);
const TEXTS = Object.freeze(['does', 'check', 'context']);
// Blue's text is typed into a worker's terminal: no control character, and one line per field.
const UNTYPEABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/; // eslint-disable-line no-control-regex
const BLUE_REASON = 'Chosen by Blue.';
// What editLines may add to a brief: with it, the largest brief the contracts allow still fits the
// adapters' MAX_SEND_CHARS (plan-edit.test.js measures that). Over it the edit is refused, so a lane
// never starts that can't be briefed.
const EDIT_LINES_MAX = 1000;

const no = (code, reason) => ({ refusal: { code, reason: sliceWhole(String(reason), 300) } });
const oneLine = (t) => String(t).trim().replace(/[\t\r\n]+/g, ' ');
const hidden = (t) => spotlight.stripHidden(t).total > 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const conflictKeys = (lc) => (lc.conflicts || []).flatMap((c) => c.files.map((f) => JSON.stringify([[...c.lanes].sort(), policy.normPath(f)])));

function applyEdit(plan, laneId, changes, before) {
  const old = plan.lanes.get(laneId);
  if (!old) return no('unknown_plan', `plan ${plan.plan_id} has no lane ${laneId}`);
  if (plan.started.has(laneId)) return no('lane_conflict', `lane ${laneId} has already started, so its plan can't be edited`);
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return no('invalid_arguments', 'an edit names the fields it changes');
  const bad = Object.keys(changes).find((k) => !EDITABLE.includes(k));
  if (bad !== undefined) return no('invalid_arguments', `${sliceWhole(bad, 40)} can't be edited; an edit changes ${EDITABLE.join(', ')}`);

  const next = { ...old };
  for (const k of Object.keys(changes)) {
    next[k] = changes[k];
    if (!TEXTS.includes(k)) continue;
    if (typeof next[k] !== 'string' || !next[k].trim()) return no('invalid_arguments', `${k} can't be empty`);
    // A form may send back a text Blue left alone: it stays the Composer's, never marked as Blue's.
    if (oneLine(next[k]) === oneLine(old[k])) { next[k] = old[k]; continue; }
    next[k] = oneLine(next[k]);
    if (UNTYPEABLE.test(next[k]) || hidden(next[k])) return no('invalid_arguments', `${k} holds a character that can't be typed into a worker`);
  }
  const parsed = contracts.schemas.Lane.safeParse(next);
  if (!parsed.success) return no('invalid_arguments', contracts.describeIssues(parsed.error));
  const lane = parsed.data;
  if (!same(lane.files, old.files) && lane.files.some((f) => UNTYPEABLE.test(f) || hidden(f))) return no('invalid_arguments', "a file name holds a character that can't be typed into a worker");
  const fields = EDITABLE.filter((k) => !same(lane[k], old[k]));
  if (!fields.length) return no('invalid_arguments', 'the edit changes nothing');
  // The reason given for the old model no longer holds, so the card never shows it beside Blue's.
  if (fields.includes('model') || fields.includes('effort')) lane.model_reason = BLUE_REASON;

  // The safe phrase is the one approval a click can't give, so a click can't take it off a lane.
  if (lane.tier < old.tier && old.tier === 3) return no('tier_needs_phrase', 'a Tier 3 lane keeps its tier; a lower one takes a new plan');
  // The same checks, in the same order, as propose_plan. Opus at max still asks at the start.
  const r = policy.modelRule(lane, { max: true }) || policy.sensitivePathTier(lane) || policy.codexLane(lane);
  if (r) return { refusal: r };
  const lanes = [...plan.lanes.values()].map((l) => (l.lane_id === laneId ? lane : l));
  const lc = policy.laneCheck(lanes);
  const had = new Set(conflictKeys(plan.lane_check));
  if (conflictKeys(lc).some((k) => !had.has(k))) {
    const c = lc.conflicts.find((x) => conflictKeys({ conflicts: [x] }).some((k) => !had.has(k)));
    return no('lane_conflict', `lanes ${c.lanes.join(' and ')} would both write ${c.files.filter((_, i) => i < 3).join(', ')}, and neither waits for the other`);
  }
  // Which of the texts and files are Blue's own, over every edit so far: a brief carries only those.
  const blueFields = [...new Set([...(before || []), ...fields])];
  const size = editLines(lane, blueFields, true).join('\n').length; // the longer of the two heads
  if (size > EDIT_LINES_MAX) return no('invalid_arguments', `your changes are ${size} characters; at most ${EDIT_LINES_MAX} fit in what a worker is told, so write less or list fewer files`);
  return { lane, fields, lane_check: lc, blueFields };
}

// The models the form behind the card's Edit button offers: what the launcher can start and the model
// rule lets pass. A Codex review keeps the model it was planned with, so it gets none.
const modelsFor = (provider) => (provider === 'claude'
  ? Object.keys(MODEL_TO_PTY).filter((model) => !policy.modelRule({ provider, model, effort: 'high' })) : []);

const LABELS = Object.freeze({ does: 'What to do', files: 'Files you may write', check: 'How it is checked', context: 'Context' });

const HEAD = 'Blue changed this part of the plan by hand. Where the text above says something else, this counts:';
const HEAD_SPOKEN = 'Blue changed this part of the plan by hand. It counts over the text above. Words of Blue\'s below may be older or newer than this change: where they only repeat the first request, this counts; where they ask for something new, they count:';

function editLines(lane, blueFields, spokenSince) {
  const mine = Object.keys(LABELS).filter((k) => (blueFields || []).includes(k));
  if (!mine.length) return [];
  const value = (k) => (k === 'files' ? (lane.files.length ? lane.files.join(', ') : 'none (read-only)') : lane[k]);
  return ['', spokenSince === true ? HEAD_SPOKEN : HEAD, ...mine.map((k) => `- ${LABELS[k]}: ${value(k)}`)];
}

module.exports = { applyEdit, editLines, modelsFor, EDITABLE, BLUE_REASON, EDIT_LINES_MAX };
