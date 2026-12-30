'use strict';
// Run: node app/e2e/brain-map.js [--only look|views|files|restart|edges|tab|big] [--artifacts <dir>] [--keep]
//
// S98: the brain map in the real Mako. It starts the dev copy in a fresh `mako-e2e-*` profile
// through cut-checks.js's harness, with made-up projects on disk, draws the map in Mako's own window
// and works it with a real mouse and keyboard, as Blue would. Mako's own main process answers every
// call, behind its own sender gate; only the folder window's answer is given by the test.
//
// It takes over the approved trial's own checks (its check.mjs) wherever they still apply, and adds
// Mako's: which files are listed, what is refused, and that nothing is lost by a restart. With
// --artifacts it writes the pictures map-1 to map-7. Every name in them is made up.
//
// Seven parts, each with its own Mako and its own folders, so app/brain-map-app.test.js runs each on
// its own, in turn on Windows and two at a time elsewhere: `look` (flying around by mouse), `views` (wheel, Find, tasks, the shark switch), `files`
// (what is listed, what is refused, new files, a folder with an odd name), `restart` (add, drop,
// undo, move, swap, rename, a restart, a lost folder found again, damaged settings) and `edges` (a box
// that hides, resizes or closes, the pace, lost graphics, a drawing error, a save that fails, all places taken). They draw the map in a small box away from the window's corner, as the
// brain tab will; with --artifacts, the first two fill the window for their pictures.
//
// The five draw the map in a box of their own (import mountBrainMap and give it one). A sixth, `tab`,
// is where Blue finds it: the click on the shark in the brain tab, the way back out, a live pane's
// ring, and the frames a second the machine draws (brain-map-open.js). A seventh, `big`, is the map at
// its largest: eight projects, each past the 3,000-file cap (row S98's "Part 2 tests").

const fs = require('fs');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const STEP_MS = 30000;
const TASKS = [['Fix login page', 'needs you', '#ff5b5b', 'lighthouse/app'], ['Update the plan', 'working', '#ffb340', 'lighthouse/docs'], ['New website text', 'done', '#4fe08a', 'paper-boat/pages']];
const SECRET = 'made-up-secret-0001';

function writeFiles(root, files, at) {
  for (const [rel, text] of Object.entries(files)) {
    const f = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
    if (at) fs.utimesSync(f, at, at);
  }
}
const write = (root, files) => writeFiles(root, files);
const many = (dir, n, ext, word) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${dir}/${word}-${String(i + 1).padStart(2, '0')}.${ext}`, `${word} ${i + 1}\n`]));

// Made-up projects: a git project with agents, folders and things the map must leave out; a second
// git project; a vault; a folder that is neither.
function makeProjects(at, git) {
  // All written at one moment: the map lists the newest first, so a second that passed while they were
  // written would put some files above others and push the one a test clicks out of a small window.
  const made = Math.floor(Date.now() / 1000), write = (root, files) => writeFiles(root, files, made);
  const light = path.join(at, 'lighthouse');
  write(light, {
    'README.md': '# Lighthouse\n\nA made-up project for a test.\n',
    'app/run-me.js': `require('fs').writeFileSync(require('path').join(__dirname, 'IT-RAN'), 'x');\n// ${'keep the lamp lit. '.repeat(20)}\n`,
    'app/lamp.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]),
    'app/long.txt': 'a line of a long file\n'.repeat(20000),
    'app/config/.env': `KEY=${SECRET}\n`,
    'app/node_modules/thing/index.js': 'tracked by mistake\n',
    '.gitignore': 'ignored.txt\n',
    'ignored.txt': 'ignored\n',
    '.claude/agents/keeper.md': '# Keeper\n', '.claude/agents/painter.md': '# Painter\n', '.claude/agents/night-watch.md': '# Night watch\n', '.claude/agents/README.md': 'not an agent\n',
    ...many('app/lamp', 14, 'js', 'beam'), ...many('app/stairs', 11, 'js', 'step'), ...many('app', 12, 'js', 'part'),
    ...many('docs', 16, 'md', 'page'), ...many('docs/plans', 10, 'md', 'plan'), ...many('scripts', 6, 'ps1', 'job'), ...many('tests', 22, 'js', 'check'), ...many('assets', 8, 'svg', 'shape'),
  });
  const outside = path.join(at, 'outside');
  write(outside, { 'private.txt': SECRET });
  const boat = path.join(at, 'paper-boat');
  write(boat, { 'README.md': '# Paper boat\n', '.claude/agents/sailor.md': '# Sailor\n', ...many('pages', 13, 'html', 'page'), ...many('pictures', 9, 'svg', 'fold'), ...many('words', 12, 'md', 'draft') });
  for (const repo of [light, boat]) {
    git(['init', '-q', '-b', 'main'], repo);
    git(['add', '-A', '-f', ...(repo === light ? ['--', ':!ignored.txt'] : [])], repo);
    git(['commit', '-q', '-m', 'made up'], repo);
  }
  write(light, { 'untracked.txt': 'not tracked\n' });
  const vault = path.join(at, 'garden');
  write(vault, { '.obsidian/app.json': '{}', 'Hello.md': '# Garden\n', 'photo.jpg': 'not a note', ...many('Roses', 18, 'md', 'rose'), ...many('Herbs', 12, 'md', 'herb'), ...many('Tools', 9, 'md', 'tool') });
  const plain = path.join(at, 'just-a-folder');
  write(plain, { 'a.txt': 'a' });
  const empty = path.join(at, 'blank-page');
  fs.mkdirSync(empty);
  git(['init', '-q', '-b', 'main'], empty);
  return { light, boat, vault, plain, empty, outside };
}

// Opens the map over Mako's window, as `window.brain`. box: where in the window, or all of it.
async function openMap(m, { tasks = [], box = null } = {}) {
  await m.page.evaluate(async ([list, at]) => {
    if (window.brain) window.brain.dispose();
    document.getElementById('e2eMap')?.remove();
    const host = Object.assign(document.createElement('div'), { id: 'e2eMap' });
    // Never past the window's edge: GitHub's Windows machine has a small screen, and a button outside
    // the window can't be clicked. (The box starts 130 from the left and 70 from the top.)
    Object.assign(host.style, { position: 'fixed', zIndex: '99999' }, at ? { ...at, maxWidth: 'calc(100vw - 140px)', maxHeight: 'calc(100vh - 80px)' } : { inset: '0' });
    document.body.append(host);
    if (document.activeElement) document.activeElement.blur();
    const { mountBrainMap } = await import('./brain-map/map.js');
    window.brain = await mountBrainMap({ host, tasks: list, api: { data: window.cc.brainMapData, save: window.cc.brainMapSave, file: window.cc.brainMapFile, addFolder: window.cc.brainMapAddFolder, relink: window.cc.brainMapRelink } });
  }, [tasks, box]);
  // Asked by the clock, not by drawn frames: a window Windows calls hidden draws none, and the
  // failure must say so instead of blaming the picture.
  const state = () => m.page.evaluate(() => ({ ready: !!window.brain.page.body.dataset.ready, stop: window.brain.page.root.querySelector('#stop:not([hidden])')?.textContent || '', visible: document.visibilityState, fps: window.brain.page.body.dataset.fps || 'none yet' }));
  let now = await state();
  for (const end = Date.now() + STEP_MS; !now.ready && Date.now() < end; now = await state()) await new Promise((r) => setTimeout(r, 200));
  if (!now.ready || now.stop) throw new Error(`the map did not open: ${JSON.stringify(now)}`);
}
const BOX = { left: '130px', top: '70px', width: '760px', height: '500px' };

// What every part needs: the projects on disk, Mako, and hands and eyes for the map.
function kit(ctx) {
  const helpers = require('../helper-programs.js');
  const git = (args, cwd, input) => String(helpers.execFileSync(helpers.path('git'), ['-c', 'user.name=mako-e2e', '-c', 'user.email=mako-e2e@invalid', ...args], { cwd, encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })).trim();
  const at = makeProjects(fs.realpathSync.native(ctx.paths.projects), git);
  const k = { git, at, m: null, asked: [], stateFile: path.join(ctx.userData(), 'brain-map.json') };
  ctx.writeSettings({ projectsRoot: ctx.paths.projects, authority: 'medium' });
  k.launch = async () => {
    k.m = await ctx.launch({ tempDir: path.join(ctx.paths.root, 'tmp'), softwareGl: true });
    k.m.page.on('request', (q) => { if (!/^(file|data|blob|devtools):/.test(q.url())) k.asked.push(q.url()); });
  };
  // Puts the made-up projects on the map before Mako starts.
  k.seed = () => ctx.writeJson(k.stateFile, { version: 1,
    roots: [{ id: 'lighthouse', dir: at.light, kind: 'git' }, { id: 'paper-boat', dir: at.boat, kind: 'git' }, { id: 'garden', dir: at.vault, kind: 'vault' }, { id: 'blank-page', dir: at.empty, kind: 'git' }],
    slots: { head: { root: 'lighthouse' }, top: { root: 'paper-boat' }, heart: { root: 'garden' }, fin: { name: 'Summer trip' }, tail: { root: 'blank-page' } },
    places: {}, names: { lighthouse: 'Lighthouse', 'paper-boat': 'Paper boat', garden: 'Garden notes', 'blank-page': 'Blank page' } });
  k.open = (o) => openMap(k.m, o);
  k.pause = (ms) => new Promise((r) => setTimeout(r, ms));
  k.page = (fn, arg) => k.m.page.evaluate(fn, arg);
  k.all = (sel) => k.page((s) => [...window.brain.page.root.querySelectorAll(s)].filter((n) => n.getClientRects().length).map((n) => n.textContent), sel);
  k.trail = async () => (await k.all('#trail button')).join(' > ');
  k.toast = async () => (await k.all('#toast')).join('');
  k.until = (fn, arg, what) => k.m.waitFor(fn, arg === undefined ? null : arg, what, STEP_MS).then(() => true, () => false);
  k.inWindow = async ([x, y], what) => {
    const [w, h] = await k.page(() => [innerWidth, innerHeight]);
    if (x < 0 || y < 0 || x >= w || y >= h) throw new Error(`${what} is outside the window: at ${Math.round(x)}, ${Math.round(y)} of ${w} by ${h}`);
  };
  k.click = async (sel, text) => {
    const p = await k.page(([s, t]) => { const n = [...window.brain.page.root.querySelectorAll(s)].find((x) => x.getClientRects().length && (!t || x.textContent === t)); if (!n) return null; const r = n.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, [sel, text || '']);
    if (!p) throw new Error(`nothing to click: ${sel} ${text || ''}`);
    await k.inWindow(p, `${sel} ${text || ''}`); await k.m.page.mouse.click(...p); await k.pause(250);
  };
  // The camera has settled. A flight takes many frames and a software-drawn window makes few a second,
  // so only the first flight is watched all the way (`fly`); the others are put at their end.
  k.settled = async (fly) => {
    if (!fly) await k.page(() => { const { cam, goal } = window.brain; cam.t.copy(goal.t); cam.d = goal.d; cam.yaw = goal.yaw; cam.pitch = goal.pitch; });
    await k.until(() => { const { cam, goal } = window.brain; return Math.abs(cam.d / goal.d - 1) < 0.02 && cam.t.distanceTo(goal.t) < 0.04; }, undefined, 'the camera to settle');
    await k.page(() => new Promise((done) => { let n = 0; const f = () => (++n > 3 ? done() : requestAnimationFrame(f)); requestAnimationFrame(f); }));
  };
  k.hit = async (id, button) => {
    const [x, y] = await k.page((i) => { const p = window.brain.page.box(), w = window.brain.where(window.brain.byId(i)); return [w[0] + p.left, w[1] + p.top]; }, id);
    const covered = await k.page(([a, b]) => { const n = window.brain.page.root.elementFromPoint(a, b); return n && n.tagName !== 'CANVAS' && !n.closest('.name') ? n.outerHTML.slice(0, 80) : ''; }, [x, y]);
    if (covered) throw new Error(`the star ${id} is behind ${covered}`);
    await k.inWindow([x, y], `the star ${id}`); await k.m.page.mouse.click(x, y, button ? { button } : {}); await k.pause(200);
  };
  k.pick = (dir) => k.m.app.evaluate(({ dialog }, d) => { dialog.showOpenDialog = async () => (d ? { canceled: false, filePaths: [d] } : { canceled: true, filePaths: [] }); }, dir);
  // The place menu after a name (S98, #848): the first button is the first free place, as the map chose before.
  k.place = async (title) => { await k.until(() => /^Where should/.test(window.brain.page.root.querySelector('#menu small')?.textContent || ''), undefined, 'the place menu'); await k.click('#menu button', title); };
  k.choose = async (dir) => { await k.pick(dir); await k.click('#add'); await k.click('#menu button', 'Choose a folder…'); };
  k.add = async (dir, name) => {
    await k.choose(dir);
    if (!(await k.until(() => !!window.brain.page.root.querySelector('#menu input'), undefined, 'the name box'))) throw new Error(`no name box: ${await k.toast()}`);
    if (name) await k.m.page.keyboard.type(name);
    await k.m.page.keyboard.press('Enter');
    await k.place();
    await k.until((n) => window.brain.stars.some((s) => s.kind === 'project' && s.name === n), name || path.basename(dir), 'the new star'); await k.pause(200);
  };
  k.shot = async (name) => { if (!ctx.opts.artifactsDir) return; fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true }); await k.m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, name), timeout: 20000 }); };
  k.file = (id) => k.page((i) => window.cc.brainMapFile(i), id);
  k.esc = async (n = 1) => { for (let i = 0; i < n; i++) { await k.m.page.keyboard.press('Escape'); await k.pause(150); } await k.settled(); };
  k.places = () => k.page(() => JSON.stringify(window.brain.stars.map((s) => [s.id, s.p])));
  k.count = () => k.page(() => window.brain.stars.length);
  k.quiet = () => {
    ctx.check('no request left this PC', k.asked.length === 0, k.asked.slice(0, 3).join(' '));
    ctx.check('no error in the page', k.m.pageErrors.length === 0, k.m.pageErrors.join(' | '));
  };
  return k;
}

async function look(ctx) {
  const k = kit(ctx), { page, trail, all } = k;
  k.seed(); await k.launch(); await k.open({ box: ctx.opts.artifactsDir ? null : { ...BOX, width: '1000px', height: '620px' } }); // the whole window only for the pictures
  ctx.check('it opens on the whole shark', (await trail()) === 'Shark' && await page(() => window.brain.outside && window.brain.sharkShown()), await trail());
  await page(() => { window.brain.still(); }); await k.settled(); await k.pause(3000); await k.shot('map-1-shark.png');
  ctx.check('project names stand on the first view', (await all('.name.show.project')).length === 5, (await all('.name.show.project')).join(' | '));
  await k.hit('slot:head'); await k.settled(true);
  ctx.check('a click on a bright star flies to it, and the shark is gone', (await trail()) === 'Shark > Nebula > Lighthouse' && !(await page(() => window.brain.sharkShown())), await trail());
  await k.shot('map-3-project.png');
  await k.hit('lighthouse/docs'); await k.settled();
  ctx.check('a click on a folder flies into it', (await trail()) === 'Shark > Nebula > Lighthouse > docs', await trail());
  await k.click('.row.file span', 'page-03.md'); await k.until(() => /page 3/.test(window.brain.page.root.querySelector('#file pre')?.textContent || ''), undefined, 'the file');
  ctx.check('a file opens as plain text, to read only', await page(() => { const f = window.brain.page.root.querySelector('#file'); return f.querySelector('pre').children.length === 0 && !f.querySelector('textarea, input, [contenteditable]') && /Read only/.test(f.textContent) && /Lighthouse\/docs\/page-03\.md/.test(f.textContent); }));
  await k.shot('map-4-file.png');
  await k.esc(4);
  ctx.check('Esc goes back out to the shark', (await trail()) === 'Shark', await trail());
  const body = await page(() => { const b = window.brain, p = b.page.box(); for (let y = 0.45; y < 0.6; y += 0.02) for (let x = 0.4; x < 0.6; x += 0.01) { const X = p.width * x, Y = p.height * y; if (b.hitBody(X, Y) && !b.boxes().some(([q]) => X > q[0] && X < q[2] && Y > q[1] && Y < q[3]) && b.stars.every((s) => s.kind !== 'project' || Math.hypot(b.where(s)[0] - X, b.where(s)[1] - Y) > 45)) return [X + p.left, Y + p.top]; } return null; });
  if (body) await k.m.page.mouse.click(...body); await k.settled();
  ctx.check('a click on the shark\'s body goes into the nebula', !!body && (await trail()) === 'Shark > Nebula' && !(await page(() => window.brain.sharkShown())), await trail());
  await k.shot('map-2-nebula.png');
  k.quiet(); await k.m.close();
}

async function views(ctx) {
  const k = kit(ctx), { page, all } = k;
  k.seed(); await k.launch(); await k.open({ tasks: TASKS, box: ctx.opts.artifactsDir ? null : BOX });
  await k.m.page.mouse.move(520, 300); for (let i = 0; i < 6 && await page(() => window.brain.outside); i++) { await k.m.page.mouse.wheel(0, -200); await k.pause(150); }
  ctx.check('the wheel goes in', !(await page(() => window.brain.outside)));
  for (let i = 0; i < 12 && !(await page(() => window.brain.outside)); i++) { await k.m.page.mouse.wheel(0, 200); await k.pause(150); }
  ctx.check('and comes back out', await page(() => window.brain.outside));
  await k.m.page.keyboard.press('/'); await k.m.page.keyboard.type('night'); await k.m.page.keyboard.press('Enter'); await k.until(() => /Night watch/.test(window.brain.page.root.querySelector('#file pre')?.textContent || ''), undefined, 'the agent');
  ctx.check('Find reaches an agent', (await all('#file h2')).join() === 'night-watch', (await all('#file h2')).join());
  await k.esc(4);
  ctx.check('a key typed in one of Mako\'s own boxes is not the map\'s', await page(() => { const b = document.createElement('textarea'); document.body.append(b); b.focus(); const e = new KeyboardEvent('keydown', { key: '/', cancelable: true, bubbles: true }); b.dispatchEvent(e); const free = !e.defaultPrevented && document.activeElement === b; b.remove(); return free; }));
  ctx.check('no task shows until asked', (await all('.task')).length === 0);
  await k.click('#view'); await k.click('#tasks'); await k.pause(300);
  ctx.check('tasks show when asked, at their own stars', (await all('.task')).length === 3, (await all('.task')).join());
  await k.esc(); await k.shot('map-6-tasks.png');
  await k.click('#view'); await k.click('#shark'); await k.settled(); await k.until(() => !window.brain.sharkShown(), undefined, 'the shark to fade');
  ctx.check('the shark switch takes the whole shark away and leaves the stars', !(await page(() => window.brain.sharkShown())) && (await k.count()) > 150);
  await k.esc(); await k.shot('map-7-no-shark.png');
  ctx.check('the photo credit is on the page', (await all('#credit')).join() === 'Nebula photo: ESO/G. Beccari, CC BY 4.0. Stars removed, recoloured, with AI help.');
  k.quiet(); await k.m.close();
}

async function files(ctx) {
  const k = kit(ctx), { page, trail, all, at, git } = k;
  let linked = false;
  try { fs.symlinkSync(at.outside, path.join(at.light, 'app', 'lamp-link'), 'junction'); linked = true; } catch (e) { ctx.check('a folder link could be made for the test', false, oneLine(e)); }
  await k.launch(); await k.open({ box: BOX });
  // ---- a new map, and its projects
  ctx.check('a new map has no projects and says how to add one', (await k.count()) === 0 && /Press \+/.test(await k.toast()), await k.toast());
  await k.choose(null);
  ctx.check('closing the folder window adds nothing', (await k.count()) === 0);
  await k.pause(5600); // a toast goes after 5 seconds; the hint stays until there is a project (S98, #848)
  ctx.check('the hint to press + stays while the map has no project', /Press \+/.test(await k.toast()), await k.toast());
  await k.add(at.light, 'Lighthouse');
  ctx.check('and goes once there is one', !/Press \+/.test(await k.toast()), await k.toast());
  await k.add(at.boat, 'Paper boat'); await k.add(at.vault, 'Garden notes');
  await k.click('#add'); await k.click('#menu button', 'New empty project'); await k.m.page.keyboard.type('<b>Trip</b>'); await k.m.page.keyboard.press('Enter'); await k.place(); await k.pause(300);
  await k.add(at.empty);
  // Blue, 2026-12-23 (Q40): any folder is a project. A plain folder shows its names, and its files don't open.
  await k.add(at.plain, 'Plain folder');
  const plainStars = await page(() => window.brain.stars.filter((s) => s.root === 'just-a-folder' && s.kind === 'file').map((s) => s.id));
  ctx.check('a folder that is no git project and no vault joins the map, its files as stars', plainStars.length >= 1 && !(await page(() => window.brain.byId('slot:low')?.error)), JSON.stringify(plainStars).slice(0, 200));
  const plainOpen = await k.file(plainStars[0] || 'just-a-folder/none');
  ctx.check('and its file says why it does not open', plainOpen.ok === false && /plain folder/.test(plainOpen.error), JSON.stringify(plainOpen));
  await k.hit('slot:low', 'right'); await k.click('#menu button', 'Take off the map'); await k.pause(400);
  const names = (await page(() => window.brain.stars.filter((s) => s.kind === 'project').map((s) => s.name))).join(', '); // the plain folder is off again
  ctx.check('the projects are on the map, and a name is plain text', names === 'Lighthouse, Paper boat, Garden notes, <b>Trip</b>, blank-page', names);
  ctx.check('a project with nothing in it is white, a linked empty one too', await page(() => ['slot:fin', 'slot:tail'].every((id) => { const s = window.brain.byId(id); return s.empty && !s.error && s.tint === '#ffffff'; }) && window.brain.byId('slot:head').tint !== '#ffffff'));
  { // a project that has a folder with nothing in it is not asked for a folder (S98, #848)
    await page(() => { window.wasOut = window.brain.outside; window.brain.go(window.brain.byId('slot:tail')); });
    const said = (await all('#file')).join(); await page(() => window.brain.go(window.wasOut ? 'shark' : null)); await k.settled();
    ctx.check('a linked project with no files says so, and does not ask for a folder', /Its folder has no files the map shows yet/.test(said) && !/link a folder/i.test(said), said);
  }
  const kinds = await page(() => { const c = {}; for (const s of window.brain.stars) c[s.kind] = (c[s.kind] || 0) + 1; return c; });
  ctx.check('agents, folders and files are stars', kinds.agent === 4 && kinds.folder >= 12 && kinds.file > 150, JSON.stringify(kinds));
  // ---- which files are listed
  const ids = await page(() => window.brain.stars.filter((s) => s.kind === 'file' || s.kind === 'agent').map((s) => s.id));
  const wrong = ids.filter((i) => /untracked|ignored|node_modules|lamp-link|private|photo|obsidian/.test(i));
  ctx.check('git\'s tracked files and the vault\'s notes are listed', ['lighthouse/app/run-me.js', 'paper-boat/README.md', 'garden/Roses/rose-01.md'].every((i) => ids.includes(i)));
  ctx.check('untracked and ignored files, node_modules, links and a vault\'s other files are not', wrong.length === 0, wrong.join(' '));
  // ---- the reader's limits
  const js = await k.file('lighthouse/app/run-me.js');
  ctx.check('a script is shown as text and never run', js.ok && /writeFileSync/.test(js.text) && !fs.existsSync(path.join(at.light, 'app', 'IT-RAN')));
  const refused = async (label, id, re) => { const r = await k.file(id); ctx.check(label, r.ok === false && re.test(r.error) && !JSON.stringify(r).includes(SECRET), JSON.stringify(r).slice(0, 200)); };
  await refused('refuses an untracked file', 'lighthouse/untracked.txt', /not on the map/);
  await refused('refuses a path that climbs out', 'lighthouse/../outside/private.txt', /not on the map/);
  await refused('refuses a whole path', path.join(at.outside, 'private.txt'), /not on the map/);
  await refused('refuses a file whose name says it holds a key', 'lighthouse/app/config/.env', /key or a password/);
  await refused('refuses a file that is not text', 'lighthouse/app/lamp.png', /not a text file/);
  const long = await k.file('lighthouse/app/long.txt');
  ctx.check('shows only the first part of a long file, and says so', long.ok && long.text.length < 310 * 1024 && /Only the first part is shown/.test(long.text));
  if (linked) { // the tracked file stays listed while its folder turns into a link to somewhere else
    const lamp = path.join(at.light, 'app', 'lamp');
    write(at.outside, { 'beam-01.js': SECRET });
    fs.renameSync(lamp, `${lamp}-moved`); fs.symlinkSync(at.outside, lamp, 'junction');
    await refused('refuses a file reached through a folder link', 'lighthouse/app/lamp/beam-01.js', /link to another place/);
    fs.unlinkSync(lamp); fs.renameSync(`${lamp}-moved`, lamp);
  }
  const bad = await page(async () => [await window.cc.brainMapSave({ slots: { head: { root: 'C:/Windows' } }, places: {}, names: {} }), await window.cc.brainMapSave({ slots: 1 }), await window.cc.brainMapSave(null)]);
  ctx.check('refuses a save that names a folder nobody chose, or a broken one', bad.every((r) => r.ok === false), JSON.stringify(bad));
  const sent = await page(async () => JSON.stringify(await window.cc.brainMapData()));
  ctx.check('the page is never given a folder\'s path', !sent.includes(JSON.stringify(at.light).slice(1, -1)) && JSON.parse(fs.readFileSync(k.stateFile, 'utf8')).roots.length === 5); // the plain folder stays chosen after it is taken off
  // ---- the list stays fresh, with nobody pressing anything
  await k.hit('slot:head'); await k.settled();
  write(at.light, { 'docs/brand-new.md': 'new\n' }); git(['add', 'docs/brand-new.md'], at.light);
  write(at.empty, { 'first.md': 'first\n' }); git(['add', 'first.md'], at.empty); // no folder: its name tag must still be made again
  const seen = await k.m.waitFor(() => !!window.brain.byId('lighthouse/docs/brand-new.md'), null, 'the new file', 75000).then(() => true, () => false);
  ctx.check('a file added while Mako runs becomes a star by itself, and you stay where you are', seen && (await trail()) === 'Shark > Nebula > Lighthouse' && /Lighthouse/.test((await all('#file h2')).join()), await trail());
  await k.until(() => window.brain.byId('slot:tail')?.empty === false, undefined, 'the first file'); await k.esc(2); await k.pause(500);
  const tag = (await all('.name.show.project')).filter((t) => /blank-page/.test(t)).join();
  ctx.check('an empty project that gets its first file no longer says it has nothing', tag === 'blank-page', tag);
  // ---- a folder named like a word JavaScript keeps for itself, added, then linked at another place
  const odd = path.join(path.dirname(at.light), 'constructor');
  write(odd, { '.claude/agents/mason.md': '# Mason\n', ...many('bricks', 9, 'md', 'brick') });
  git(['init', '-q', '-b', 'main'], odd); git(['add', '-A'], odd);
  await k.add(odd); const small = () => page(() => window.brain.stars.filter((s) => s.root === 'constructor' && (s.kind === 'folder' || s.kind === 'agent')).map((s) => [s.id, s.p]));
  await k.until(() => !!window.brain.byId('slot:low')?.kids.length, undefined, 'its stars'); const first = await small();
  ctx.check('a folder named "constructor" joins the map under its own name', first.length >= 2 && await page(() => window.brain.byId('slot:low').name === 'constructor'), JSON.stringify(first));
  await k.hit('slot:low', 'right'); await k.click('#menu button', 'Take off the map'); await k.pause(500);
  await k.hit('slot:fin', 'right'); await k.click('#menu button', 'Link a folder'); await k.click('#menu button', 'constructor'); await k.until(() => !!window.brain.byId('slot:fin')?.kids.length, undefined, 'the linked folder');
  ctx.check('and linked to a project at another place, its small stars come along', await page(async (old) => { const { SLOTS } = await import('./brain-map/data.js'), a = SLOTS.find((q) => q.key === 'low').at, b = SLOTS.find((q) => q.key === 'fin').at; return old.every(([id, p]) => { const s = window.brain.byId(id); return s && s.p.every((v, i) => Math.abs(v - (p[i] + b[i] - a[i])) < 1e-3); }); }, first), JSON.stringify([first, await small()]));
  k.quiet(); await k.m.close();
}

async function restart(ctx) {
  const k = kit(ctx), { page, all, at, git } = k;
  k.seed(); await k.launch(); await k.open({ box: BOX }); await k.settled();
  ctx.check('no Drop button stands on the page', !(await all('button')).some((t) => /drop|take off/i.test(t)));
  const n0 = await k.count(), before = await k.places();
  await k.hit('slot:head', 'right'); await k.shot('map-5-menu.png'); await k.click('#menu button', 'Take off the map'); await k.pause(500);
  const n1 = await k.count();
  ctx.check('a dropped project\'s files can no longer be read', (await k.file('lighthouse/README.md')).ok === false);
  await k.click('#toast button', 'Undo'); await k.until((n) => window.brain.stars.length === n, n0, 'the project to come back');
  ctx.check('Undo brings it back to the same places', n1 < n0 && (await k.places()) === before, `${n0}, ${n1}, ${await k.count()}`);
  const dirty = git(['status', '--porcelain'], at.light);
  ctx.check('dropping touched no file', dirty === '?? untracked.txt', dirty);
  await k.hit('slot:top', 'right'); await k.click('#menu button', 'Take off the map'); await k.pause(1000);
  const gone = await k.count();
  await k.m.close();
  // One project's folder goes away while Mako is closed.
  fs.renameSync(at.vault, `${at.vault}-away`);
  await k.launch(); await k.open({ box: BOX }); await k.settled();
  const same = (root) => page(([b, r]) => { const old = new Map(JSON.parse(b)); const mine = window.brain.stars.filter((s) => s.root === r); return mine.length > 30 && mine.every((s) => JSON.stringify(old.get(s.id)) === JSON.stringify(s.p)); }, [before, root]);
  ctx.check('after a restart the dropped project stays off and the others are in their places', !(await page(() => window.brain.byId('slot:top'))) && await same('lighthouse'), `${gone} before, ${await k.count()} after`);
  const lost = await page(() => { const s = window.brain.byId('slot:heart'); return { error: s.error, empty: s.empty, tint: s.tint }; });
  ctx.check('a project that cannot be read says so at its star, and is never white and empty', /not there/.test(lost.error) && !lost.empty && lost.tint !== '#ffffff' && (await all('.name.show.project')).some((t) => /Garden notesCannot be read/.test(t)), JSON.stringify([lost, await all('.name.show.project')]));
  await k.hit('slot:heart'); await k.settled();
  ctx.check('and gives the reason in its list', /could not read this project: its folder is not there/.test((await all('#file')).join()), (await all('#file')).join());
  await k.esc();
  // "Find its folder again": same id, name and places (S98, #848)
  await k.pick(at.light); await k.hit('slot:heart', 'right'); await k.click('#menu button', 'Find its folder again'); await k.pause(600);
  ctx.check('a folder already on the map is refused as the new folder', /on the map already/.test(await k.toast()), await k.toast());
  await k.pick(`${at.vault}-away`); await k.hit('slot:heart', 'right'); await k.click('#menu button', 'Find its folder again');
  const found = await k.until(() => { const s = window.brain.byId('slot:heart'); return s && !s.error && s.kids.length > 0; }, undefined, 'the project to read its new folder');
  ctx.check('a moved folder is found again, under the same name', found && await page(() => window.brain.byId('slot:heart').name === 'Garden notes'), await k.toast());
  await k.click('#add'); await k.click('#menu button', 'Paper boat'); await k.place('Top fin'); await k.until(() => !!window.brain.byId('slot:top')?.kids.length, undefined, 'the project');
  ctx.check('adding it again gives the same places', await same('paper-boat'));
  // added again at another place, its small stars come along by the same offset
  const boat0 = await page(() => JSON.stringify(window.brain.stars.filter((s) => s.root === 'paper-boat' && (s.kind === 'folder' || s.kind === 'agent')).map((s) => [s.id, s.p])));
  await k.hit('slot:top', 'right'); await k.click('#menu button', 'Take off the map'); await k.pause(500);
  await k.click('#add'); await k.click('#menu button', 'Paper boat'); await k.place('Low tail'); await k.until(() => !!window.brain.byId('slot:low')?.kids.length, undefined, 'the project at its new place');
  ctx.check('a project added again at another place brings its small stars along', await page((b) => { const d = [-1.9 + 0.20, -1.15 - 0.60, 0.2 - 0.02]; const old = JSON.parse(b); return old.length > 0 && old.every(([id, p]) => { const s = window.brain.byId(id); return s && s.p.every((v, i) => Math.abs(v - (p[i] + d[i])) < 1e-3); }); }, boat0));
  // ---- move and swap: a project's small stars move with it by the same offset, and it holds after a restart
  const at0 = await page(() => JSON.stringify(window.brain.stars.filter((s) => s.root === 'lighthouse' && s.kind !== 'project' && s.kind !== 'file').map((s) => [s.id, s.p])));
  await k.hit('slot:head', 'right'); await k.click('#menu button', 'Move to…'); await k.click('#menu button', 'Tail (swap with Blank page)'); await k.pause(600);
  const moved = await page((b) => { const old = JSON.parse(b), d = [-2.08 - 0.98, 0.42 - 0.16, 0.02 - 0.2]; return window.brain.byId('slot:tail').root === 'lighthouse' && window.brain.byId('slot:head').root === 'blank-page' && old.every(([id, p]) => { const s = window.brain.byId(id); return s && s.p.every((v, i) => Math.abs(v - (p[i] + d[i])) < 1e-3); }); }, at0);
  ctx.check('Move to a taken place swaps the two projects, and the small stars move by the same offset', moved, await k.toast());
  const swapped = await k.places(); await k.pause(600); await k.m.close();
  await k.launch(); await k.open({ box: BOX }); await k.settled();
  ctx.check('after a restart both stay in their new places', (await k.places()) === swapped && await page(() => window.brain.byId('slot:tail').root === 'lighthouse'));
  await k.hit('slot:tail', 'right'); await k.click('#menu button', 'Rename'); await k.m.page.keyboard.press('Control+A'); await k.m.page.keyboard.type('Lamp house'); await k.m.page.keyboard.press('Enter'); await k.pause(600);
  ctx.check('Rename changes the project\'s name on the map', await page(() => window.brain.byId('slot:tail').name === 'Lamp house'));
  // ---- a folder picked in Windows' window joins the map even when its name box is closed; one off the map can be forgotten (S98, #848)
  await k.esc(3); await k.choose(at.plain);
  const box = await k.until(() => !!window.brain.page.root.querySelector('#menu input'), undefined, 'the name box'); await k.m.page.keyboard.press('Escape');
  const joined = box && await k.until(() => window.brain.byId('slot:top')?.root === 'just-a-folder', undefined, 'the folder at the first free place');
  ctx.check('a picked folder joins the map at the first free place even when its name box is closed', joined, await k.toast());
  await k.esc(3); await k.hit('slot:top', 'right'); await k.click('#menu button', 'Take off the map'); await k.pause(500);
  await k.click('#add'); await k.click('#menu button', 'Forget a folder…'); await k.click('#menu button', 'just-a-folder');
  const forgot = await k.until(() => /forgot the folder just-a-folder/.test(window.brain.page.root.querySelector('#toast').textContent), undefined, 'the folder to be forgotten');
  const left = JSON.parse(fs.readFileSync(k.stateFile, 'utf8'));
  ctx.check('a folder off the map can be forgotten, with its stars\' places, and its files stay', forgot && !left.roots.some((r) => r.id === 'just-a-folder') && !Object.keys(left.places).some((id) => id.startsWith('just-a-folder/')) && fs.readdirSync(at.plain).length > 0, JSON.stringify(left.roots.map((r) => r.id)));
  await k.click('#add');
  ctx.check('and the add menu no longer offers it', !(await all('#menu button')).some((b) => b === 'just-a-folder' || b === 'Forget a folder…'), (await all('#menu button')).join(', ')); await k.esc();
  // ---- a menu that still offers a folder the map took meanwhile: closing "Where should ... go?" puts the picked folder at the first
  // free place (above), and the menu opened by that same click was made just before. place() and link() must refuse it (S98, #848).
  const placesOf = () => page(() => window.brain.slots && Object.entries(window.brain.slots).filter(([, u]) => u?.root === 'just-a-folder').map(([key]) => key).join());
  // Every message, also one soon replaced: on a slow machine "just-a-folder is on the map." comes after the refusal.
  const listen = () => page(() => { window.said = []; if (window.saidBy) window.saidBy.disconnect(); const box = window.brain.page.root.querySelector('#toast'); window.saidBy = new MutationObserver(() => window.said.push(box.textContent)); window.saidBy.observe(box, { childList: true, characterData: true, subtree: true }); });
  const refused = () => k.until(() => window.said.some((t) => /on the map already/.test(t)), undefined, 'the refusal'), said = () => page(() => window.said.join(' | '));
  const askWhere = async () => { await k.choose(at.plain); await k.until(() => !!window.brain.page.root.querySelector('#menu input'), undefined, 'the name box'); await k.m.page.keyboard.press('Enter'); await k.until(() => /^Where should/.test(window.brain.page.root.querySelector('#menu small')?.textContent || ''), undefined, 'the place menu'); };
  await askWhere(); await k.click('#add'); await k.click('#menu button', 'just-a-folder'); const first = await placesOf(); await listen(); await k.place();
  ctx.check('a folder the map took while its menu was open is not added twice', (await refused()) && first === 'top' && (await placesOf()) === 'top', `${first} / ${await placesOf()} / ${await said()}`);
  await k.esc(3); await k.hit('slot:top', 'right'); await k.click('#menu button', 'Take off the map'); await k.pause(500);
  await k.hit('slot:fin'); await k.settled(); await askWhere(); await page(() => window.brain.page.root.querySelector('#dots').focus()); await k.m.page.keyboard.press('Enter'); await k.until(() => [...window.brain.page.root.querySelectorAll('#menu button')].some((b) => /^Link a folder/.test(b.textContent)), undefined, 'the project\'s own menu'); // by keyboard: the place menu lies over the dots
  await k.click('#menu button', 'Link a folder'); await listen(); await k.click('#menu button', 'just-a-folder');
  ctx.check('nor linked to a second project', (await refused()) && (await placesOf()) === 'top', `${await placesOf()} / ${await said()}`);
  await k.esc(3);
  // ---- the settings file
  await k.pause(600); await page(() => { window.brain.dispose(); window.brain = null; });
  fs.writeFileSync(k.stateFile, '{ damaged');
  const broken = await page(() => window.cc.brainMapData());
  const kept = await page(() => window.cc.brainMapSave({ slots: {}, places: {}, names: {} }));
  ctx.check('a damaged settings file is named and never written over', broken.ok === false && /damaged/.test(broken.error) && kept.ok === false && fs.readFileSync(k.stateFile, 'utf8') === '{ damaged', JSON.stringify([broken, kept]));
  k.quiet(); await k.m.close();
}

// Part 2 of S98 puts the map in a tab, which hides, shows and resizes. And what the page says when
// something fails, on the screen and not only in the answer.
async function edges(ctx) {
  const k = kit(ctx), { page, all, at } = k;
  k.seed(); await k.launch(); await k.open({ box: BOX }); await k.settled();
  const waited = (n) => page((count) => new Promise((done) => { let i = 0; const f = () => (++i >= count ? done() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
  // ---- the box
  await page(() => { document.getElementById('e2eMap').style.width = '1000px'; }); await waited(4); await k.settled();
  await k.hit('slot:fin'); await k.settled();
  ctx.check('after the box grows, a click still lands on its star', (await k.trail()) === 'Shark > Nebula > Summer trip', await k.trail());
  await k.pick(path.parse(at.plain).root); await k.click('#dots'); await k.click('#menu button', 'Link a folder'); await k.click('#menu button', 'Choose a folder…'); await k.until(() => /whole drive/.test(window.brain.page.root.querySelector('#toast').textContent), undefined, 'the refusal');
  ctx.check('linking a whole drive is refused, and the project stays', /whole drive/.test(await k.toast()) && await page(() => window.brain.byId('slot:fin').empty), await k.toast());
  // ---- the pace (S98, #848): 30 frames a second by default, none while paused, and a lost context comes back
  await k.settled(); await k.pause(2500);
  const pace = Number(await page(() => window.brain.page.body.dataset.fps));
  ctx.check('the map draws at most 30 frames a second when nothing moves', pace > 0 && pace <= 33, String(pace));
  ctx.check('a frame rate outside the list is refused', await page(() => window.brain.setFrameRate('59') === false && window.brain.setFrameRate('60') === true && window.brain.setFrameRate('30') === true && window.brain.fps === '30'));
  await page(() => { window.brain.pause(); delete window.brain.page.body.dataset.fps; }); await k.pause(1800);
  const held = await page(() => window.brain.page.body.dataset.fps === undefined);
  await page(() => window.brain.resume());
  ctx.check('pause stops drawing and resume starts it again', held && await k.until(() => window.brain.page.body.dataset.fps !== undefined, undefined, 'the map to draw again'));
  const lostOk = await page(async () => { const c = window.brain.page.root.querySelector('canvas'), x = (c.getContext('webgl2') || c.getContext('webgl')).getExtension('WEBGL_lose_context'); if (!x) return 'no WEBGL_lose_context'; x.loseContext(); await new Promise((r) => setTimeout(r, 600)); delete window.brain.page.body.dataset.fps; const quietAtFirst = window.brain.page.root.querySelector('#stop').hidden; await new Promise((r) => setTimeout(r, 5200)); const still = window.brain.page.body.dataset.fps === undefined, stop = window.brain.page.root.querySelector('#stop'), again = [...stop.querySelectorAll('button')].find((b) => b.textContent === 'Try again'); if (!quietAtFirst) return 'a message at once'; if (!still) return 'drew while lost'; if (stop.hidden || !/graphics card stopped/.test(stop.textContent) || !again) return 'no message after 5 s: ' + stop.textContent; again.click(); return 'ok'; });
  ctx.check('a lost graphics context stops drawing, says so after 5 seconds, and offers Try again', lostOk === 'ok', lostOk);
  ctx.check('Try again brings the map back, and the message goes', await k.until(() => window.brain.page.root.querySelector('#stop').hidden, undefined, 'the message to go'));
  ctx.check('and the map draws again once it comes back', await k.until(() => window.brain.page.body.dataset.fps !== undefined, undefined, 'the map after the context came back'));
  // The same again, with a graphics card that does not come back when asked
  const never = await page(async () => { const c = window.brain.page.root.querySelector('canvas'), x = (c.getContext('webgl2') || c.getContext('webgl')).getExtension('WEBGL_lose_context'), stop = window.brain.page.root.querySelector('#stop'), wait = (ms) => new Promise((r) => setTimeout(r, ms)); x.loseContext(); await wait(5600); const again = [...stop.querySelectorAll('button')].find((b) => b.textContent === 'Try again'); if (!again) return 'no Try again'; x.restoreContext = () => {}; again.click(); const gone = stop.hidden; await wait(5400); delete x.restoreContext; const said = stop.hidden ? '' : stop.textContent; x.restoreContext(); return gone && /still does not draw/.test(said) ? 'ok' : JSON.stringify([gone, said]); });
  ctx.check('when Try again does not help, the map says so', never === 'ok', never);
  ctx.check('and that message goes too when the picture comes back', await k.until(() => window.brain.page.root.querySelector('#stop').hidden, undefined, 'the message to go'));
  await page(() => window.brain.setTasks([['Live task', 'working', '#3fb950', 'slot:head']]));
  ctx.check('setTasks gives the map its live tasks, and a bad list is refused', await page(() => { try { window.brain.setTasks('x'); return false; } catch { return true; } }) && !(await page(() => window.brain.page.root.querySelector('#tasks').hidden)));
  ctx.check('setShark takes a state and a voice, and refuses a bad one', await page(() => { window.brain.setShark({ state: 'thinking', voice: 0.5 }); return [{ voice: 'loud' }, { state: 'dancing' }].every((bad) => { try { window.brain.setShark(bad); return false; } catch { return true; } }); }));
  await k.pick(at.boat); await k.click('#dots'); await k.click('#menu button', 'Link a folder'); await k.click('#menu button', 'Choose a folder…'); await k.pause(600);
  ctx.check('a folder that is on the map already is not linked twice', /on the map already/.test(await k.toast()), await k.toast());
  await page(() => { const h = document.getElementById('e2eMap'); window.drawn = window.brain.page.body.dataset.fps; h.style.display = 'none'; delete window.brain.page.body.dataset.fps; }); await k.pause(2500);
  const hidden = await page(() => window.brain.page.body.dataset.fps === undefined);
  await page(() => { document.getElementById('e2eMap').style.display = ''; });
  const back = await k.until(() => window.brain.page.body.dataset.fps !== undefined, undefined, 'the map to draw again');
  ctx.check('a hidden map stops drawing, and draws again when it is shown', hidden && back, JSON.stringify({ hidden, back }));
  const mount = (style, api) => page(async ([css, change]) => {
    const real = { data: window.cc.brainMapData, save: window.cc.brainMapSave, file: window.cc.brainMapFile, addFolder: window.cc.brainMapAddFolder, relink: window.cc.brainMapRelink };
    if (change === 'unsaved') real.save = async () => ({ ok: false, error: 'the disk is full' });
    let reads = 0;
    if (change === 'moving') real.data = async () => { const r = await window.cc.brainMapData(); if (window.gate) await window.gate; return window.newer ? { ...r, stamp: r.stamp + window.newer } : r; };
    if (change === 'unread') real.data = async () => (reads++ ? { ok: false, error: 'the list is locked' } : window.cc.brainMapData());
    const { mountBrainMap } = await import('./brain-map/map.js');
    const host = document.getElementById('e2eMap'); Object.assign(host.style, css);
    try {
      window.brain = await mountBrainMap({ host, api: real });
      window.said = []; const box = window.brain.page.root.querySelector('#toast'); // every message, also one soon replaced
      new MutationObserver(() => window.said.push(box.textContent)).observe(box, { childList: true, characterData: true, subtree: true });
      return 'opened';
    } catch (e) { return e.message; }
  }, [style, api]);
  // ---- closing
  // The change and the closing in one go: the save waits a quarter of a second, so it is still waiting.
  await k.esc(3); await k.hit('slot:head', 'right');
  const saved = await page(async () => { [...window.brain.page.root.querySelectorAll('#menu button')].find((b) => b.textContent === 'Take off the map').click(); return window.brain.dispose(); });
  const state = JSON.parse(fs.readFileSync(k.stateFile, 'utf8'));
  ctx.check('closing the map right after a change still saves it', saved === true && state.slots.head === null, JSON.stringify([saved, state.slots]));
  await k.m.page.keyboard.press('/');
  ctx.check('a closed map leaves nothing behind', await page(() => document.getElementById('e2eMap').childElementCount === 0 && document.activeElement === document.body));
  ctx.check('a hidden box is refused, with nothing left in it', /hidden box/.test(await mount({ display: 'none' })) && await page(() => document.getElementById('e2eMap').childElementCount === 0));
  // ---- a save that fails
  for (const [how, reason, what] of [['unsaved', /Could not save this change \(the disk is full\)/, 'saved'], ['unread', /Could not read the projects again: the list is locked/, 'read']]) {
    const opened = await mount({ display: '' }, how);
    await k.click('#add'); await k.click('#menu button', 'Lighthouse'); await k.place(); await k.pause(700);
    const said = await page(() => window.said), star = await page(() => { const s = window.brain.byId('slot:head'); return { error: s.error, empty: s.empty }; });
    ctx.check(`a project that could not be ${what} never says it is on the map, or empty`, opened === 'opened' && said.some((t) => reason.test(t)) && !said.some((t) => /is on the map/.test(t)) && !!star.error && !star.empty, JSON.stringify([opened, said, star]));
    if (how === 'unread') { await k.hit('slot:head', 'right'); await k.click('#menu button', 'Take off the map'); await k.pause(400); }
  }
  // ---- the 30-second re-read finds something new while a menu is open: the menu stays under Blue's hand, and the
  // list comes in with the first re-read after it (CI of b5a7912: the menu closed between two clicks)
  await mount({}, 'moving'); await k.settled();
  const shown = (id) => page((i) => window.brain.page.root.querySelector(i).getClientRects().length > 0, id);
  await k.click('#add'); const menuBefore = (await all('#menu button')).join();
  const early = await page(() => { window.newer = '-1'; return window.brain.refresh(); });
  ctx.check('a re-read that finds something new leaves an open menu open', early === false && (await shown('#menu')) && (await all('#menu button')).join() === menuBefore && /Lighthouse/.test(menuBefore), JSON.stringify([early, menuBefore, await all('#menu button')]));
  await k.esc();
  ctx.check('and its list comes in once the menu is closed', !(await shown('#menu')) && await page(() => window.brain.refresh()));
  await page(() => { window.newer = '-2'; window.gate = new Promise((go) => { window.openGate = go; }); window.reading = window.brain.refresh(); });
  await k.hit('slot:fin', 'right'); const late = await page(() => { window.openGate(); window.gate = null; return window.reading; });
  ctx.check('so does a re-read that began before the menu opened', late === false && (await shown('#menu')) && (await all('#menu button')).includes('Link a folder'), JSON.stringify([late, await all('#menu button')]));
  await k.esc(); await k.click('#view'); const seen = await page(() => window.brain.refresh());
  ctx.check('the View menu stays open too, and the list comes in under it', seen === true && await shown('#viewmenu'), String(seen));
  await k.esc();
  // ---- a key file, at its star; a damaged settings file, on the screen
  await page(() => { window.old = window.brain; });
  const o2 = await mount({}); await k.settled();
  await k.click('#add'); await k.click('#menu button', 'Lighthouse'); await k.place(); await k.until(() => !!window.brain.byId('lighthouse/app/config/.env'), undefined, 'the project');
  ctx.check('opening it again replaces the old map', o2 === 'opened' && await page(() => document.getElementById('e2eMap').childElementCount === 1 && window.old.page.closed() && window.old.page.root.querySelector('canvas') === null));
  await k.m.page.keyboard.press('/'); await k.m.page.keyboard.type('.env'); await k.m.page.keyboard.press('Enter');
  const kept = await k.until(() => /may hold a key or a password/.test(window.brain.page.root.querySelector('#file pre')?.textContent || ''), undefined, 'the refusal');
  ctx.check('a key file\'s star says why it does not open', kept, (await all('#file pre')).join());
  // ---- all places taken
  await k.esc(3);
  for (const name of ['One', 'Two', 'Three']) { await k.click('#add'); await k.click('#menu button', 'New empty project'); await k.m.page.keyboard.type(name); await k.m.page.keyboard.press('Enter'); await k.place(); await k.until((n) => window.brain.stars.some((s) => s.kind === 'project' && s.name === n), name, 'the new star'); }
  await k.click('#add');
  ctx.check('a ninth project is refused, with the reason', (await page(() => window.brain.stars.filter((s) => s.kind === 'project').length)) === 8 && /All 8 places are taken/.test((await all('#menu')).join()), (await all('#menu')).join());
  await k.esc();
  await page(() => window.brain.dispose());
  // ---- a drawing error: the graphics card's own call throws
  k.seed(); const o4 = await mount({}); await k.until(() => !!window.brain.page.body.dataset.fps, undefined, 'the map to draw');
  const threw = await page(async () => {
    const c = window.brain.page.root.querySelector('canvas'), gl = c.getContext('webgl2') || c.getContext('webgl'); let calls = 0;
    gl.drawArrays = gl.drawElements = () => { calls++; throw new Error('made-up drawing error'); };
    window.brain.setFrameRate('max'); for (const end = Date.now() + 15000; !calls && Date.now() < end;) await new Promise((r) => setTimeout(r, 100)); const first = calls, stop = window.brain.page.root.querySelector('#stop');
    await new Promise((r) => setTimeout(r, 1000)); return { first, later: calls, said: stop.hidden ? '' : stop.textContent };
  });
  ctx.check('a drawing error stops the picture once and says what to do', o4 === 'opened' && threw.first === 1 && threw.later === 1 && /The picture stopped \(made-up drawing error\)\. Close the map and open it again\./.test(threw.said), JSON.stringify([o4, threw]));
  const o5 = await mount({});
  ctx.check('and closing and opening it again brings the picture back', o5 === 'opened' && await k.until(() => !!window.brain.page.body.dataset.fps && window.brain.page.root.querySelector('#stop').hidden, undefined, 'the map to draw again'), o5);
  // ---- the map's own copy of the shark refuses what Mako's shark refuses (shark-render.test.js runs only on that one)
  const copy = await page(async () => {
    const { create } = await import('./brain-map/shark.js'), { SHAPE } = await import('./brain-map/shark-shape-B3.js');
    const host = Object.assign(document.createElement('div'), { style: 'position:fixed;left:0;top:0;width:200px;height:120px' }); document.body.append(host);
    const kind = (shape, h = host) => { try { create({ host: h, shape, before() {} }).dispose(); return 'created'; } catch (e) { return e.kind || e.message; } };
    const bent = (fn) => { const x = structuredClone(SHAPE.shape); fn(x); return kind(x); };
    const kinds = [kind(SHAPE.shape, null), kind(SHAPE), bent((x) => { x.gills.s.pop(); }), bent((x) => { x.mouth.corner = x.mouth.front; })], left = host.childElementCount;
    const logs = [], shark = create({ host, shape: SHAPE.shape, before() {}, log: (l) => logs.push(l) }), was = JSON.stringify(shark.settings());
    const bad = [{ water: 2 }, { look: 'not-a-look' }].map((v) => shark.setLook(v)), same = JSON.stringify(shark.settings()) === was, good = shark.setLook({ water: 0.5 });
    shark.dispose(); const after = host.childElementCount; host.remove(); return { kinds, left, bad, same, good, logs, after };
  });
  ctx.check('the map\'s shark refuses a shape it can\'t draw, and leaves nothing behind', JSON.stringify(copy.kinds) === JSON.stringify(['deps-missing', 'shape-not-checked', 'shape-unsupported', 'shape-unsupported']) && copy.left === 0 && copy.after === 0, JSON.stringify(copy));
  ctx.check('a bad look changes nothing and says why; a good one applies', copy.bad.every((v) => v === false) && copy.same && copy.good === true && copy.logs.length === 2 && copy.logs.every((l) => /REFUSED: the look was not changed/.test(l)), JSON.stringify(copy));
  await page(() => window.brain.dispose()); fs.writeFileSync(k.stateFile, '{ damaged');
  const o3 = await mount({});
  ctx.check('a damaged settings file is named on the screen', /damaged/.test(o3) && await page(() => /could not read its projects: brain-map\.json is damaged/.test(document.getElementById('e2eMap').firstElementChild.shadowRoot.querySelector('#stop').textContent)), o3);
  k.quiet(); await k.m.close();
}

// ---- S98 part 2: the map where Blue finds it, inside the shark on the brain tab (brain-map-open.js)
async function tab(ctx) {
  const k = kit(ctx), { page, trail, all } = k;
  // A shell pane in the first made-up project: one live task. (Off Windows a stand-in PowerShell, as in brain-tab.js.)
  if (process.platform !== 'win32') { const shim = path.join(ctx.paths.bin, 'powershell.exe'); fs.writeFileSync(shim, '#!/bin/sh\nexec /bin/sh -i\n'); fs.chmodSync(shim, 0o755); }
  // The path as Mako lists it, from projectsRoot: k.at.light is the long spelling, and GitHub's Windows temp folder has a short one.
  ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: path.join(ctx.paths.projects, 'lighthouse'), authority: 'medium' });
  k.seed(); await k.launch();
  const m = k.m, size = m.page.viewportSize() || await page(() => ({ width: innerWidth, height: innerHeight }));
  await m.page.click('.tab[data-tab="terminals"]'); await m.page.click('#newTermShell');
  ctx.check('a shell pane opened in the made-up project', await k.until(() => !!document.querySelector('.term-pane .xterm'), undefined, 'the pane'));
  await m.page.click('#makoTab-brain');
  ctx.check('the shark draws on the brain tab', await k.until(() => typeof sharkRenderer !== 'undefined' && !!sharkRenderer, undefined, 'the shark'), await page(() => document.getElementById('makoSharkNote').textContent));
  const open = () => page(() => brainMapView.isOpen());
  const knowsShown = () => page(() => !document.getElementById('makoKnows').hidden);
  // The map has opened, and has come to rest in the nebula; `window.brain` is what the other parts use.
  const inside = async () => {
    const up = await k.until(() => { window.brain = brainMapView.map(); return !!window.brain && !!window.brain.page.body.dataset.ready; }, undefined, 'the map');
    if (up) await k.settled();
    return up;
  };
  const body = () => page(() => {
    const c = document.querySelector('.mk-shark-canvas'), r = c.getBoundingClientRect(), cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
    for (let d = 0; d < r.width / 2; d += 6) for (const [x, y] of [[cx + d, cy], [cx - d, cy], [cx, cy + d], [cx, cy - d]]) if (document.elementFromPoint(x, y) === c && sharkRenderer.hitShark(x, y)) return [x, y];
    return null;
  });
  const clickBody = async () => { const at = await body(); if (at) await m.page.mouse.click(...at); return !!at; };
  await k.pause(1500); await k.shot('tab-1-shark.png');

  // ---- in: a click on the shark
  const flat = await page(() => document.getElementById('makoStageField').clientHeight);
  ctx.check('a click on the shark\'s body opens the star map', await clickBody() && await inside(), await page(() => document.getElementById('makoMapNote')?.textContent || 'no map'));
  ctx.check('and flies into its nebula', (await trail()) === 'Shark > Nebula' && !(await page(() => window.brain.outside)), await trail());
  ctx.check('"What Mako knows" did not open with it', !(await knowsShown()));
  ctx.check('nothing under the map can be reached', await page(() => [...document.getElementById('makoStageField').children].filter((n) => n.id !== 'makoMap').every((n) => getComputedStyle(n).visibility === 'hidden')));
  ctx.check('the shark under it stops drawing', await page(async () => { const a = sharkClock.state().frames; await new Promise((r) => setTimeout(r, 1000)); return sharkClock.state().frames === a; }));
  await k.pause(2500); await k.shot('tab-2-nebula.png');

  // ---- the live task
  ctx.check('the live pane is one ring, at its project\'s star', await k.until(() => [...window.brain.page.root.querySelectorAll('.task')].filter((n) => n.getClientRects().length).length === 1, undefined, 'the ring') && await page(() => { const t = window.brain.page.root.querySelector('.task').getBoundingClientRect(), b = window.brain.page.box(), w = window.brain.where(window.brain.byId('slot:head')); return Math.abs(t.left - b.left - w[0]) < 24 && Math.abs(t.top - b.top - w[1]) < 24; }), (await all('.task')).join(' | '));

  // ---- "What Mako knows" is one click away
  await m.page.click('#makoMapKnows');
  ctx.check('"What Mako knows" opens in one click from the map', await knowsShown() && await open());
  await m.page.click('#makoMapKnows'); ctx.check('and the same click closes it', !(await knowsShown()));
  // By the keyboard: the Mako button lies hidden under the map, so the keyboard goes back to the map's own button.
  await page(() => document.getElementById('makoMapKnows').focus()); await m.page.keyboard.press('Enter');
  await m.page.waitForSelector('#makoKnows button[aria-label^="Close"]');
  await page(() => document.querySelector('#makoKnows button[aria-label^="Close"]').focus()); await m.page.keyboard.press('Enter'); await k.pause(200);
  const at1 = () => page(() => (document.activeElement ? document.activeElement.id || document.activeElement.tagName : 'none'));
  ctx.check('closed from the keyboard: the keyboard is back on the map\'s button, and the map is still open', !(await knowsShown()) && await open() && (await at1()) === 'makoMapKnows', await at1());

  // ---- zoomed in: another size, another tab
  await k.hit('slot:head'); await k.settled(); await k.pause(1200); await k.shot('tab-3-project.png');
  const deep = await trail();
  await m.page.setViewportSize({ width: size.width - 160, height: size.height - 90 }); await k.pause(700); await k.settled();
  const fits = () => page(() => { const c = window.brain.page.root.querySelector('#sky canvas').getBoundingClientRect(), h = document.getElementById('makoMapHost').getBoundingClientRect(); return Math.abs(c.width - h.width) < 2 && Math.abs(c.height - h.height) < 2; });
  ctx.check('a window resized while zoomed in: the map fits it, and stays at the project', (await trail()) === deep && /Lighthouse$/.test(deep) && await fits(), `${deep} / ${await trail()}`);
  await m.page.setViewportSize(size); await k.pause(500);
  await m.page.click('#makoTab-control'); await k.pause(400);
  await m.page.keyboard.press('Escape'); // on another tab: not the map's
  await m.page.click('#makoTab-brain'); await k.pause(500); await k.settled();
  ctx.check('another tab and back: still at the project, and an Esc there did not move it', await open() && (await trail()) === deep && await fits(), await trail());
  await page(() => { const s = document.getElementById('makoMapKnows'); s.focus(); });
  await k.esc(); ctx.check('Esc goes back one step, also from the map\'s own bar', (await trail()) === 'Shark > Nebula', await trail());

  // ---- speed: how many frames a second this machine draws. Software drawing, never a graphics card.
  const fps = async (rate) => { await page((r) => brainMapView.setFrameRate(r), rate); await k.pause(3500); return page(() => window.brain.page.body.dataset.fps || 'none'); };
  const [f30, fMax] = [await fps('30'), await fps('max')]; await page(() => brainMapView.setFrameRate('30'));
  const gl = await page(() => { const g = document.createElement('canvas').getContext('webgl2'), x = g && g.getExtension('WEBGL_debug_renderer_info'); return x ? g.getParameter(x.UNMASKED_RENDERER_WEBGL) : 'unknown'; });
  process.stdout.write(`    frames a second in the nebula (${process.platform}, ${gl}): ${f30} at the 30 setting, ${fMax} at the most\n`);
  ctx.check('the map draws, and counts its frames', Number(f30) > 0 && Number(fMax) > 0, `${f30} / ${fMax}`);

  // ---- a graphics reset (a driver update, sleep) with the map open: it takes the map's picture and the shark's under it
  const lostBoth = await page(async () => {
    const map = window.brain.page.root.querySelector('#sky canvas'), shark = document.querySelector('.mk-shark-canvas');
    const ext = [map, shark].map((c) => c.getContext('webgl2').getExtension('WEBGL_lose_context'));
    if (ext.some((x) => !x)) return 'no WEBGL_lose_context';
    window.oldShark = sharkRenderer;
    for (const x of ext) x.loseContext();
    await new Promise((r) => setTimeout(r, 800));
    delete window.brain.page.body.dataset.fps;
    for (const x of ext) x.restoreContext();
    return 'ok';
  });
  ctx.check('a graphics reset with the map open: the map draws again by itself', lostBoth === 'ok' && await k.until(() => window.brain.page.body.dataset.fps !== undefined && window.brain.page.root.querySelector('#stop').hidden, undefined, 'the map after the reset'), lostBoth);
  ctx.check('and it is still open, at the same place', await open() && (await trail()) === 'Shark > Nebula' && await fits(), await trail());
  ctx.check('the shark under it starts anew, and still does not draw', await k.until(() => !!sharkRenderer && sharkRenderer !== window.oldShark && document.querySelectorAll('.mk-shark-canvas').length === 1, undefined, 'the new shark') && await page(async () => { await new Promise((r) => setTimeout(r, 500)); const a = sharkClock.state().frames; await new Promise((r) => setTimeout(r, 1000)); return sharkClock.state().frames === a; }), await page(() => document.getElementById('makoSharkNote').textContent));

  // ---- out
  await k.esc(); ctx.check('Esc again: the whole shark with its stars', await open() && (await trail()) === 'Shark', await trail());
  await k.pause(1500); await k.shot('tab-4-outside.png');
  await m.page.keyboard.press('Escape'); await k.pause(400);
  ctx.check('and once more: back to the brain tab\'s shark, the stage as it was', !(await open()) && await page((h) => !document.getElementById('makoMap') && document.getElementById('makoStageField').clientHeight === h && getComputedStyle(document.getElementById('makoSharkHost')).visibility === 'visible', flat));
  ctx.check('the shark that started under the map draws once the map is closed', await page(async () => { const a = sharkClock.state().frames; await new Promise((r) => setTimeout(r, 1000)); return sharkClock.state().frames > a; }) && !(await page(() => document.getElementById('makoSharkNote').classList.contains('mk-shark-error'))), await page(() => document.getElementById('makoSharkNote').textContent));
  await m.page.click('#makoShark'); ctx.check('the Mako button still opens "What Mako knows"', await knowsShown() && !(await open()));
  await m.page.click('#makoShark');

  // ---- in by zooming, and by the button; out by the button
  const at = await body(); await m.page.mouse.move(...at);
  await m.page.mouse.wheel(0, -300); await k.pause(300); const early = await open();
  for (let i = 0; i < 14 && !(await open()); i++) { await m.page.mouse.wheel(0, -120); await k.pause(80); }
  ctx.check('zooming in on the shark, and on past its closest view, opens the map', !early && await open() && await inside(), `early: ${early}`);
  await m.page.click('#makoMapBack'); ctx.check('"Back to the shark" closes it at once', !(await open()) && await page(() => !document.getElementById('makoMap')));
  await page(() => { document.querySelector('.mk-shark-canvas').dispatchEvent(new MouseEvent('dblclick')); });
  await m.page.click('#makoStageMap'); await m.page.click('#makoMapBack'); await k.pause(2500);
  ctx.check('closed while it was still opening: nothing stays behind', !(await open()) && await page(() => !document.getElementById('makoMap') && brainMapView.map() === null));
  await m.page.click('#makoStageMap'); ctx.check('the Star map button opens it again', await inside());
  await k.esc(); const outside = await trail(); await m.page.keyboard.press('Escape'); await k.pause(300);
  ctx.check('Esc works from there too, and the keyboard is back on the button', outside === 'Shark' && !(await open()) && await page(() => document.activeElement.id === 'makoStageMap'), outside);
  await m.page.keyboard.press('Enter'); ctx.check('Enter on the button opens it: no mouse needed', await inside());
  await m.page.click('#makoStageFind'); ctx.check('going to "Find a task" closes the map, so its nodes can be seen', !(await open()));

  // ---- the pane ends; a list that can't be read
  await m.page.click('#makoTab-control'); await m.page.click('.term-pane .term-close, .term-pane [title*="Close" i]'); await m.page.click('#makoTab-brain'); await k.pause(500);
  await m.page.click('#makoStageMap'); await inside(); await k.pause(500);
  ctx.check('a closed pane has no ring', (await page(() => window.brain.page.root.querySelectorAll('.task').length)) === 0);
  // A change made just before the map closes, and its save fails: the map's own message is gone, so the shark's line says it.
  const goodState = fs.readFileSync(k.stateFile, 'utf8'), sharkLine = () => page(() => { const n = document.getElementById('makoSharkNote'); return { text: n.textContent, error: n.classList.contains('mk-shark-error') }; });
  const takeOffAndClose = async () => { await k.hit('slot:head', 'right'); await page(() => { [...window.brain.page.root.querySelectorAll('#menu button')].find((b) => b.textContent === 'Take off the map').click(); brainMapView.close(); }); };
  fs.writeFileSync(k.stateFile, '{ damaged'); await takeOffAndClose();
  ctx.check('a last change that was not saved is said on the brain tab once the map is closed', await k.until(() => /last change on the star map was not saved/.test(document.getElementById('makoSharkNote').textContent), undefined, 'the line') && (await sharkLine()).error, JSON.stringify(await sharkLine()));
  fs.writeFileSync(k.stateFile, goodState); await m.page.click('#makoStageMap'); await inside();
  ctx.check('and the line goes when the map is opened again, with the change not made', !(await sharkLine()).error && !/not saved/.test((await sharkLine()).text) && await page(() => !!window.brain.byId('slot:head')), JSON.stringify(await sharkLine()));
  await m.page.click('#makoMapBack'); await k.pause(500);
  fs.writeFileSync(k.stateFile, '{ damaged'); await m.page.click('#makoStageMap');
  ctx.check('a map that cannot open says why', await k.until(() => /did not open: .*damaged/.test(document.getElementById('makoMapNote').textContent), undefined, 'the reason'), await page(() => document.getElementById('makoMapNote').textContent));
  await m.page.keyboard.press('Escape'); ctx.check('and Esc still leads back to the shark', !(await open()));
  k.quiet(); await m.close();
}

// ---- the map at the size row S98 names: eight projects, each past the star cap
const BIG_KEYS = ['head', 'top', 'heart', 'fin', 'tail', 'low', 'sky', 'deep'], BIG_FILES = 3050;
// 100 folders of 30 files and 50 at the top. The files are empty, and git gets their names in one go.
function makeBig(at, k) {
  const names = [...Array.from({ length: 50 }, (_, i) => `top-${i}.md`), ...Array.from({ length: BIG_FILES - 50 }, (_, i) => `part-${i % 100}/item-${i}.js`)];
  return BIG_KEYS.map((key) => {
    const dir = path.join(at, `big-${key}`);
    for (let i = 0; i < 100; i++) fs.mkdirSync(path.join(dir, `part-${i}`), { recursive: true });
    for (const n of names) fs.closeSync(fs.openSync(path.join(dir, ...n.split('/')), 'w'));
    k.git(['init', '-q', '-b', 'main'], dir);
    const blob = k.git(['hash-object', '-w', path.join(dir, 'top-0.md')], dir);
    k.git(['update-index', '-z', '--index-info'], dir, names.map((n) => `100644 ${blob}\t${n}\0`).join(''));
    return { id: `big-${key}`, dir, kind: 'git' };
  });
}
async function big(ctx) {
  const k = kit(ctx), { page } = k, CAP = 3000, dirs = makeBig(fs.realpathSync.native(ctx.paths.projects), k);
  // The most frames a second this machine gives. Software drawing, so only the two maps are compared.
  const pace = async () => { await page(() => window.brain.setFrameRate('max')); await k.settled(); await k.pause(1200); await page(() => { delete window.brain.page.body.dataset.fps; }); await k.until(() => !!window.brain.page.body.dataset.fps, undefined, 'a second of frames'); await k.pause(1200); return Number(await page(() => window.brain.page.body.dataset.fps)); };
  k.seed(); await k.launch(); await k.open({ box: BOX }); await page(() => window.brain.go(null));
  const small = [await k.count(), await pace()];
  await page(() => window.brain.dispose());
  ctx.writeJson(k.stateFile, { version: 1, roots: dirs, slots: Object.fromEntries(BIG_KEYS.map((key) => [key, { root: `big-${key}` }])), places: {}, names: {} });
  const t0 = Date.now(); await k.open({ box: BOX }); const opened = Date.now() - t0;
  const each = await page(() => window.brain.stars.filter((s) => s.kind === 'project').map((p) => [window.brain.stars.filter((s) => s.kind === 'file' && s.root === p.root).length, p.note, p.error]));
  ctx.check('eight projects past the cap: each shows exactly 3,000 files, and says how many are left off', each.length === 8 && each.every(([n, note, error]) => n === CAP && /^50 more files are left off/.test(note) && !error), JSON.stringify(each));
  ctx.check('each project\'s star is bigger than every star of its folders and files', await page(() => { const s = window.brain.stars, least = Math.min(...s.filter((x) => x.kind === 'project').map((x) => x.size)); return s.every((x) => x.kind === 'project' || x.size < least); }));
  await page(() => window.brain.go(null)); const nebula = [await k.count(), await pace()];
  await page(() => window.brain.go(window.brain.byId('slot:deep'))); const inside = await pace();
  process.stdout.write(`    opened in ${opened} ms; frames a second at the most (${process.platform}): ${small[1]} with ${small[0]} stars, ${nebula[1]} with ${nebula[0]}, ${inside} inside one project\n`);
  ctx.check('the full map draws at no less than a third of the small one\'s pace, in the nebula and in a project', small[1] > 0 && nebula[1] >= small[1] / 3 && inside >= small[1] / 3, JSON.stringify([small, nebula, inside]));
  // Milliseconds of this window's own work, no drawing in it: the middle one of many, so one hiccup doesn't count.
  const work = await page(() => {
    const root = window.brain.page.root, sky = root.querySelector('#sky canvas'), q = root.querySelector('#q'), b = sky.getBoundingClientRect();
    const mid = (n, fn) => Array.from({ length: n }, (_, i) => { const a = performance.now(); fn(i); return performance.now() - a; }).sort((x, y) => x - y)[n >> 1];
    const move = mid(31, (i) => sky.dispatchEvent(new PointerEvent('pointermove', { clientX: b.left + 40 + i * 10, clientY: b.top + 150 + (i % 5) * 30, bubbles: true })));
    const find = mid(9, (i) => { q.value = `item-${i}`; q.dispatchEvent(new Event('input')); });
    q.value = ''; q.dispatchEvent(new Event('input')); return { move: Math.round(move * 10) / 10, find: Math.round(find * 10) / 10 };
  });
  ctx.check('moving the mouse and typing in Find each take less than one frame at 30 a second', work.move < 33 && work.find < 33, JSON.stringify(work));
  await page(() => window.brain.go(null)); await k.settled(); await k.m.page.keyboard.press('/'); await k.m.page.keyboard.type('item-2949'); await k.m.page.keyboard.press('Enter');
  ctx.check('Find reaches a file in a full project', await k.until(() => window.brain.page.root.querySelector('#file').dataset.is === 'text' && window.brain.page.root.querySelector('#file h2').textContent === 'item-2949.js', undefined, 'the file'), await page(() => window.brain.page.root.querySelector('#file').textContent.slice(0, 80)));
  k.quiet(); await k.m.close();
}

const PARTS = { files, tab, look, views, restart, edges, big }; // the longest first
const scenario = (name) => ({ id: `brain-map-${name}`, steps: [], title: `S98: the approved brain map in the real Mako, with made-up projects (${name})`, run: PARTS[name] });

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  let parts = Object.keys(PARTS);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else if (argv[i] === '--only' && Object.hasOwn(PARTS, argv[i + 1] || '')) { parts = [argv[i + 1]]; i++; }
    else { process.stderr.write(`brain-map: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const results = [];
  for (const name of parts) results.push(await runScenario(scenario(name), opts));
  const v = verdict(results, { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nbrain map: ${v.ok ? 'PASS' : 'FAIL'} (${results.reduce((n, r) => n + r.checks.length, 0)} checks)\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`brain-map crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { PARTS };
