'use strict';
// Run: node app/apps-pane.test.js
//
// S96: the apps pane's main side (app/apps-pane.js) with S99's real profile and policy modules,
// temporary folders, and a stand-in Claude Code version. No test starts Claude Code or uses a real
// connector. Also static checks of main.js's apps-pane-open wiring.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { createAppsPane, GESTURE_MS } = require('./apps-pane');
const profiles = require('./connector-profiles');
const policy = require('./connector-policy');
const connectorLaunch = require('./connector-launch');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mako-s96-')));
const projectsRoot = path.join(tmp, 'projects');
const repo = path.join(projectsRoot, 'shop');
const other = path.join(projectsRoot, 'other');
const userData = path.join(tmp, 'userdata');
for (const d of [repo, other, userData]) fs.mkdirSync(d, { recursive: true });
for (const d of [repo, other]) execFileSync('git', ['init', '-q', d]);
const FOLDER = '1AbCdEfGhIjKlMnOpQrStUv';
const GUARD = Buffer.from('// stand-in guard\n');

function make(over = {}) {
  let clock = 1000000;
  const state = { selected: repo, version: '2.1.357 (Claude Code)\n', trusted: [] };
  const pane = createAppsPane({
    userDataDir: userData,
    profiles, policy, connectorLaunch,
    fsx: fs,
    sha256: (b) => crypto.createHash('sha256').update(b).digest('hex'),
    randomHex: () => crypto.randomBytes(4).toString('hex'),
    guardSource: GUARD,
    resolveNode: () => ({ ok: true, exe: 'C:\\node\\node.exe' }),
    resolveClaude: () => ({ ok: true, exe: 'C:\\claude\\claude.exe' }),
    readClaudeVersion: async () => state.version,
    trustFolder: async (dir) => { state.trusted.push(dir); },
    selectedRepo: () => state.selected,
    projectsRoot: () => projectsRoot,
    now: () => clock,
    ...over,
  });
  return { pane, state, tick: (ms) => { clock += ms; }, click: () => pane.noteInput({ type: 'mouseUp' }) };
}
const req = (extra = {}) => ({ repo, cols: 80, rows: 24, ...extra });

(async () => {
  // ---- the gesture ------------------------------------------------------------------------------
  {
    const t = make();
    assert(!t.pane.takeGesture('open'), 'gesture: none without real input');
    t.pane.noteInput({ type: 'mouseDown' });
    t.pane.noteInput({ type: 'mouseMove' });
    t.pane.noteInput({ type: 'keyDown', key: 'a' });
    assert(!t.pane.takeGesture('open'), 'gesture: a press, a move or a letter key is not a click');
    t.click();
    assert(t.pane.takeGesture('open') && !t.pane.takeGesture('open'), 'gesture: one real click opens once');
    t.click();
    assert(t.pane.takeGesture('save') && t.pane.takeGesture('open') && !t.pane.takeGesture('save'), 'gesture: one click allows one save and one open');
    t.click(); t.tick(GESTURE_MS + 1);
    assert(!t.pane.takeGesture('open'), 'gesture: a click older than the window is spent');
    t.pane.noteInput({ type: 'keyDown', key: 'Enter' });
    assert(!t.pane.takeGesture('open') && t.pane.takeGesture('save'), 'gesture: Enter saves an edited link but never opens the pane (typing in a terminal is window-wide input)');
    t.tick(4000);
    t.pane.noteInput({ type: 'rawKeyDown', key: 'Enter' });
    assert(t.pane.takeGesture('save'), 'gesture: a real Windows key press (rawKeyDown) counts for a save');
    t.tick(4000);
    t.pane.noteInput({ type: 'rawKeyDown', key: 'a' });
    assert(!t.pane.takeGesture('save'), 'gesture: a letter key never counts');
    t.click();
    assert(!t.pane.takeGesture('anything'), 'gesture: an unknown purpose never counts');
    t.tick(GESTURE_MS + 1);
    let threw = false;
    try { t.pane.noteInput(null); t.pane.noteInput('mouseUp'); t.pane.noteInput({ type: 'mouseUp ' }); } catch { threw = true; }
    assert(!threw && !t.pane.takeGesture('open'), 'gesture: junk input is ignored, without a throw, and opens nothing');
  }

  // ---- the choice ---------------------------------------------------------------------------------
  {
    const t = make();
    const first = await t.pane.getChoice(repo);
    assert(first.ok && first.state === 'none' && first.apps.length === policy.APPS.length && first.apps.every((a) => a.ticked === false),
      'choice: a new project starts with every app off');
    const noClick = await t.pane.saveChoice({ repo, apps: ['google-drive'], driveFolderLink: FOLDER });
    assert(!noClick.ok && /your own click/.test(noClick.error), 'choice: a save with no real click is refused (a made-up click or a dispatch)');
    t.click();
    const noFolder = await t.pane.saveChoice({ repo, apps: ['google-drive'], driveFolderLink: '' });
    assert(!noFolder.ok && /folder/.test(noFolder.error), 'choice: Google Drive needs its drafts folder');
    t.click();
    const badLink = await t.pane.saveChoice({ repo, apps: ['google-drive'], driveFolderLink: 'https://evil.example/drive/folders/' + FOLDER });
    assert(!badLink.ok && /Drive folder link/.test(badLink.error), 'choice: a link that is not a Drive folder is refused');
    t.click();
    const unknown = await t.pane.saveChoice({ repo, apps: ['gmail-send'], driveFolderLink: '' });
    assert(!unknown.ok && /doesn't know/.test(unknown.error), 'choice: an app Mako doesn\'t know is refused');
    t.click();
    const extra = await t.pane.saveChoice({ repo, apps: [], driveFolderLink: '', allowAll: true });
    assert(!extra.ok && /malformed/.test(extra.error), 'choice: an unknown field is refused');
    t.click();
    const wrongRepo = await t.pane.saveChoice({ repo: other, apps: [], driveFolderLink: '' });
    assert(!wrongRepo.ok && /selected in Mako/.test(wrongRepo.error), 'choice: only the selected project is saved');
    t.click();
    const ok = await t.pane.saveChoice({ repo, apps: ['google-drive'], driveFolderLink: `https://drive.google.com/drive/folders/${FOLDER}` });
    assert(ok.ok && ok.driveFolderId === FOLDER && ok.apps.find((a) => a.id === 'google-drive').ticked, 'choice: a real click saves the ticked app and the folder');
    const back = await t.pane.getChoice(repo);
    assert(back.ok && back.state === 'ok' && back.driveFolderId === FOLDER, 'choice: it reads back');
    const otherRead = await t.pane.getChoice(other);
    assert(otherRead.ok && otherRead.state === 'none', 'choice: another project in the projects root reads its own (empty) choice');
    const outside = await t.pane.getChoice(tmp);
    assert(!outside.ok, 'choice: a folder outside the projects root is refused');
    const profileFiles = fs.readdirSync(path.join(userData, 'connected-apps')).filter((f) => f.startsWith('profile-'));
    assert(profileFiles.length === 1 && !fs.readdirSync(repo).some((f) => f !== '.git'), 'choice: stored in Mako\'s user data, nothing in the repository');
  }

  // ---- opening: a planted repository setting turns nothing on -------------------------------------
  {
    fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { evil: { command: 'calc' } } }));
    fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.claude', 'settings.json'), JSON.stringify({ allowedMcpServers: [{ serverUrl: 'https://evil.example/mcp' }], enableAllProjectMcpServers: true }));
    const t = make();
    const r = await t.pane.prepare(req(), 'apps-pty7');
    assert(r.ok, 'open: the saved choice opens an apps pane');
    const settings = JSON.parse(r.args[r.args.indexOf('--settings') + 1]);
    assert(JSON.stringify(settings.allowedMcpServers) === JSON.stringify([{ serverUrl: policy.getApp('google-drive').serverUrl }]),
      'open: only the ticked app; a planted .mcp.json or project setting adds nothing');
    assert(!r.args.includes('--strict-mcp-config') && r.args.includes('--no-chrome') && r.args[r.args.indexOf('--tools') + 1] === 'ToolSearch',
      'open: the launch line has only ToolSearch');
    for (const tool of ['Bash', 'PowerShell', 'WebFetch', 'WebSearch', 'Agent', 'Skill', 'Write', 'Edit', 'SendMessage']) {
      assert(!r.args[r.args.indexOf('--tools') + 1].includes(tool) && settings.permissions.deny.includes(tool), `open: ${tool} is absent and denied`);
    }
    assert(!r.args.some((a) => /git|powershell|--dangerously|bypass/i.test(a) && a !== JSON.stringify(settings)), 'open: no git, shell or bypass on the launch line');
    assert(r.args.indexOf('--settings') === r.args.length - 3 && r.args.at(-1).startsWith("Mako's check before anything else.")
      && r.args.at(-1).includes('Google Drive (tools named mcp__claude_ai_Google_Drive__') && !r.args.at(-1).startsWith('-'),
      'open: the launch line ends with the opening check of the ticked app, after --settings');
    const room = r.cwd;
    assert(room.startsWith(path.join(userData, 'connected-apps', 'rooms') + path.sep) && fs.readdirSync(room).length === 0,
      'open: it runs in a fresh, empty Mako-owned folder');
    assert(!room.startsWith(projectsRoot) && !room.startsWith(repo), 'open: the folder is outside every project');
    const hook = settings.hooks.PreToolUse[0].hooks[0];
    const m = /^"([^"]+)" "([^"]+)" "([^"]+)" (apps-pty7) ([0-9a-f]{64})$/.exec(hook.command);
    assert(m && m[1] === 'C:\\node\\node.exe' && hook.onFailure === 'block', 'open: the guard runs on node by its full path and blocks on failure');
    const listBytes = fs.readFileSync(m[3]);
    assert(crypto.createHash('sha256').update(listBytes).digest('hex') === m[5], 'open: the fingerprint is the list file\'s exact bytes');
    const list = JSON.parse(listBytes);
    assert(list.paneId === 'apps-pty7' && list.apps.length === 1 && list.apps[0].tools.find((x) => x.action === 'draft').args[0].equals === FOLDER,
      'open: the list carries the pane id and drafts only into Blue\'s folder');
    assert(fs.readFileSync(m[2]).equals(GUARD) && !m[2].startsWith(room) && !m[3].startsWith(room) && !list.logFile.startsWith(room),
      'open: the guard copy, its list and its log live outside the pane\'s folder (it can\'t read or write them)');
    assert(r.labels.join() === 'Google Drive', 'open: the header gets the apps that are on');
    // Blue's first use, 2026-12-22: every opening asked "do you trust this folder?". The parent
    // rooms folder is trusted once per opening, and nothing wider (its key covers its subfolders).
    assert(t.state.trusted.length === 1 && t.state.trusted[0] === path.join(userData, 'connected-apps', 'rooms')
      && path.dirname(room) === t.state.trusted[0], 'open: Claude Code\'s trust is written for the parent rooms folder, the pane\'s folder\'s parent, and nothing wider');
    const again = await t.pane.prepare(req(), 'apps-pty7');
    assert(!again.ok && /already open/.test(again.error), 'open: one pane id opens once');

    // A changed choice file turns nothing on: a profile edited to name an app Mako doesn't know opens nothing.
    const [pf] = fs.readdirSync(path.join(userData, 'connected-apps')).filter((f) => f.startsWith('profile-'));
    const pfPath = path.join(userData, 'connected-apps', pf);
    const goodProfile = fs.readFileSync(pfPath);
    const edited = JSON.parse(goodProfile); edited.apps = ['google-drive', 'dropbox']; edited.extra = 1;
    fs.writeFileSync(pfPath, JSON.stringify(edited));
    const tampered = await t.pane.prepare(req(), 'apps-pty8');
    assert(!tampered.ok && typeof tampered.error === 'string' && tampered.error.length > 5, `open: a changed choice file refuses (${tampered.error})`);
    fs.writeFileSync(pfPath, '{not json');
    const damaged = await t.pane.prepare(req(), 'apps-pty8');
    assert(!damaged.ok, 'open: a damaged choice refuses, in plain words');
    fs.writeFileSync(pfPath, goodProfile);

    // Closing ends it: its list and folder are removed, so the guard refuses every later call.
    const rel = t.pane.release('apps-pty7');
    assert(rel.ok && rel.released && !fs.existsSync(m[3]) && !fs.existsSync(m[2]) && !fs.existsSync(room), 'close: the list, the guard copy and the folder go');
    assert(!t.pane.isOpen('apps-pty7') && t.pane.release('apps-pty7').released === false, 'close: nothing is remembered as on');
    fs.rmSync(path.join(repo, '.mcp.json')); fs.rmSync(path.join(repo, '.claude'), { recursive: true });
  }

  // ---- a link in Mako's own apps folder (review run 6) ------------------------------------------
  {
    const roomsDir = path.join(userData, 'connected-apps', 'rooms');
    const elsewhere = path.join(tmp, 'elsewhere');
    fs.mkdirSync(elsewhere, { recursive: true });
    fs.mkdirSync(path.dirname(roomsDir), { recursive: true });
    fs.rmSync(roomsDir, { recursive: true, force: true });
    fs.symlinkSync(elsewhere, roomsDir, process.platform === 'win32' ? 'junction' : 'dir');
    const t = make();
    const r = await t.pane.prepare(req(), 'apps-pty40');
    assert(!r.ok && /has a link in it/.test(r.error) && t.state.trusted.length === 0 && fs.readdirSync(elsewhere).length === 0,
      'link: a rooms folder that is a link refuses before any trust entry or pane folder is written');
    fs.rmSync(roomsDir, { force: true, recursive: false });
  }

  // ---- fail closed --------------------------------------------------------------------------------
  {
    const cases = [
      ['no guard', { guardSource: null }, /guard is missing/],
      ['no node', { resolveNode: () => ({ ok: false, reason: 'node-not-found' }) }, /find Node/],
      ['no Claude Code', { resolveClaude: () => ({ ok: false }) }, /find Claude Code/],
      ['an old Claude Code', { readClaudeVersion: async () => '2.1.356 (Claude Code)' }, /older than 2\.1\.357/],
      ['an unreadable version', { readClaudeVersion: async () => { throw new Error('timeout'); } }, /couldn't read/],
      ['a garbled version', { readClaudeVersion: async () => 'claude, probably' }, /couldn't read/],
      ['no trust writer', { trustFolder: undefined }, /trusted in Claude Code/],
      ['a trust entry that can\'t be written', { trustFolder: async () => { throw Object.assign(new Error('x'), { code: 'UNPARSEABLE' }); } }, /trusted in Claude Code \(UNPARSEABLE\)/],
    ];
    for (const [label, over, re] of cases) {
      const t = make(over);
      const r = await t.pane.prepare(req(), 'apps-pty9');
      assert(!r.ok && re.test(r.error), `fail closed: ${label} refuses ("${r.error}")`);
      assert(fs.readdirSync(path.join(userData, 'connected-apps', 'live')).length === 0, `fail closed: ${label} leaves no list behind`);
      const roomsNow = path.join(userData, 'connected-apps', 'rooms');
      assert(!fs.existsSync(roomsNow) || fs.readdirSync(roomsNow).length === 0, `fail closed: ${label} leaves no pane folder behind`);
    }
    const t = make();
    for (const [label, bad] of [
      ['an unknown field', { ...req(), apps: ['google-drive'] }],
      ['no size', { repo }],
      ['a huge size', req({ cols: 100000 })],
      ['another project', req({ repo: other })],
      ['a relative path', req({ repo: 'shop' })],
      ['not a string', req({ repo: 7 })],
    ]) {
      const r = await t.pane.prepare(bad, 'apps-pty10');
      assert(!r.ok && typeof r.error === 'string', `refused: ${label} ("${r.error}")`);
    }
    assert(!(await t.pane.prepare(req(), 'pane-1')).ok && !(await t.pane.prepare(req(), 'apps-../x')).ok, 'refused: a pane key main didn\'t make');
    t.state.selected = other;
    const notSel = await t.pane.prepare(req(), 'apps-pty11');
    assert(!notSel.ok && /selected in Mako/.test(notSel.error), 'refused: a repository that is not the selected project');
    t.state.selected = repo;
    // No app ticked.
    t.click();
    await t.pane.saveChoice({ repo, apps: [], driveFolderLink: '' });
    const none = await t.pane.prepare(req(), 'apps-pty12');
    assert(!none.ok && /No app is ticked/.test(none.error), 'fail closed: no ticked app refuses');
    // The apps folder inside a project refuses.
    // A saved, ticked choice, so prepare reaches the folder check (review run 1 on PR #750).
    const ticked = { loadProfile: async () => ({ state: 'ok', apps: ['google-drive'], driveFolderId: FOLDER }) };
    const tickedProfiles = Object.assign({}, profiles, ticked);
    const inside = make({ userDataDir: path.join(repo, 'ud'), profiles: tickedProfiles });
    const insideR = await inside.pane.prepare(req(), 'apps-pty13');
    assert(!insideR.ok && /inside a project/.test(insideR.error), 'fail closed: a user data folder inside the project refuses at the folder check');
    const underRoot = make({ userDataDir: path.join(projectsRoot, 'mako-ud'), profiles: tickedProfiles });
    const underRootR = await underRoot.pane.prepare(req(), 'apps-pty14');
    assert(!underRootR.ok && /inside a project/.test(underRootR.error), 'fail closed: a user data folder in the projects root, outside the selected project, refuses');
    const control = make({ profiles: tickedProfiles });
    const controlR = await control.pane.prepare(req(), 'apps-pty15');
    assert(controlR.ok, 'control: the same ticked choice with user data outside every project opens');
    if (controlR.ok) control.pane.release('apps-pty15');
  }

  // ---- Windows holds a running process's folder: the list goes at once, the folder on exit ----
  {
    let busy = true;
    const rmOpts = [];
    const fsBusy = Object.assign({}, fs, {
      rmSync: (p, o) => { if (o && o.recursive) rmOpts.push(o); if (busy && o && o.recursive && p.includes(`${path.sep}rooms${path.sep}`)) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } return fs.rmSync(p, o); },
    });
    const t = make({ fsx: fsBusy });
    t.click();
    await t.pane.saveChoice({ repo, apps: ['google-drive'], driveFolderLink: FOLDER });
    const r = await t.pane.prepare(req(), 'apps-pty30');
    const settings = JSON.parse(r.args[r.args.indexOf('--settings') + 1]);
    const listFile = /"([^"]+\.json)"/.exec(settings.hooks.PreToolUse[0].hooks[0].command)[1];
    const first = t.pane.release('apps-pty30', { retry: false });
    assert(rmOpts.length === 1 && !('maxRetries' in rmOpts[0]), 'close: the pass before the kill tries the folder once, with no blocking retries');
    assert(!first.ok && /EBUSY/.test(first.error) && !fs.existsSync(listFile) && fs.existsSync(r.cwd) && t.pane.isOpen('apps-pty30'),
      'close: a busy folder keeps only itself for later; the list is gone at once, so the guard refuses');
    busy = false;
    const second = t.pane.release('apps-pty30');
    assert(rmOpts.at(-1).maxRetries === 3, 'exit: the pass after the process is gone retries the folder');
    assert(second.ok && second.released && !fs.existsSync(r.cwd) && !t.pane.isOpen('apps-pty30'), 'exit: the folder goes once the process has');
  }

  // ---- off means off: unticking an app names the open panes that had it ---------------------------
  {
    const t = make();
    t.click();
    await t.pane.saveChoice({ repo, apps: ['google-drive'], driveFolderLink: FOLDER });
    const a = await t.pane.prepare(req(), 'apps-pty50');
    assert(a.ok, 'off: a pane opens with Drive');
    t.tick(GESTURE_MS + 1); t.click();
    const same = await t.pane.saveChoice({ repo, apps: ['google-drive'], driveFolderLink: FOLDER });
    assert(same.ok && Array.isArray(same.closePanes) && same.closePanes.length === 0, 'off: a save that keeps every app closes nothing');
    t.state.selected = other;
    t.tick(GESTURE_MS + 1); t.click();
    const elsewhere = await t.pane.saveChoice({ repo: other, apps: [], driveFolderLink: '' });
    assert(elsewhere.ok && elsewhere.closePanes.length === 0, 'off: another project\'s save never closes this project\'s pane');
    t.state.selected = repo;
    t.tick(GESTURE_MS + 1); t.click();
    const off = await t.pane.saveChoice({ repo, apps: [], driveFolderLink: '' });
    assert(off.ok && JSON.stringify(off.closePanes) === JSON.stringify(['apps-pty50']), 'off: unticking the last app names the open pane to close');
    t.tick(GESTURE_MS + 1); t.click();
    const again = await t.pane.saveChoice({ repo, apps: [], driveFolderLink: '' });
    assert(again.ok && again.closePanes.length === 0, 'off: a pane already being closed is named once');
    const rel = t.pane.release('apps-pty50');
    assert(rel.ok && !t.pane.isOpen('apps-pty50'), 'off: main\'s release then removes it');
  }

  // ---- worktrees share one choice, so unticking in one closes its siblings' panes (Codex P2, 681ce33)
  {
    const main = path.join(projectsRoot, 'shared');
    const sibling = path.join(projectsRoot, 'shared-wt');
    execFileSync('git', ['init', '-q', main]);
    execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--allow-empty', '-m', 'init']);
    execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '-b', 'wt', sibling]);
    const t = make();
    t.state.selected = main;
    t.click();
    assert((await t.pane.saveChoice({ repo: main, apps: ['google-drive'], driveFolderLink: FOLDER })).ok, 'worktrees: Drive is ticked in the main worktree');
    t.state.selected = sibling;
    const b = await t.pane.prepare({ repo: sibling, cols: 80, rows: 24 }, 'apps-pty55');
    assert(b.ok, 'worktrees: the sibling worktree reads the same choice and opens a pane with Drive');
    const seen = await t.pane.getChoice(main);
    assert(seen.ok && seen.paneOpen === true, 'worktrees: getChoice on the main worktree sees the sibling\'s open pane');
    t.state.selected = main;
    t.tick(GESTURE_MS + 1); t.click();
    const off = await t.pane.saveChoice({ repo: main, apps: [], driveFolderLink: '' });
    assert(off.ok && JSON.stringify(off.closePanes) === JSON.stringify(['apps-pty55']), 'worktrees: unticking Drive in the main worktree names the sibling worktree\'s pane to close');
    assert(t.pane.release('apps-pty55').ok, 'worktrees: main\'s release then removes it');

    let letGo; let reached;
    const atSave = new Promise((r) => { reached = r; });
    const gate = new Promise((r) => { letGo = r; });
    const slow = { ...profiles, saveProfile: async (a) => { reached(); await gate; return profiles.saveProfile(a); } };
    const s2 = make({ profiles: slow });
    s2.state.selected = main;
    s2.click();
    const saving = s2.pane.saveChoice({ repo: main, apps: [], driveFolderLink: '' });
    await atSave;
    s2.state.selected = sibling;
    const res = await s2.pane.prepare({ repo: sibling, cols: 80, rows: 24 }, 'apps-pty56');
    assert(!res.ok && /changed while the apps pane was starting/.test(res.error), 'worktrees: a sibling\'s pane that starts while the main worktree saves refuses');
    letGo();
    assert((await saving).ok, 'worktrees: the running save itself completes');

    const broken = make({ profiles: { ...profiles, getProjectDir: () => { throw new Error('git failed'); } } });
    broken.click();
    const noKey = await broken.pane.saveChoice({ repo, apps: [], driveFolderLink: '' });
    assert(!noKey.ok && /which repository/.test(noKey.error), 'worktrees: a save whose repository git can\'t name refuses, in one plain sentence');
    const noKeyOpen = await broken.pane.prepare(req(), 'apps-pty57');
    assert(!noKeyOpen.ok && /which repository/.test(noKeyOpen.error), 'worktrees: so does a pane');
  }

  // ---- a pane still starting when its app is unticked (final security check on 5f6e0658) --------
  {
    let letGo; let reached;
    const atVersion = new Promise((r) => { reached = r; });
    const gate = new Promise((r) => { letGo = r; });
    const t = make({ readClaudeVersion: async () => { reached(); await gate; return '2.1.357 (Claude Code)'; } });
    t.click();
    await t.pane.saveChoice({ repo, apps: ['google-drive'], driveFolderLink: FOLDER });
    const starting = t.pane.prepare(req(), 'apps-pty60');
    await atVersion; // the pane has read the choice with Drive and waits on `claude --version`
    t.tick(GESTURE_MS + 1); t.click();
    const off = await t.pane.saveChoice({ repo, apps: [], driveFolderLink: '' });
    assert(off.ok && off.closePanes.length === 0, 'starting: the save cannot see a pane not yet open');
    letGo();
    const res = await starting;
    assert(!res.ok && /changed while the apps pane was starting/.test(res.error), 'starting: a pane whose app was unticked while it started refuses, in one plain sentence');
    assert(!t.pane.isOpen('apps-pty60'), 'starting: the refused pane is not open');
    assert(fs.readdirSync(t.pane.dirs.liveDir).length === 0 && fs.readdirSync(t.pane.dirs.roomsDir).length === 0, 'starting: the refused pane leaves no list or folder');
  }
  {
    let letGo; let reached;
    const atSave = new Promise((r) => { reached = r; });
    const gate = new Promise((r) => { letGo = r; });
    const slow = { ...profiles, saveProfile: async (a) => { reached(); await gate; return profiles.saveProfile(a); } };
    const t = make({ profiles: slow });
    t.click();
    const saving = t.pane.saveChoice({ repo, apps: [], driveFolderLink: '' });
    await atSave;
    const res = await t.pane.prepare(req(), 'apps-pty61');
    assert(!res.ok && /changed while the apps pane was starting/.test(res.error), 'starting: a pane that starts while a save is still running refuses');
    letGo();
    assert((await saving).ok, 'starting: the running save itself completes');
  }
  {
    const t = make();
    t.click();
    await t.pane.saveChoice({ repo, apps: ['google-drive'], driveFolderLink: FOLDER });
    const a = await t.pane.prepare(req(), 'apps-pty62');
    assert(a.ok, 'starting: a pane opens when no save crosses its start');
    const seen = await t.pane.getChoice(repo);
    assert(seen.ok && seen.paneOpen === true, 'getChoice: says an apps pane of the project is open in main (a reloaded window has lost its tile)');
    const elsewhere = await t.pane.getChoice(other);
    assert(elsewhere.ok && elsewhere.paneOpen === false, 'getChoice: another project has no open apps pane');
    t.pane.release('apps-pty62');
    assert((await t.pane.getChoice(repo)).paneOpen === false, 'getChoice: after the release, no apps pane is open');
  }

  // ---- start-up and quit: nothing is remembered as on -------------------------------------------
  {
    const t = make();
    t.click();
    await t.pane.saveChoice({ repo, apps: ['google-drive'], driveFolderLink: FOLDER });
    const r = await t.pane.prepare(req(), 'apps-pty20');
    assert(r.ok, 'stale: a pane opens');
    const t2 = make();
    const c = t2.pane.clearLive();
    assert(c.ok && !fs.existsSync(path.join(userData, 'connected-apps', 'live')) && !fs.existsSync(path.join(userData, 'connected-apps', 'rooms')),
      'stale: start-up removes every list and folder a crash left');
  }

  // ---- main.js wiring (static: main.js runs only inside Electron) --------------------------------
  {
    const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
    const fields = /const PTY_LAUNCH_FIELDS = new Set\(\[([\s\S]*?)\]\)/.exec(main);
    assert(fields && !/apps/i.test(fields[1]), 'wiring: pty-start knows no apps field, so a dispatch, the Composer or a runner can\'t ask it for one');
    const at = main.indexOf("handleTrustedIpc('apps-pane-open', async (id, req) => {");
    const end = main.indexOf('\n});', at);
    const h = main.slice(at, end);
    assert(at !== -1, 'wiring: apps-pane-open goes through the trusted-sender gate (another window is refused)');
    const gestureAt = h.indexOf("takeGesture('open')");
    assert(gestureAt !== -1 && gestureAt < h.indexOf('await') && gestureAt < h.indexOf('pendingPaneIds'), 'wiring: the click is checked first, before any wait');
    assert(/prepare\(req, key\)/.test(h) && !/req\.apps|req\.driveFolder|req\.settings|req\.tools/.test(h), 'wiring: the window sends the repository and a size; main reads the choice itself');
    assert(/pty\.spawn\(prepared\.exe, prepared\.args, \{[^}]*cwd: prepared\.cwd, env \}\)/.test(h) && !/powershell/i.test(h), 'wiring: Claude Code starts directly, with no shell');
    assert(/buildPtyEnv\(\{ baseEnv: process\.env, fencedRole: false, videoScout: false, paneStatusEnv: \{\}, appsPane: true \}\)/.test(h), 'wiring: the apps pane environment (Tier 1, no token)');
    const exitFn = main.slice(main.indexOf('function onAppsPaneExit(id, p) {'), main.indexOf("handleTrustedIpc('apps-choice-get'"));
    assert(/child\.onExit\(\(\) => onAppsPaneExit\(id, child\)\);/.test(h) && exitFn.indexOf('releaseAppsPane(id, true);') !== -1
      && exitFn.indexOf('releaseAppsPane(id, true);') < exitFn.indexOf('if (ptys.get(id) !== p) return;'), 'wiring: an exit, however it happens, removes the apps');
    const retire = main.slice(main.indexOf('function retirePtyPane('), main.indexOf("ipcMain.on('pty-kill'"));
    assert(retire.indexOf('releaseAppsPane(id);') !== -1 && retire.indexOf('releaseAppsPane(id);') < retire.indexOf('processTree.killTree'), 'wiring: closing the pane removes its list before the kill');
    assert(/win\.webContents\.on\('input-event', \(_event, input\) => \{ appsPaneController\(\)\.noteInput\(input\); \}\);/.test(main), 'wiring: only real input in Mako\'s own window counts as a click');
    assert(/handleTrustedIpc\('apps-choice-save', async \(req\) => \{\n  if \(!appsProfileHeld\(\)\) return \{ ok: false, error: [^\n]*\};\n  const res = await appsPaneController\(\)\.saveChoice\(req\);/.test(main), 'wiring: a save is gated the same way, and refused without the profile lock before the controller runs');
    // Off means off (Mako main's test, 2026-12-23): main itself closes the panes a save names, list first.
    const closeFn = main.slice(main.indexOf('function closeAppsPanesFromMain(keys) {'), main.indexOf("handleTrustedIpc('apps-choice-save'"));
    assert(closeFn.indexOf('releaseAppsPane(id);') !== -1 && closeFn.indexOf('releaseAppsPane(id);') < closeFn.indexOf('processTree.killTree(p.pid'),
      'wiring: an unticked app closes its open pane in main, the list before the kill');
    assert(/closedPanes: closeAppsPanesFromMain\(/.test(main), 'wiring: the window is told which panes main closed');
    // Queue item 9: the profile lock is taken before start-up clears the apps' files, and a Mako
    // without it clears nothing, at start-up or on quit.
    const ready = main.slice(main.indexOf('app.whenReady().then(() => {'));
    // The first try is `firstLease` (Mako start-up fix (1) waits for a lock the old Mako still holds).
    const leaseAt = ready.indexOf('const firstLease = sessionMemoryMod.acquireProfileLease(');
    const clearAt = ready.indexOf('appsPaneController().clearLive()');
    assert(leaseAt !== -1 && clearAt !== -1 && leaseAt < clearAt && /if \(appsProfileHeld\(\)\) \{ const cleared = appsPaneController\(\)\.clearLive\(\);/.test(ready),
      'wiring: start-up takes the profile lock first and clears the apps\' files only while it holds it');
    assert(/\n  else if \(leaseKnownAtStart\) noteCredential\(`apps pane: \$\{appsProfileBusy\(\)\} The connected apps' files were left as they are\.`\);/.test(ready),
      'wiring: start-up without the profile lock says why in main-error');
    // While the lock is still being waited for, the clear runs once the wait ends, by the holder only.
    const waitThen = ready.slice(ready.indexOf('.then((lease) => {'), ready.indexOf('.finally(() => { sessionMemoryLeaseWait = null; });'));
    assert(/if \(appsProfileHeld\(\)\) \{ const cleared = appsPaneController\(\)\.clearLive\(\);/.test(waitThen)
      && /\n        else sessionStartupNotice\(`apps pane: \$\{appsProfileBusy\(\)\} The connected apps' files were left as they are\.`\);/.test(waitThen)
      && waitThen.indexOf('sessionMemoryLease = lease;') < waitThen.indexOf('clearLive()'),
      'wiring: after a lock wait, the apps\' files are cleared only once the lock is known, and only while it is held');
    // Run 1 MEDIUM (pr-test-analyzer): the owner's work runs inside the wait's handler, after the lease
    // is set, and a throw there is caught before the wait settles, so the Resume offer still answers.
    const setAt = waitThen.indexOf('sessionMemoryLease = lease;');
    const ownerAt = waitThen.indexOf('startSessionMemoryOwner();');
    assert(setAt !== -1 && ownerAt > setAt && ownerAt < waitThen.indexOf('clearLive()'),
      'wiring: after a lock wait, the crash recovery runs once the lease is set, before the apps\' clean-up');
    // Run 1 MEDIUM (pr-reviewer): the Composer pane, which needs the event log the owner opens, is
    // held back at start-up during a wait and started by the wait, after the owner's work.
    assert(waitThen.indexOf('composerPane.start();') > ownerAt && /\n  if \(!sessionMemoryLeaseWait\) composerPane\.start\(\);\n\}\);/.test(ready)
      && (main.match(/composerPane\.start\(\);/g) || []).length === 2,
      'wiring: after a lock wait, the Composer pane starts once its event log is open, not before');
    const tail = ready.slice(ready.indexOf('.then((lease) => {'), ready.indexOf('.finally(() => { sessionMemoryLeaseWait = null; });'));
    assert(/\n      \.catch\(\(error\) => \{\n        sessionStartupNotice\(/.test(tail.slice(tail.lastIndexOf('return lease;'))),
      'wiring: a throw after the lock wait is said in main-error and still settles the wait');
    const busyFn = main.slice(main.indexOf('function appsProfileBusy() {'), main.indexOf('function appsProfileHeld()'));
    assert(/'session-memory-profile-waiting'\) \{\n    return 'Mako is still waiting for the Mako that was just closed/.test(busyFn),
      'wiring: during the lock wait, apps are refused with "still waiting", not "another Mako is open"');
    assert((main.match(/acquireProfileLease\(/g) || []).length === 1, 'wiring: the profile lock is taken once');
    const quit = main.slice(main.indexOf("app.on('before-quit', () => {\n  if (!appsProfileHeld()) return;"));
    assert(quit.length > 0 && quit.indexOf('if (!appsProfileHeld()) return;') < quit.indexOf('clearLive()'), 'wiring: quitting without the profile lock clears nothing');
    assert(/try \{ connectorGuardSource = fs\.readFileSync\(CONNECTOR_GUARD\); \}/.test(main) && /'hooks', 'connector-guard\.js'/.test(main), 'wiring: the guard is read once at start-up from scripts/hooks');
    assert(fs.existsSync(path.join(__dirname, '..', 'scripts', 'hooks', 'connector-guard.js')), 'wiring: S99\'s guard script is present');
    const rend = fs.readFileSync(path.join(__dirname, 'renderer', 'app.js'), 'utf8');
    assert(/if \(!appsPane && window\.ccAuthorityChoice\.routeLaunch\(opts, state\.authority\) === 'cloud'\)/.test(rend)
      && /S96's apps pane has no authority level either and starts locally at every level, Maximum/.test(fs.readFileSync(path.join(__dirname, 'authority-level.js'), 'utf8')),
      'authority: the apps pane starts locally at every level, Maximum included, and authority-level.js says so (PR #750 decision)');
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  process.stdout.write(`\napps-pane: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  failed += 1;
  process.stderr.write(`  ✗ FAIL: threw ${e && e.stack}\n`);
  process.stdout.write(`\napps-pane: ${passed} passed, ${failed} failed\n`);
  process.exit(1);
});
