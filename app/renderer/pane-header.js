((global) => {
  'use strict';
  // S19: the control room's pane header (docs/DESIGN-BRIEF-1.1.md 5.1): next to the status badge
  // and the pane's name (its task), two small tags: the branch the pane works on and the authority
  // it was started at. The status word itself is the pane-status badge (pane-status-badge.js); the
  // stall watch adds its own tag (stall-watch.js).
  //
  // The branch name comes from git (untrusted text): it reaches the DOM only as textContent and
  // attribute values on fixed names. IIFE: classic <script> files share one global scope.

  const AUTHORITY_TEXT = Object.freeze({ minimum: 'Minimum', medium: 'Medium', high: 'High' });
  // #503: every Claude pane runs with CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1 (AGENTS.md "Security
  // rules"), and Claude Code then ignores --permission-mode and starts in its default ("manual")
  // mode, seen on Claude Code 2.1.339. #510: Mako then switches High and Medium panes itself, with
  // Shift+Tab after launch (auto-mode-switch.js), and the mode tag next to the level shows the
  // result. The tooltips say so rather than name a mode the pane may not be in.
  // docs/AUTHORITY-LEVELS.md has the evidence.
  const AUTHORITY_TITLE = Object.freeze({
    minimum: 'Started at Minimum: no edits (the edit tools are denied); commands ask',
    medium: 'Started at Medium: Claude Code starts it in manual mode while Mako\'s env scrub is on, then Mako switches it to accept edits with Shift+Tab; the tag next to this one shows the result',
    high: 'Started at High: Claude Code starts it in manual mode while Mako\'s env scrub is on, then Mako switches it to auto with Shift+Tab; the tag next to this one shows the result',
  });
  // #510: the mode tag. One per pane, updated in place: switching, then the result.
  const MODE_TAG_TEXT = Object.freeze({ auto: 'auto', acceptEdits: 'accept edits' });
  const MAX_BRANCH = 48;

  function clean(text, max) {
    const s = typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  }

  /**
   * What the header shows for one pane. opts: { cli, readOnly, fenced, authority, branch }.
   * Returns a list of { cls, text, title }: the branch first, then the authority.
   * Only Claude panes carry an authority: other CLIs and shells don't take one. A fenced role says
   * "fenced" (main gives it no permission mode at any level, #503), a read-only role says
   * "read-only" (its fence holds whatever the level), and an unknown level is shown as such, never
   * guessed.
   */
  function describeTags(opts) {
    const o = opts || {};
    const tags = [];
    const branch = clean(o.branch, MAX_BRANCH);
    if (branch) tags.push({ cls: 'branch-tag', text: branch, title: `Branch: ${clean(o.branch, 200)}` });
    if (o.cli === 'claude') {
      if (o.fenced) tags.push({ cls: 'auth-tag auth-fenced', text: 'fenced', title: 'A fenced role: its fence is its authority, so Mako gives it no permission mode at any level' });
      else if (o.readOnly) tags.push({ cls: 'auth-tag auth-readonly', text: 'read-only', title: 'A read-only role: its fence holds at any authority' });
      else if (Object.hasOwn(AUTHORITY_TEXT, o.authority)) tags.push({ cls: `auth-tag auth-${o.authority}`, text: AUTHORITY_TEXT[o.authority], title: AUTHORITY_TITLE[o.authority] });
      else tags.push({ cls: 'auth-tag auth-unknown', text: 'authority ?', title: 'The authority this pane started at is not known' });
    }
    return tags;
  }

  // Put the tags in the header, after the pane's name. Returns how many were added.
  function mountTags(doc, head, tags) {
    if (!doc || !head || !Array.isArray(tags)) return 0;
    const name = head.querySelector('.name');
    let after = name;
    let n = 0;
    for (const t of tags) {
      const span = doc.createElement('span');
      span.className = `pane-tag ${t.cls}`;
      span.textContent = t.text;
      span.setAttribute('title', t.title);
      if (after && after.nextSibling !== undefined && typeof head.insertBefore === 'function') head.insertBefore(span, after.nextSibling);
      else head.appendChild(span);
      after = span;
      n += 1;
    }
    return n;
  }

  /**
   * #510: what the mode tag shows. state: 'switching' | 'ok' | 'refused'; target: 'auto' |
   * 'acceptEdits'; detail: the reason text for a refusal (a bounded constant's text, never screen
   * text). Returns { cls, text, title }, or null for an unknown target.
   */
  function describeModeTag(state, target, detail) {
    if (!Object.hasOwn(MODE_TAG_TEXT, target)) return null;
    const mode = MODE_TAG_TEXT[target];
    if (state === 'ok') return { cls: 'mode-tag mode-ok', text: mode, title: `Mako switched this pane to ${mode} mode after launch (Shift+Tab); the env scrub is still on` };
    if (state === 'refused') return { cls: 'mode-tag mode-refused', text: `not ${mode}`, title: `Mako could not switch this pane to ${mode} mode: ${clean(detail, 200) || 'unknown reason'}. Press Shift+Tab in the pane yourself; the Logs tab has the details` };
    return { cls: 'mode-tag mode-switching', text: `${mode}…`, title: `Mako is switching this pane to ${mode} mode (Shift+Tab after launch, issue #510)` };
  }

  // Put or update the pane's one mode tag, after the authority tag. Returns the span, or null.
  function setModeTag(doc, head, tag) {
    if (!doc || !head || !tag) return null;
    let span = typeof head.querySelector === 'function' ? head.querySelector('.mode-tag') : null;
    if (!span) {
      span = doc.createElement('span');
      const auth = typeof head.querySelector === 'function' ? head.querySelector('.auth-tag') : null;
      if (auth && typeof head.insertBefore === 'function') head.insertBefore(span, auth.nextSibling);
      else head.appendChild(span);
    }
    span.className = `pane-tag ${tag.cls}`;
    span.textContent = tag.text;
    span.setAttribute('title', tag.title);
    return span;
  }

  const api = { AUTHORITY_TEXT, AUTHORITY_TITLE, MODE_TAG_TEXT, MAX_BRANCH, describeTags, mountTags, describeModeTag, setModeTag };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccPaneHeader = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
