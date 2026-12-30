'use strict';
// S66: the shared In-focus card (docs/DESIGN-BRIEF-1.1.md section 4.4). The same card appears on the
// brain tab (S18) and in the control room (S19); S66 builds the component and its four state
// layouts, and those rows wire the actions. An action with no handler yet is shown disabled with
// the reason, never as a button that silently does nothing.
//
// Every value (task title, repo, branch, the latest line) is untrusted text from panes and git, so
// it reaches the DOM only through textContent and setAttribute on fixed attribute names.
//
// Dual browser-<script> / CommonJS module; tested in plain node (in-focus-card.test.js).

(function publish(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ccInFocusCard = api;
})(typeof window !== 'undefined' ? window : globalThis, function factory() {
  const STATES = Object.freeze(['question', 'permission', 'working', 'finished']);

  // The status chip for each state: colour token and the word, so colour is never alone (the icons
  // come with S18's icon set).
  const CHIP = Object.freeze({
    question: Object.freeze({ token: 'status-needs', word: 'Needs you' }),
    permission: Object.freeze({ token: 'status-needs', word: 'Permission' }),
    working: Object.freeze({ token: 'status-working', word: 'Working' }),
    finished: Object.freeze({ token: 'status-ended', word: 'Finished' }),
  });
  // Issue #872: a pane that is not working (queued, or its status unknown) keeps the working
  // layout's buttons, the nearest of the brief's four (4.4), but its chip says the node's own word
  // in the queued colour, never "Working".
  const QUEUED_CHIP = Object.freeze({ token: 'status-idle', word: 'Queued', cls: 'idle' });

  // Properties, in the brief's order.
  const PROPERTIES = Object.freeze([
    ['heldBy', 'Held by'], ['repo', 'Repo'], ['role', 'Role'], ['model', 'Model'], ['authority', 'Authority'],
    ['branch', 'Branch'], ['elapsed', 'Elapsed'], ['latest', 'Latest'],
  ]);

  // Buttons per state (brief 4.4). `primary` marks the one recommended action.
  const ACTIONS = Object.freeze({
    question: Object.freeze([['askWhy', 'Ask why'], ['snooze', 'Snooze'], ['openPane', 'Open pane']]),
    permission: Object.freeze([['allowOnce', 'Allow once'], ['deny', 'Deny'], ['openPane', 'Open pane']]),
    working: Object.freeze([['peek', 'Peek'], ['askMako', 'Ask Mako'], ['openPane', 'Open pane'], ['pause', 'Pause'], ['interrupt', 'Interrupt (Esc)']]),
    finished: Object.freeze([['openPr', 'Open PR'], ['whatNext', 'What next?'], ['archive', 'Archive']]),
  });
  const FOOTER = Object.freeze([['openAgentPage', 'Open agent page'], ['terminal', 'Terminal'], ['backToRightNow', 'Back to Right now']]);
  const PERMISSION_LINE = 'Mako never answers this for you. Your click is the answer.';
  const NOT_WIRED = 'Not wired yet: the brain tab (S18) and the control room (S19) connect this button.';

  // S81: Ask why, Ask Mako and What next? write a ready-made message into the brain tab's message
  // box; Blue reads it, changes it if he likes, and sends it himself. A sent message is recorded as
  // Blue's own words, so it names the task only by what Mako itself knows (title, holder, repo,
  // branch, state, time) and never copies anything an agent printed (the question on its screen, the
  // `latest` line): an agent must not get its words into Blue's mouth (S97).
  const ASKS = Object.freeze(['askWhy', 'askMako', 'whatNext']);
  // One line of plain text: no control or invisible characters, no double quote that would end the
  // quoted title early.
  function plain(value, max) {
    return text(String(value === undefined || value === null ? '' : value).replace(/[\p{C}\p{Z}\s]+/gu, ' ').replace(/["\u201c\u201d]/g, "'").trim(), max);
  }
  function askText(id, task) {
    if (!ASKS.includes(id)) throw new Error(`in-focus-card: unknown ask "${text(id, 40)}"`);
    const t = task || {};
    const facts = [['', t.heldBy], ['repo ', /^(Repo unknown|No repo)\b/.test(String(t.repo || '')) ? '' : t.repo], ['branch ', t.branch]]
      .map(([label, v]) => [label, plain(v, 120)]).filter(([, v]) => v).map(([label, v]) => label + v);
    const about = `"${plain(t.title, 120) || 'Untitled task'}"${facts.length ? ` (${facts.join(', ')})` : ''}`;
    const elapsed = plain(t.elapsed, 20);
    const time = elapsed && elapsed !== '0 min' ? ` for ${elapsed}` : '';
    // `shows` is the node's own word when it isn't the plain one (Failed, Exited, Stalled, Queued,
    // Status unknown): then the message says that word, never "working" or "finished" (#872).
    const shows = plain(t.shows, 60);
    if (id === 'whatNext') return `${shows ? `About ${about}: it shows "${shows}"` : `${about} has finished`}. What should happen next?`;
    if (id === 'askWhy') return `About ${about}: ${shows ? `it shows "${shows}"` : `it has been waiting on me${time}`}. Why does it need me, and what would you choose?`;
    return `About ${about}: ${shows ? `it shows "${shows}"` : `it has been working${time}`}. How is it going, and does it need anything from me?`;
  }
  /** The message box after an ask: words Blue typed stay, with the ask below them; an earlier ask he
   *  left unchanged is replaced, so three clicks don't leave three questions. */
  function placeAsk(current, lastAsk, ask) {
    const now = String(current || '');
    if (!now.trim() || now === lastAsk) return ask;
    if (now === ask || now.endsWith(`\n\n${ask}`)) return now;
    if (lastAsk && now.endsWith(`\n\n${lastAsk}`)) return now.slice(0, -lastAsk.length) + ask;
    return `${now.trimEnd()}\n\n${ask}`;
  }

  function text(value, max) {
    if (value === undefined || value === null) return '';
    const s = String(value);
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  }

  function h(doc, tag, className, content) {
    const n = doc.createElement(tag);
    if (className) n.className = className;
    if (content !== undefined) n.textContent = content;
    return n;
  }

  /**
   * Build the card for one task.
   * task: { state, title, answers?: [{ id, label, recommended? }], verdict?: 'READY TO MERGE' | 'NOT READY: ...',
   *         queued?: true with state 'working' for a pane that is not working (#872), word?: its chip word,
   *         heldBy, repo, role, model, authority, branch, elapsed, latest }
   * handlers: { [actionId]: (task, answerId?, event) => void }, for the actions a row has wired; the
   * click event is passed on so a caller can check it was Blue's own click (S81).
   * handlers.offReason: { [actionId]: text } says why an action without a handler is off right now;
   * without it the button says "Not wired yet".
   * An unknown state is refused (throws), never drawn as another state.
   */
  function buildInFocusCard(doc, task, handlers) {
    const t = task || {};
    if (!STATES.includes(t.state)) throw new Error(`in-focus-card: unknown state "${text(t.state, 40)}"`);
    const hs = handlers || {};
    const card = h(doc, 'section', t.state === 'permission' ? 'mk-card mk-card-permission mk-infocus' : 'mk-card mk-infocus');
    card.setAttribute('aria-label', 'In focus');
    card.setAttribute('data-state', t.state);

    const head = h(doc, 'div', 'mk-card-head');
    head.appendChild(h(doc, 'p', 'mk-overline', 'In focus'));
    const queued = t.state === 'working' && t.queued === true;
    const chip = queued
      ? h(doc, 'span', `mk-chip mk-chip-${QUEUED_CHIP.cls}`, text(t.word, 60) || QUEUED_CHIP.word)
      : h(doc, 'span', `mk-chip mk-chip-${t.state}`, CHIP[t.state].word);
    chip.setAttribute('data-token', queued ? QUEUED_CHIP.token : CHIP[t.state].token);
    if (queued) card.setAttribute('data-queued', 'true');
    head.appendChild(chip);
    card.appendChild(head);
    card.appendChild(h(doc, 'h3', 'mk-card-title', text(t.title, 200) || 'Untitled task'));

    const props = h(doc, 'dl', 'mk-props');
    for (const [key, label] of PROPERTIES) {
      props.appendChild(h(doc, 'dt', 'mk-prop-name', label));
      const v = text(t[key], 300);
      props.appendChild(h(doc, 'dd', key === 'branch' ? 'mk-prop-value mk-mono' : 'mk-prop-value', v || '–'));
    }
    card.appendChild(props);

    if (t.state === 'permission') card.appendChild(h(doc, 'p', 'mk-meta mk-permission-line', PERMISSION_LINE));
    if (t.state === 'finished' && t.verdict) card.appendChild(h(doc, 'p', /^READY TO MERGE/.test(t.verdict) ? 'mk-verdict mk-verdict-ready' : 'mk-verdict', text(t.verdict, 200)));

    const actions = h(doc, 'div', 'mk-card-actions');
    const button = (id, label, primary, answerId) => {
      const b = h(doc, 'button', primary ? 'mk-btn mk-btn-primary' : 'mk-btn', label);
      b.setAttribute('type', 'button');
      b.setAttribute('data-action', id);
      const fn = hs[id];
      if (typeof fn === 'function') b.addEventListener('click', (e) => fn(t, answerId, e));
      else { b.disabled = true; b.setAttribute('title', (hs.offReason && text(hs.offReason[id], 200)) || NOT_WIRED); }
      return b;
    };
    if (t.state === 'question') {
      for (const a of Array.isArray(t.answers) ? t.answers.slice(0, 6) : []) {
        // The id goes back to the caller exactly as given (never cut); only the label is shortened.
        // An id that isn't a short plain string is refused, like an unknown state: the caller (S18)
        // sees the error instead of a card quietly missing an answer.
        if (typeof a.id !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(a.id)) throw new Error('in-focus-card: an answer id must be 1 to 120 letters, digits or _ . : -');
        actions.appendChild(button('answer', text(a.label, 60), !!a.recommended, a.id));
      }
    }
    ACTIONS[t.state].forEach(([id, label], i) => actions.appendChild(button(id, label, t.state === 'permission' && i === 0)));
    card.appendChild(actions);

    const footer = h(doc, 'div', 'mk-card-footer');
    for (const [id, label] of FOOTER) footer.appendChild(button(id, label, false));
    card.appendChild(footer);
    return card;
  }

  return { STATES, CHIP, QUEUED_CHIP, PROPERTIES, ACTIONS, FOOTER, PERMISSION_LINE, NOT_WIRED, ASKS, askText, placeAsk, buildInFocusCard };
});
