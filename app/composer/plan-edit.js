'use strict';
// S80 (docs/COMPOSER-V1.md V3): "Blue may Edit any field before start". The rules of one edit to one
// lane of a plan the dispatch core already accepted. Pure: it reads a plan and Blue's changes and
// answers the new lane or a refusal; dispatch-server.js editLane keeps the result.
//
//   applyEdit(plan, laneId, changes, before) -> { lane, fields, lane_check, blueFields } | { refusal: { code, reason } }
//       `before`: the fields Blue changed in earlier edits. The edited lane passes every check
//       propose_plan makes on it (schema, model rule, sensitive paths, Codex's read-only rule). A
//       lane that has started is never edited. An edit may leave a file conflict the plan already
//       had, never add one: other lanes of the plan may be running.
//   editLines(lane, blueFields) -> string[]   the lines every brief to that lane carries: the texts and
//       files Blue changed, so the worker works to them even where the Composer's brief still says
//       the old thing (the Composer isn't told of an edit).
//
// What can't be edited: the lane's id, its provider (a Codex lane is the review lane), the lanes it
// waits for, and the build mode's fields. Those change the plan's shape, which is a new plan.

const { sliceWhole } = require('../slice-whole');
const contracts = require('./contracts');
const policy = require('./dispatch-policy');

const EDITABLE = Object.freeze(['does', 'files', 'check', 'context', 'model', 'effort', 'tier']);
const TEXTS = Object.freeze(['does', 'check', 'context']);
// Blue's text is typed into a worker's terminal: no control character, and one line per field.
const UNTYPEABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/; // eslint-disable-line no-control-regex
const BLUE_REASON = 'Chosen by Blue.';

const no = (code, reason) => ({ refusal: { code, reason: sliceWhole(String(reason), 300) } });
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
    next[k] = next[k].trim().replace(/[\t\r\n]+/g, ' ');
    if (UNTYPEABLE.test(next[k])) return no('invalid_arguments', `${k} holds a character that can't be typed into a worker`);
  }
  const parsed = contracts.schemas.Lane.safeParse(next);
  if (!parsed.success) return no('invalid_arguments', contracts.describeIssues(parsed.error));
  const lane = parsed.data;
  if (lane.files.some((f) => UNTYPEABLE.test(f))) return no('invalid_arguments', "a file name holds a character that can't be typed into a worker");
  const fields = EDITABLE.filter((k) => !same(lane[k], old[k]));
  if (!fields.length) return no('invalid_arguments', 'the edit changes nothing');
  // The reason given for the old model no longer holds, so the card never shows it beside Blue's.
  if (fields.includes('model') || fields.includes('effort')) lane.model_reason = BLUE_REASON;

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
  return { lane, fields, lane_check: lc, blueFields };
}

const LABELS = Object.freeze({ does: 'What to do', files: 'Files you may write', check: 'How it is checked', context: 'Context' });

function editLines(lane, blueFields) {
  const mine = Object.keys(LABELS).filter((k) => (blueFields || []).includes(k));
  if (!mine.length) return [];
  const value = (k) => (k === 'files' ? (lane.files.length ? lane.files.join(', ') : 'none (read-only)') : lane[k]);
  return ['', 'Blue changed this part of the plan by hand. Where the text above says something else, this counts:', ...mine.map((k) => `- ${LABELS[k]}: ${value(k)}`)];
}

module.exports = { applyEdit, editLines, EDITABLE, BLUE_REASON };
