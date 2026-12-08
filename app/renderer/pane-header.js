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
  // rules"), and Claude Code then ignores --permission-mode and starts in default mode ("Permission
  // mode forced to default", seen on Claude Code 2.1.339). The level's tool lists still apply
  // (app/authority-level.js; verified on the same version), so a level holds through them, and High
  // starts like Medium until Blue presses Shift+Tab (accept edits, plan, then auto). The tooltips say
  // so rather than name a mode the pane isn't in. docs/AUTHORITY-LEVELS.md has the evidence.
  const AUTHORITY_TITLE = Object.freeze({
    minimum: 'Started at Minimum: no edits (the edit tools are denied); commands ask',
    medium: 'Started at Medium: edits in this folder accepted, commands ask',
    high: 'Started at High: Claude Code starts it like Medium while Mako\'s env scrub is on; press Shift+Tab three times for auto mode',
  });
  // The one Logs-tab line a High launch adds, so the difference shows where Blue looks.
  const HIGH_LAUNCH_NOTICE = '[authority] High: Claude Code starts this pane in default mode (edits accepted, commands ask), because Mako runs every Claude pane with its env scrub on. Press Shift+Tab three times in the pane for auto mode (issue #503).\n';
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
   * The Logs-tab line for a launch, or null. opts as describeTags. Only a Claude pane started at
   * High that can edit or run commands gets one: High is the level whose mode the scrub takes away
   * without its tool lists making up for it. A fenced role gets none, because main sends it no mode
   * or tool lists at all. A read-only role (Reviewer, Codebase Scout) gets none either (#517): its
   * agent file gives it only Read, Grep and Glob, so auto mode's gain (edits and commands without a
   * prompt) doesn't apply; a read outside its folder may still ask in default mode.
   */
  function launchNotice(opts) {
    const o = opts || {};
    return o.cli === 'claude' && !o.fenced && !o.readOnly && o.authority === 'high' ? HIGH_LAUNCH_NOTICE : null;
  }

  const api = { AUTHORITY_TEXT, AUTHORITY_TITLE, HIGH_LAUNCH_NOTICE, MAX_BRANCH, describeTags, mountTags, launchNotice };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccPaneHeader = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
