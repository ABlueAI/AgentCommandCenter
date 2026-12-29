'use strict';

// S81 (docs/COMPOSER-V1.md V2; docs/DESIGN-BRIEF-1.1.md 4.1 item 6): the message box's Repo, Tier and
// Model chips, each a small list that starts on "auto". They take the place of the three fixed
// labels brain-stage.js draws, in the same row and look.
//
//   attach({ doc, box, repos, log })   puts the lists in the box's chip row; null when it isn't there
//     .setRunning(bool)   the lists work only while Send does (the Composer pane runs)
//     .read()             { repo, tier, model } as shown now
//     .send(text, fn)     fn(text, picks), then back to auto after a message that went out, so a pick
//                         never follows Blue into his next message; a refused one keeps the picks
//
// Main checks every pick again and writes the line the Composer reads (composer/message-picks.js).

(function (global) {
  const AUTO = 'auto';
  const TIERS = [['1', '1, starts by itself'], ['2', '2, waits for start'], ['3', '3, waits for the safe phrase']];
  const MODELS = [['opus-5.5', 'Opus 5.5'], ['sonnet-5.5', 'Sonnet 5.5']];
  const TITLE_ON = 'For this message only; "auto" lets Mako choose. Mako\'s own rules still apply.';
  const TITLE_OFF = 'Works once Send does (the Composer pane is running)';
  const REPO_NAME = /^[A-Za-z0-9_.-]{1,100}$/; // the dispatch server's own shape for a repository name

  function attach(deps) {
    const { doc, box, repos } = deps;
    const log = typeof deps.log === 'function' ? deps.log : () => {};
    const row = box && box.querySelector('.mk-chips');
    if (!row) return null;
    const lists = {};
    for (const old of Array.from(row.querySelectorAll('.mk-chip-mode'))) row.removeChild(old);
    const first = row.firstChild; // whatever else sits in the row (a Dictate button) stays after the chips
    for (const [key, label] of [['repo', 'Repo'], ['tier', 'Tier'], ['model', 'Model']]) {
      const el = doc.createElement('select');
      el.className = 'mk-chip mk-chip-mode mk-chip-select';
      el.setAttribute('id', `makoMessage${label}`);
      el.setAttribute('aria-label', `${label} for this message`);
      el.disabled = true;
      el.setAttribute('title', TITLE_OFF);
      row.insertBefore(el, first);
      lists[key] = { el, label };
    }

    function fill(key, items) {
      const { el, label } = lists[key];
      const want = [[AUTO, 'auto'], ...items];
      const now = Array.from(el.children).map((o) => o.value);
      if (now.length === want.length && now.every((v, i) => v === want[i][0])) return;
      const kept = el.value;
      while (el.firstChild) el.removeChild(el.firstChild);
      for (const [value, text] of want) {
        const o = doc.createElement('option');
        o.value = value;
        o.textContent = `${label}: ${text}`;
        el.appendChild(o);
      }
      // A repository that left the rail goes back to auto, and Logs say so.
      const still = want.some(([v]) => v === kept);
      if (kept && !still) log(`[brain] the message box's ${label} is back on auto: the one picked is not in the list any more\n`);
      el.value = still ? kept : AUTO;
    }
    let repoFailed = false;
    function fillRepos() {
      let names;
      try { names = repos(); repoFailed = false; } catch {
        if (!repoFailed) log('[brain] the message box could not read the repository list; Repo offers auto only\n');
        repoFailed = true;
        names = [];
      }
      fill('repo', Array.from(new Set(names)).filter((n) => REPO_NAME.test(n)).map((n) => [n, n]));
    }
    fillRepos();
    fill('tier', TIERS);
    fill('model', MODELS);

    let running = false;
    function setRunning(on) {
      running = on === true;
      if (running) fillRepos(); // the state is re-read every 2 s while Blue is in the box
      for (const { el } of Object.values(lists)) {
        if (el.disabled === !running) continue;
        el.disabled = !running;
        el.setAttribute('title', running ? TITLE_ON : TITLE_OFF);
      }
    }
    const read = () => ({ repo: lists.repo.el.value, tier: lists.tier.el.value, model: lists.model.el.value });

    async function send(text, fn) {
      const sent = read();
      const res = await fn(text, sent);
      // Only the picks that went out: one Blue changed while it was being sent is for the next message.
      if (res && res.ok === true) for (const [k, { el }] of Object.entries(lists)) if (el.value === sent[k]) el.value = AUTO;
      return res;
    }
    return { setRunning, read, send };
  }

  const api = { attach, TIERS, MODELS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccMessageChoices = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
