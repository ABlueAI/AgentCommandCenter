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
  // starts like Medium. #510: Mako then presses Shift+Tab itself until the pane shows auto mode
  // (permission-mode-switch.js), and says in the Logs tab and on this tag whether it got there. The
  // tooltips say so rather than name a mode the pane isn't in. docs/AUTHORITY-LEVELS.md has the evidence.
  const AUTHORITY_TITLE = Object.freeze({
    minimum: 'Started at Minimum: no edits (the edit tools are denied); commands ask',
    medium: 'Started at Medium: edits in this folder accepted, commands ask',
    high: 'Started at High: Claude Code starts it in default mode while Mako\'s env scrub is on, then Mako presses Shift+Tab to switch it to auto mode',
  });
  // The one Logs-tab line a High launch adds, so the difference shows where Blue looks. A second line
  // follows once the switch ends (permission-mode-switch.js describeResult).
  const HIGH_LAUNCH_NOTICE = '[authority] High: Claude Code starts this pane in default mode, because Mako runs every Claude pane with its env scrub on. Mako presses Shift+Tab to switch it to auto mode once it is up, and says here whether that worked (issues #503, #510).\n';
  // #510: what the High tag says once the switch ends. Fixed text plus the switch's own fixed reason.
  const SWITCHED_TITLE = 'Started at High: Mako switched it to auto mode after start (the env scrub stays on)';
  const NOT_SWITCHED_PREFIX = 'Started at High, but Mako could NOT switch it to auto mode: ';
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

  // A folder path in one form for comparing: forward slashes, no trailing slash, and (Windows
  // paths are not case-sensitive) lower case. Git lists C:/x/y; the repo picker can hold C:\x\y.
  function samePath(a, b) {
    const norm = (p) => (typeof p === 'string' ? p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : '');
    const x = norm(a);
    return x !== '' && x === norm(b);
  }

  /**
   * Which project and branch a pane works in, from the pane's OWN folder, as the header's branch
   * tag does: never from whatever the repo picker shows. opts: { worktree, repoPath, repoLabel,
   * worktrees, primaryBranch, listed }, where worktrees is the selected repo's list (primary
   * checkout excluded), primaryBranch the primary checkout's branch from the same list, repoLabel
   * the picker's name for repoPath, and listed whether that list has been read for repoPath.
   * Returns { repo, branch, known }:
   * - a pane in one of the worktrees, or in the primary checkout, gets the repo's name and its
   *   branch from the list (empty when the list names none, never a guess);
   * - a pane with no folder, or a folder that is not the repo's, gets an empty repo ("No repo");
   * - while the list hasn't been read (it is loading, or it failed), a pane with a folder is not
   *   known (known: false), so the caller never claims "No repo" for it and asks again later.
   */
  function paneProject(opts) {
    const o = opts || {};
    const list = Array.isArray(o.worktrees) ? o.worktrees : [];
    const label = typeof o.repoLabel === 'string' ? o.repoLabel : '';
    const none = { repo: '', branch: '', known: true };
    if (!o.worktree || typeof o.worktree !== 'string') return none;
    if (!o.repoPath || !label) return none;
    if (o.listed !== true) return { repo: '', branch: '', known: false };
    const wt = list.find((w) => w && samePath(w.path, o.worktree));
    if (wt) return { repo: label, branch: typeof wt.branch === 'string' ? wt.branch : '', known: true };
    if (samePath(o.repoPath, o.worktree)) return { repo: label, branch: typeof o.primaryBranch === 'string' ? o.primaryBranch : '', known: true };
    return none;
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

  /**
   * #510: show the switch's outcome on the pane's High tag. result as permission-mode-switch.js
   * onDone gives it ({ ok, reason }). A failure turns the tag to "High ⚠" with the reason in its
   * tooltip, so it shows on the pane, not only in the Logs tab; a success updates its tooltip. Main
   * switches only High panes (never a read-only role, #517), so only a High tag is looked for.
   * Returns true when a tag was found.
   */
  function markModeSwitch(head, result) {
    if (!head || typeof head.querySelector !== 'function') return false;
    const tag = head.querySelector('.auth-tag.auth-high');
    if (!tag) return false;
    if (result && result.ok === true) {
      tag.setAttribute('title', SWITCHED_TITLE);
      return true;
    }
    tag.classList.add('auth-unconfirmed');
    tag.textContent = `${AUTHORITY_TEXT.high} ⚠`;
    tag.setAttribute('title', `${NOT_SWITCHED_PREFIX}${clean(result && result.reason, 200) || 'unknown reason'}. Press Shift+Tab in the pane yourself.`);
    return true;
  }

  // S96: an apps pane's header names the connected apps that are on; a pane that starts Claude Code
  // says "apps off"; any other pane has no apps tag. Only an apps pane (opened by Blue's own click)
  // has apps on; its labels come from main's answer, never the page.
  const APPS_OFF_TITLE = 'Connected apps are off in this pane: no account connector and no MCP server but Mako\'s own';
  const APPS_ON_TITLE = 'Connected apps on in this pane only: read and make drafts; anything else is refused. Closing the pane turns them off.';
  const MAX_APPS_TEXT = 60;
  // Mako can't see whether an app is linked in Blue's Claude account, so the tag names the apps the
  // pane allows and says "if linked" (Mako main's test, 2026-12-23: "apps: Google Drive" showed with
  // no Drive linked).
  const IF_LINKED = ' (if linked)';
  const LINK_TITLE = ' Claude Code shows an app only if it is linked in your Claude account (claude.ai/customize/connectors).';
  function appsText(labels) {
    const names = Array.isArray(labels) ? labels.map((l) => clean(l, 40)).filter(Boolean) : [];
    return names.length ? clean(`apps: ${names.join(', ')}`, MAX_APPS_TEXT) : '';
  }
  // "apps off" only where Mako turns them off: a pane that starts Claude Code (a role, a bare
  // Claude pane, the Claude Video Scout). A shell, Codex, Gemini or the Gemini Video Scout gets no
  // apps tag, because Mako switches nothing off there (Blue's first use, 2026-12-22). Returns null
  // for those.
  function describeAppsTag(opts) {
    const o = opts || {};
    if (o.appsPane === true) {
      const text = appsText(o.apps);
      return { cls: 'apps-tag apps-on', text: text ? text + IF_LINKED : 'apps: starting', title: text ? `${APPS_ON_TITLE} (${text.slice(6)})${LINK_TITLE}` : 'The apps pane is starting' };
    }
    if (o.startsClaude !== true) return null;
    return { cls: 'apps-tag apps-off', text: 'apps off', title: APPS_OFF_TITLE };
  }
  // Does this launch start Claude Code with apps off? The same cases as main.js appsOffDefinition:
  // a role (never the Gemini Video Scout), a bare `claude` pane, or the Claude Video Scout.
  function startsClaude(opts) {
    const o = opts || {};
    if (o.videoScout === true) return false;
    return o.claudeVideoScout === true || (typeof o.role === 'string' && o.role !== '') || o.cli === 'claude';
  }
  // After main starts the apps pane: its tag names the apps main turned on. Returns true when found.
  function markApps(head, labels) {
    if (!head || typeof head.querySelector !== 'function') return false;
    const tag = head.querySelector('.apps-tag');
    if (!tag) return false;
    const text = appsText(labels);
    tag.textContent = text ? text + IF_LINKED : 'apps off';
    tag.className = `pane-tag apps-tag ${text ? 'apps-on' : 'apps-off'}`;
    tag.setAttribute('title', text ? `${APPS_ON_TITLE} (${text.slice(6)})${LINK_TITLE}` : APPS_OFF_TITLE);
    return true;
  }

  // An apps pane whose process ended has no apps any more (main removed its list): its tag says so
  // instead of still naming them (worker F item 2). Returns true when the pane had an apps tag.
  const APPS_ENDED_TEXT = 'apps off (pane ended)';
  const APPS_ENDED_TITLE = 'This apps pane has ended, so its connected apps are off. Close it, then click Open apps pane for a new one.';
  function markAppsEnded(head) {
    if (!head || typeof head.querySelector !== 'function') return false;
    const tag = head.querySelector('.apps-tag');
    if (!tag) return false;
    tag.textContent = APPS_ENDED_TEXT;
    tag.className = 'pane-tag apps-tag apps-off';
    tag.setAttribute('title', APPS_ENDED_TITLE);
    return true;
  }

  const api = { APPS_OFF_TITLE, APPS_ON_TITLE, APPS_ENDED_TEXT, IF_LINKED, describeAppsTag, markApps, markAppsEnded, startsClaude, AUTHORITY_TEXT, AUTHORITY_TITLE, HIGH_LAUNCH_NOTICE, SWITCHED_TITLE, NOT_SWITCHED_PREFIX, MAX_BRANCH, describeTags, paneProject, mountTags, launchNotice, markModeSwitch };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.ccPaneHeader = Object.freeze(api);
})(typeof window !== 'undefined' ? window : globalThis);
