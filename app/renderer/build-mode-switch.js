'use strict';
// S95: the build mode switch in the top bar, next to Pause all (docs/PLAN-1.1.md "S95 details").
//
//   chipView(r, now)            what the top-bar button says for one answer from build-mode-get:
//                               "Full tilt to Dec 16", "Steady", "Off to Dec 26" (short, so it stays
//                               on one line in the top bar; the full line with the year is its
//                               tooltip; an end day in another year than now's shows it: "Off to
//                               Jan 2, 2027"), or the steady notice when a mode file is damaged or
//                               an end date passed. now: a Date, the real clock when left out
//   shortLabel(r, now)          that short text for one readable answer
//   requestFrom(repo, mode, ends) the payload build-mode-set takes ({ repo, mode, ends }); steady
//                               carries no end date
//   resultText(r)               the dialog's line after a set: the new mode, or why it was refused
//   mount(doc, host, api, getRepo, log, opts)
//                               the button and its dialog (mode, end date, Save, Cancel); returns
//                               { refresh } for app.js to call when the repository changes. It also
//                               reads again every minute and when the window gets focus, so an end
//                               date that passes while Mako stays open shows the drop to steady
//                               (opts: { everyMs, setInterval, window, now }, for tests)
//
// The mode itself lives in main (build-mode-store.js) and is checked again there; this module only
// shows it and passes Blue's choice on. Pure helpers are tested in build-mode-switch.test.js.
((global) => {
  const MODES = [
    { id: 'steady', label: 'Steady', endRequired: false },
    { id: 'full_tilt', label: 'Full tilt', endRequired: true },
    { id: 'off', label: 'Off', endRequired: true },
  ];
  const TONES = { off: 'warn', steady: 'ok', full_tilt: 'hot' };
  const cut = (s, n) => String(s).slice(0, n);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // "Full tilt to Dec 30": the mode's label and its end day, with the year only when it isn't now's
  // (local time). Falls back to main's own line when the answer has no mode Mako knows or no end
  // day it can read.
  function shortLabel(r, now) {
    const m = MODES.find((x) => x.id === r.mode);
    if (!m) return cut(r.line, 60);
    if (!m.endRequired) return m.label;
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(r.ends || ''));
    if (!d || +d[2] < 1 || +d[2] > 12) return cut(r.line, 60);
    const clock = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    const year = +d[1] === clock.getFullYear() ? '' : `, ${d[1]}`;
    return `${m.label} to ${MONTHS[+d[2] - 1]} ${+d[3]}${year}`;
  }

  function chipView(r, now) {
    if (!r || r.ok !== true || typeof r.line !== 'string') {
      const why = r && typeof r.message === 'string' ? r.message : (r && typeof r.error === 'string' ? r.error : 'no answer');
      return { text: 'Build mode: not readable', tone: 'bad', title: `The build mode could not be read (${cut(why, 160)}). Dispatch starts no new lane until it can.` };
    }
    if (r.notice) {
      return { text: `${cut(r.line, 60)} (notice)`, tone: 'warn', title: cut(`${r.line}: ${r.notice}`, 300) };
    }
    const lanes = Number.isInteger(r.lanes) ? `${r.lanes} ${r.lanes === 1 ? 'lane' : 'lanes'} at once` : '';
    return { text: shortLabel(r, now), tone: TONES[r.mode] || 'ok', title: cut(`Build mode: ${r.line}${lanes ? `. ${lanes}` : ''}. Click to change it.`, 300) };
  }

  function requestFrom(repo, mode, ends) {
    const m = MODES.find((x) => x.id === mode);
    if (!m) return { repo, mode };
    return m.endRequired ? { repo, mode, ends: ends || '' } : { repo, mode };
  }

  function resultText(r) {
    if (r && r.ok === true && typeof r.line === 'string') return { ok: true, text: `Build mode set: ${cut(r.line, 80)}.` };
    if (r && r.error === 'refused' && typeof r.message === 'string') return { ok: false, text: `Not set: ${cut(r.message, 300)}` };
    if (r && r.error === 'unknown-repo') return { ok: false, text: 'Not set: this repository is not on the rail.' };
    const why = r && typeof r.message === 'string' ? r.message : (r && typeof r.error === 'string' ? r.error : 'the request failed');
    return { ok: false, text: `Not set: ${cut(why, 200)}.` };
  }

  function el(doc, tag, props, kids) {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'text') n.textContent = v;
      else if (k === 'className') n.className = v;
      else n.setAttribute(k, v);
    }
    for (const c of kids || []) n.appendChild(c);
    return n;
  }

  const REREAD_MS = 60 * 1000;

  function mount(doc, host, api, getRepo, log, opts) {
    const say = typeof log === 'function' ? log : () => {};
    const o = opts || {};
    const button = el(doc, 'button', { className: 'mk-btn mk-build-mode', type: 'button', id: 'makoBuildMode', 'aria-haspopup': 'dialog', text: 'Build mode' });
    host.appendChild(button);

    const dlg = el(doc, 'dialog', { className: 'mk-settings', id: 'makoBuildModeDialog', 'aria-labelledby': 'makoBuildModeTitle' });
    const select = el(doc, 'select', { id: 'makoBuildModeSelect', 'aria-label': 'Build mode' });
    for (const m of MODES) select.appendChild(el(doc, 'option', { value: m.id, text: m.label }));
    const ends = el(doc, 'input', { type: 'date', id: 'makoBuildModeEnds', 'aria-label': 'End date (it drops to steady after this day, Eastern)' });
    const save = el(doc, 'button', { className: 'mk-btn mk-btn-primary', type: 'submit', id: 'makoBuildModeSave', text: 'Save' });
    const cancel = el(doc, 'button', { className: 'mk-btn', type: 'button', id: 'makoBuildModeCancel', text: 'Cancel' });
    const msg = el(doc, 'p', { className: 'mk-meta', role: 'status', 'aria-live': 'polite', id: 'makoBuildModeResult' });
    const endsLabel = el(doc, 'label', { className: 'mk-check', for: 'makoBuildModeEnds', text: 'Until (Eastern) ' }, [ends]);
    dlg.appendChild(el(doc, 'h2', { className: 'mk-title', id: 'makoBuildModeTitle', text: 'Build mode' }));
    dlg.appendChild(el(doc, 'p', { className: 'mk-meta', text: 'Steady runs until changed (2 lanes). Full tilt (6 lanes) and Off need an end date and drop to steady after it, even while Mako is closed.' }));
    dlg.appendChild(el(doc, 'p', { className: 'mk-meta', id: 'makoBuildModeByHand', text: 'Mako main applies this by hand for now; the cloud workers keep running until it does.' }));
    // A form, so the browser gives Enter its usual meanings: it saves from the date, and opens the
    // calendar on the date's own icon. novalidate: main says what is wrong with a date, in the dialog.
    const form = el(doc, 'form', { id: 'makoBuildModeForm', novalidate: '' }, [
      el(doc, 'label', { className: 'mk-check', for: 'makoBuildModeSelect', text: 'Mode ' }, [select]), endsLabel, save, cancel,
    ]);
    dlg.appendChild(form);
    dlg.appendChild(msg);
    doc.body.appendChild(dlg);

    let current = null;
    let lastLogged = null;
    function syncEnds() {
      const m = MODES.find((x) => x.id === select.value);
      endsLabel.hidden = !(m && m.endRequired);
    }
    function show(r) {
      current = r && r.ok === true ? r : null;
      const v = chipView(r, typeof o.now === 'function' ? o.now() : new Date());
      button.textContent = v.text;
      button.setAttribute('title', v.title);
      button.setAttribute('data-tone', v.tone);
    }
    async function refresh() {
      const repo = getRepo();
      if (!repo) { button.disabled = true; show({ ok: false, error: 'no repository selected' }); return; }
      button.disabled = false;
      let r;
      try { r = await api.buildModeGet(repo); } catch (e) { r = { ok: false, error: 'the request failed' }; }
      if (repo !== getRepo()) return; // the repository changed while this read was in flight
      show(r);
      // Read every minute: log a notice or a failure only when it differs from the last one logged.
      const key = JSON.stringify([repo, r && r.ok === true, r && r.line, r && r.notice, r && r.error]);
      if (key === lastLogged) return;
      lastLogged = key;
      if (!r || r.ok !== true) say(`[build-mode] the mode for ${cut(repo, 100)} could not be read (${cut(r && r.error ? r.error : 'no answer', 80)})\n`);
      else if (r.notice) say(`[build-mode] ${cut(repo, 100)}: ${cut(r.line, 60)} (${cut(r.notice, 200)})\n`);
    }
    function open() {
      select.value = current ? current.mode : 'steady';
      ends.value = current && current.ends ? current.ends : '';
      msg.textContent = '';
      syncEnds();
      if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
      select.focus();
    }
    function close() { try { dlg.close(); } catch { dlg.removeAttribute('open'); } button.focus(); }
    async function submit() {
      const repo = getRepo();
      if (!repo) { msg.textContent = 'Not set: no repository is selected.'; return; }
      save.disabled = true;
      msg.textContent = 'Saving…';
      let r;
      try { r = await api.buildModeSet(requestFrom(repo, select.value, ends.value)); } catch { r = { ok: false, error: 'the request failed' }; }
      save.disabled = false;
      const t = resultText(r);
      msg.textContent = t.text;
      if (t.ok) { show(r); say(`[build-mode] ${cut(repo, 100)}: ${cut(r.line, 60)}\n`); close(); }
      else say(`[build-mode] refused for ${cut(repo, 100)}: ${t.text}\n`);
    }
    button.addEventListener('click', open);
    select.addEventListener('change', syncEnds);
    form.addEventListener('submit', (ev) => { ev.preventDefault(); if (!save.disabled) submit(); });
    // A held Enter saves once: its repeats neither save again nor, once the dialog has closed, press
    // the top-bar button that got the focus back.
    const noRepeat = (ev) => { if (ev.key === 'Enter' && ev.repeat) ev.preventDefault(); };
    form.addEventListener('keydown', noRepeat);
    button.addEventListener('keydown', noRepeat);
    cancel.addEventListener('click', close);
    dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); close(); });
    refresh();
    // The mode in force can change with no click: an end date passes (main drops it to steady on
    // the next read). Read again on a timer and on focus; a read for a repository that changed in
    // flight is dropped by refresh() itself.
    const every = Number.isInteger(o.everyMs) && o.everyMs > 0 ? o.everyMs : REREAD_MS;
    const setEvery = typeof o.setInterval === 'function' ? o.setInterval : (typeof setInterval === 'function' ? setInterval : null);
    if (setEvery) setEvery(() => { refresh(); }, every);
    else say('[build-mode] no timer: the switch reads the mode only on a repository change or focus\n');
    const win = o.window || doc.defaultView || null;
    if (win && typeof win.addEventListener === 'function') win.addEventListener('focus', () => { refresh(); });
    return { refresh, button, dialog: dlg };
  }

  const api = { chipView, shortLabel, requestFrom, resultText, mount, MODE_IDS: MODES.map((m) => m.id) };
  global.ccBuildModeSwitch = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
