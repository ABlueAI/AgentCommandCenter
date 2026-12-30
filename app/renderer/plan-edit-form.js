'use strict';
// S80 (docs/COMPOSER-V1.md V3): the form behind the plan card's Edit button. Blue changes one worker
// before it starts. Nothing opens it yet: the plan card (S80 part 2c (c)) will, as its `onEdit`.
//
//   changesFrom(lane, values) -> { ok: true, changes } | { ok: false, reason }
//       only the fields Blue changed, as main's `composer-plan-edit` takes them. It checks nothing main
//       checks (composer/plan-edit.js decides); it only turns the boxes into values.
//   renderEditForm(doc, lane, models, hooks) -> element
//       models: what main lets this lane run on (plan-edit.js modelsFor), so no list is kept here.
//       hooks.save(changes): sends the edit, resolves main's answer. hooks.close(answer | null): saved,
//       or cancelled.
//   savedWords(answer) -> the line the card shows after a save, a dropped Start included.
//
// Save acts only on Blue's own click. A refusal shows main's reason and keeps everything he typed.
// Every value is untrusted text (the Composer wrote the lane): it goes in as a box's value or as
// textContent, never as HTML.

((global) => {
  const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']); // contracts.js EFFORTS (the test compares)
  const CODEX_EFFORTS = EFFORTS.slice(0, 3); // dispatch-policy.js CODEX_LANE_EFFORTS
  const TIERS = Object.freeze([['1', 'Tier 1: starts by itself'], ['2', 'Tier 2: waits for your Start'], ['3', 'Tier 3: waits for your safe phrase']]);
  const TEXTS = Object.freeze([['does', 'What to do', 300], ['check', 'How it is checked', 300], ['context', 'What it is given to know', 600]]);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const lines = (v) => String(v).split(/\r?\n/).map((f) => f.trim()).filter(Boolean);
  // A text box turns every line end into \n, so a text is compared as the box would give it back.
  const boxed = (v) => String(v).replace(/\r\n?/g, '\n');

  function changesFrom(lane, values) {
    const changes = {};
    for (const [k] of TEXTS) if (boxed(values[k]) !== boxed(lane[k])) changes[k] = values[k];
    const files = lines(values.files);
    if (!same(files, lane.files)) changes.files = files;
    for (const k of ['model', 'effort']) if (values[k] !== lane[k]) changes[k] = values[k];
    if (Number(values.tier) !== lane.tier) changes.tier = Number(values.tier);
    return Object.keys(changes).length ? { ok: true, changes } : { ok: false, reason: 'Nothing is changed yet.' };
  }

  function savedWords(answer) {
    const dropped = answer && Array.isArray(answer.approvals_dropped) ? answer.approvals_dropped : [];
    const lane = answer && answer.lane ? answer.lane : {};
    let t = 'Your change is saved.';
    if (dropped.length) t += ' The yes you gave this worker was for the old version, so it no longer counts.';
    if (lane.tier === 3) t += ' It waits for your safe phrase.';
    else if (lane.tier === 2 || dropped.includes('start')) t += ' Click Start when you want it to run.';
    if (answer && answer.lane_check && answer.lane_check.ok === false) t += ' Two workers of this plan still write the same files, so nothing of it starts yet.';
    return t;
  }

  let forms = 0;
  function renderEditForm(doc, lane, models, hooks) {
    const el = (tag, cls, text, attrs) => {
      const n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (text !== null && text !== undefined) n.textContent = String(text);
      for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, v);
      return n;
    };
    const n = ++forms;
    const box = el('section', 'mk-plan-edit', null, { 'data-plan-edit': lane.lane_id, 'aria-label': 'Change this worker' });
    const inputs = {};
    const add = (key, label, input) => {
      const id = `makoPlanEdit${n}-${key}`;
      input.setAttribute('id', id);
      box.appendChild(el('label', 'mk-meta', label, { for: id }));
      box.appendChild(input);
      inputs[key] = input;
    };
    const area = (key, label, value, max, rows) => {
      const i = el('textarea', 'mk-input', null, { rows: String(rows), ...(max ? { maxlength: String(max) } : {}) });
      i.value = value;
      add(key, label, i);
    };
    const pick = (key, label, options, value) => {
      const s = el('select', 'mk-select');
      for (const [v, words] of options) s.appendChild(el('option', null, words, { value: v }));
      s.value = value;
      add(key, label, s);
    };
    const [does, check, context] = TEXTS;
    area(does[0], does[1], lane.does, does[2], 2);
    // A Codex worker is the read-only review: it writes no files, so there is no box to fill wrongly.
    if (lane.provider === 'codex') inputs.files = { value: lane.files.join('\n') };
    else area('files', 'Files it may write, one on each line (none: it only reads)', lane.files.join('\n'), 0, 3);
    area(check[0], check[1], lane.check, check[2], 2);
    area(context[0], context[1], lane.context, context[2], 3);
    const names = [...new Set([lane.model, ...(Array.isArray(models) ? models : [])])];
    pick('model', 'Model', names.map((m) => [m, m]), lane.model);
    pick('effort', 'Effort', (lane.provider === 'codex' ? CODEX_EFFORTS : EFFORTS).map((e) => [e, e === 'max' ? 'max (Mako asks you first)' : e]), lane.effort);
    // Main never lowers a Tier 3 worker, so the box doesn't offer it.
    pick('tier', 'When it starts', lane.tier === 3 ? TIERS.slice(2) : TIERS, String(lane.tier));
    box.appendChild(el('p', 'mk-meta', 'The worker gets your words as you type them here. Saving cancels a Start you already gave it. The change is lost if Mako restarts, or if the Composer makes a new plan, before this worker starts.'));
    const status = el('p', 'mk-meta', '', { role: 'status', 'aria-live': 'polite', 'data-plan-edit-status': '' });
    const save = el('button', 'mk-btn mk-btn-primary', 'Save the change', { type: 'button', 'data-action': 'edit-save' });
    const cancel = el('button', 'mk-btn', 'Cancel', { type: 'button', 'data-action': 'edit-cancel' });
    const busy = (on) => { save.disabled = on; cancel.disabled = on; };
    save.addEventListener('click', async (e) => {
      if (!e || e.isTrusted !== true || e.type !== 'click') { status.textContent = 'Only your own click saves a change.'; return; }
      if (save.disabled) return;
      const r = changesFrom(lane, Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])));
      if (!r.ok) { status.textContent = r.reason; return; }
      busy(true);
      status.textContent = 'Saving…';
      let a;
      try { a = await hooks.save(r.changes); } catch { a = null; }
      busy(false);
      if (a && a.ok === true) { status.textContent = savedWords(a); hooks.close(a); return; }
      // No answer means Mako can't say whether the change was kept, so it is not called unsaved.
      status.textContent = a && a.ok === false
        ? `Not saved: ${typeof a.reason === 'string' && a.reason ? a.reason : 'Mako gave no reason'}.`
        : 'Mako did not answer, so it is not known whether the change was saved. Look at this worker on the plan before you start it.';
    });
    cancel.addEventListener('click', () => { if (!cancel.disabled) hooks.close(null); });
    const acts = el('div', 'mk-card-actions');
    acts.appendChild(save);
    acts.appendChild(cancel);
    box.appendChild(acts);
    box.appendChild(status);
    return box;
  }

  const api = { changesFrom, savedWords, renderEditForm, EFFORTS, CODEX_EFFORTS };
  global.ccPlanEditForm = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
