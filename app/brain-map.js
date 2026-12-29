'use strict';
// S98: the main-process half of the brain map (app/renderer/brain-map/). It does what the approved
// trial page's own small server did, behind Mako's guarded calls instead of a network port:
//
//   data()         the projects you put on the map and the names of their files, never their text
//   file(id)       the text of one file that is on the map, to read only
//   save(state)    which project sits where, each star's place, and the names you gave
//                  (and, on request, forgets folders that are off the map)
//   addFolder()    opens Windows' folder window; only a folder you pick there can join the map
//   relink(id)     "Find its folder again": the same window, for a project whose folder moved; the
//                  root keeps its id, so its place, its stars' places and its name stay
//
// It never runs, changes, moves or deletes a file. The one thing it writes is brain-map.json beside
// settings.json. Folder paths stay here: the page only ever sees a short id for each folder.
//
// Limits, kept from the trial's server and added to:
//   * a file opens only if it is in the current list of a project that is on the map now. The list
//     is git's tracked files (git ls-files), or a vault's .md notes; never links, submodules,
//     node_modules, .git, or a note inside a git project that sits in the vault;
//   * a plain folder (neither git nor a vault: Blue, 2026-12-23, Q40, any folder is a project) shows
//     its files' names only, under the vault's limits (no link followed, no dot-folder or
//     node_modules, the depth and count caps); none of its files opens from the map;
//   * a file reached through a link or junction is refused, not followed, and it must still be the
//     same file after it is opened;
//   * a file whose name says it holds a key or a password is not opened (isSecretName below: the
//     Composer's list in dispatch-policy.js, and more words for notes and settings files);
//   * at most 300 KB is shown, and a file that isn't text is not shown;
//   * git runs with git-hardening.js's minimal environment and no optional locks; `ls-files` only
//     reads the index, so no filter, hook or network of that folder's config is used.
//
// A project that can't be read says why at its star: it is never shown as empty.
//
// Pure apart from the injected calls (fs, execFile, chooseFolder); main.js wires it behind the
// trusted-sender gate. app/brain-map.test.js.

const nodePath = require('path');
const crypto = require('crypto');
const gitHardening = require('./git-hardening');
const { sliceWhole } = require('./slice-whole');
const { SECRET_NAMES } = require('./composer/dispatch-policy');

const FRESH_MS = 25_000; // a list older than this is read again; the page asks every 30 seconds, as the trial did
const PREVIEW_MAX = 300 * 1024;
const STATE_MAX = 4e6;
const MAX_FILES = 3000; // per project, shallow files first; how many more there are is shown
const MAX_ROOTS = 64;
const MAX_NAME = 80;
const VAULT_SCAN_MAX = 20_000;
const VAULT_DEPTH = 12;
const GIT_TIMEOUT_MS = 20_000;
const GIT_BUFFER = 64 * 1024 * 1024;
const LS_ARGS = Object.freeze(['--no-optional-locks', '-c', 'core.fsmonitor=false', 'ls-files', '--stage', '-z']);
const SLOT_KEYS = new Set(['head', 'top', 'heart', 'fin', 'tail', 'low', 'sky', 'deep']); // renderer/brain-map/data.js SLOTS

const KINDS = Object.freeze(['git', 'vault', 'folder']); // folder: neither git nor a vault, names only
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const why = (e) => sliceWhole(String((e && (e.code || e.message)) || e || 'unknown').split(/\r?\n/)[0], 200);

function isNetworkPath(p) { return /^[\\/]{2}/.test(p) || /^[\\/]\?\?[\\/]/.test(p); }

// A listed name must be a plain path below its folder: no "..", no drive, stream or backslash on
// Windows, nothing in .git or node_modules.
function safeRel(rel, isWin) {
  if (typeof rel !== 'string' || !rel || rel.length > 1000 || rel.includes('\0')) return false;
  if (isWin && /[\\:]/.test(rel)) return false;
  return rel.split('/').every((s) => s !== '' && s !== '.' && s !== '..' && !/^(\.git|node_modules)$/i.test(s));
}

// Does this name say the file holds a key or a password? Names only: a key inside a file with a plain
// name is not found. Program code is judged by the Composer's list alone, so token-usage.js opens.
const CODE_FILE = /\.(js|cjs|mjs|jsx|ts|tsx|py|ps1|psm1|cs|css|html|sh|go|rs|java|rb|php|c|h|cpp)$/;
const SECRET_FOLDER = /(^|[\\/])\.(ssh|aws|azure|gnupg|kube|docker|password-store)([\\/]|$)/i;
// Key files the Composer's list doesn't name: a key, an encrypted file, a VPN profile, a tool's own state.
const KEY_FILES = [
  /\.(p8|gpg|pgp|asc|kdb|psafe3|ovpn|tfstate|tfvars|agekey)$/,
  /^[._]netrc$|^\.(pgpass|s3cfg|boto|vault_pass|dockercfg)$|^kubeconfig$|^wallet\.dat$|^auth\.json$/,
];
const SECRET_WORDS = [
  /passwort|(^|[^a-z])pwds?([^a-z]|$)/,
  /(secret|token)s?\.[a-z]+$/,
  /(^|[^a-z])(ssh|host|rsa|deploy|master|root|auth|priv|wi-?fi)[ ._-]*keys?([^a-z]|$)/,
  /^keys?(\.|$)|^keyfile/,
  /^logins?\.(csv|txt|md|json)$|(^|[^a-z])log[ ._-]?in[ ._-]*details?/,
  /(^|[^a-z])(backup|2fa|mfa|t?otp|pin)[ ._-]*(codes?|secrets?|seeds?)([^a-z]|$)/,
  /^mnemonic\.|connection[ ._-]*strings?/,
  /passw(or)?ds?|passphrase|passcode/,
  /(^|[^a-z])(api|private|secret|access|signing|encryption|recovery|licen[cs]e)[ ._-]*keys?([^a-z]|$)/,
  /(^|[^a-z])(secret|credential|token)s?([^a-z]|$)/,
  /service[ ._-]*account/,
  /(^|[^a-z])(client[ ._-]*secret|seed[ ._-]*phrase|recovery[ ._-]*codes?)/,
  /\.env$|^\.envrc$/,
];
// What a copy or a backup adds to a name: server.key.bak, server.pem.txt, "id_rsa - Copy", "id_rsa (1)".
const COPY_END = /(~|\.(bak|old|orig|save|backup|copy|txt|\d{1,3})| - copy| \(\d{1,3}\))$/;
function isSecretName(rel) {
  const low = rel.toLowerCase();
  const base = low.slice(low.lastIndexOf('/') + 1);
  if (SECRET_FOLDER.test(low.slice(0, low.length - base.length))) return true;
  for (let name = base; ; name = name.replace(COPY_END, '')) {
    if (SECRET_NAMES.some((re) => re.test(name)) || KEY_FILES.some((re) => re.test(name))
      || (!CODE_FILE.test(name) && SECRET_WORDS.some((re) => re.test(name)))) return true;
    if (!COPY_END.test(name)) return false;
  }
}

// Git's words without the folder paths in them: the page never gets one.
function gitSaid(text, dir) {
  if (/not a git repository/i.test(text)) return 'it is not a git project';
  if (/dubious ownership/i.test(text)) return 'git does not trust it, because another Windows user owns the folder';
  // The folder itself first, whole, in both spellings: an apostrophe in it would end the quotes early.
  let told = text;
  for (const p of [dir, dir.replace(/\\/g, '/')]) told = told.split(p).join('(a folder)');
  const said = told.replace(/'[^']*[\\/][^']*'|"[^"]*[\\/][^"]*"/g, '(a folder)').replace(/[A-Za-z]:[\\/].*|(^|\s)[\\/]\S.*/g, ' (a folder)').replace(/\s+/g, ' ');
  return sliceWhole(`git could not list it (${said.trim() || 'git gave no reason'})`, 300);
}

// `git ls-files --stage -z`: "mode sha stage<TAB>path", each ended by NUL. Links (120000) and
// submodules (160000) are left out; a file in a merge conflict is listed once.
function parseLsFiles(text, isWin) {
  const out = new Set();
  const records = String(text).split('\0');
  if (records.pop() !== '') throw new Error('git answered with an unfinished list');
  for (const r of records) {
    const m = /^(\d{6}) [0-9a-f]+ [0-3]\t([\s\S]+)$/.exec(r);
    if (!m) throw new Error('git answered with a list the map cannot read');
    if (m[1] !== '100644' && m[1] !== '100755') continue;
    if (safeRel(m[2], isWin)) out.add(m[2]);
  }
  return [...out];
}

const depth = (rel) => rel.split('/').length;
const shallowFirst = (a, b) => depth(a) - depth(b) || (a < b ? -1 : a > b ? 1 : 0);

const NAME = (v) => typeof v === 'string' && v.trim() !== '' && v.length <= MAX_NAME;

// The page's state, checked key by key and copied, so nothing else it sends is kept.
// -> { slots, places, names, last }, or throws with the reason.
function checkState(s, rootIds) {
  if (!isObject(s) || !isObject(s.slots) || !isObject(s.places) || !isObject(s.names)) throw new Error('not a map');
  const slots = {};
  for (const [key, use] of Object.entries(s.slots)) {
    if (!SLOT_KEYS.has(key)) throw new Error('unknown place');
    if (use === null) { slots[key] = null; continue; }
    if (!isObject(use)) throw new Error('unknown project');
    const one = {};
    if (use.root !== undefined) { if (!rootIds.has(use.root)) throw new Error('a folder that was not chosen'); if (Object.values(slots).some((u) => u && u.root === use.root)) throw new Error('one folder in two places'); one.root = use.root; }
    if (use.name !== undefined) { if (!NAME(use.name)) throw new Error('a name that is empty or too long'); one.name = use.name; }
    if (one.root === undefined && one.name === undefined) throw new Error('a project with no name');
    slots[key] = one;
  }
  const places = Object.create(null);
  for (const [id, at] of Object.entries(s.places)) {
    if (!Array.isArray(at) || at.length !== 3 || !at.every(Number.isFinite)) throw new Error('a star with no place');
    places[id] = [at[0], at[1], at[2]];
  }
  const names = Object.create(null);
  for (const [id, name] of Object.entries(s.names)) {
    if (!rootIds.has(id)) continue; // a name for a folder that is no longer in the settings
    if (!NAME(name)) throw new Error('a name that is empty or too long');
    names[id] = name;
  }
  // last: the place each folder last held (optional), so its saved stars move with it when it comes back elsewhere
  const last = Object.create(null);
  if (s.last !== undefined) {
    if (!isObject(s.last)) throw new Error('not a map');
    for (const [id, key] of Object.entries(s.last)) {
      if (!rootIds.has(id)) continue; // a folder that is no longer in the settings
      if (!SLOT_KEYS.has(key)) throw new Error('unknown place');
      last[id] = key;
    }
  }
  return { slots, places, names, last };
}

function checkRoots(roots) {
  if (!Array.isArray(roots) || roots.length > MAX_ROOTS) throw new Error('its folder list is damaged');
  const seen = new Set();
  return roots.map((r) => {
    if (!isObject(r) || !NAME(r.id) || r.id.includes('/') || seen.has(r.id) || typeof r.dir !== 'string' || !r.dir || !KINDS.includes(r.kind)) throw new Error('its folder list is damaged');
    seen.add(r.id);
    return { id: r.id, dir: r.dir, kind: r.kind };
  });
}

function createBrainMap(deps) {
  const d = deps || {};
  for (const name of ['fs', 'stateFile', 'execFile', 'chooseFolder', 'getVaultDir']) {
    if (!d[name]) throw new Error(`brain-map: ${name} is required.`);
  }
  const { fs } = d;
  const fsp = fs.promises;
  const path = d.path || nodePath;
  const isWin = d.isWin === undefined ? process.platform === 'win32' : !!d.isWin;
  const now = d.now || Date.now;
  const env = gitHardening.gitEnv(d.env || process.env);
  const maxFiles = d.maxFiles || MAX_FILES;
  const vaultMax = d.vaultMax || VAULT_SCAN_MAX;
  const vaultDepth = d.vaultDepth || VAULT_DEPTH;
  const lists = new Map(); // root id -> { at, dir, files: Map(rel -> mtime seconds), error, note }
  let running = null;

  // ---- the settings file
  function load() {
    let text;
    try { text = fs.readFileSync(d.stateFile, 'utf8'); } catch (e) {
      if (e && e.code === 'ENOENT') return { roots: [], slots: {}, places: {}, names: {} };
      throw new Error(`brain-map.json cannot be read (${why(e)})`);
    }
    try {
      const s = JSON.parse(text);
      const roots = checkRoots(isObject(s) ? s.roots : null);
      return { roots, ...checkState(s, new Set(roots.map((r) => r.id))) };
    } catch (e) {
      // Never written over: it may hold the only copy of your star places.
      throw new Error(`brain-map.json is damaged (${why(e)}). It is in Mako's settings folder, beside settings.json: rename it to start a new map`);
    }
  }
  function store(state) {
    const text = JSON.stringify({ version: 1, ...state });
    if (text.length > STATE_MAX) throw new Error('the map is too big to save');
    const tmp = `${d.stateFile}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, d.stateFile);
  }

  // Is this name there, itself, no link followed? Only "there is no such name" is a no: a look that
  // failed any other way throws, so nobody reads "could not check" as "it isn't there".
  const there = (p) => fsp.lstat(p).catch((e) => { if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return null; throw e; });

  // ---- the lists of names
  function git(dir) {
    return new Promise((resolve, reject) => {
      const done = (err, stdout, stderr) => {
        if (!err) return resolve(String(stdout));
        if (err.killed) return reject(new Error('git took too long'));
        const said = String(stderr || '').trim().split(/\r?\n/)[0];
        reject(new Error(gitSaid(said || (err.code === undefined || err.code === null ? 'git stopped' : `git stopped with ${err.code}`), dir)));
      };
      try { d.execFile('git', ['-C', dir, ...LS_ARGS], { encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_BUFFER, windowsHide: true, env }, done); }
      catch (e) { reject(new Error(`git could not start (${why(e)})`)); }
    });
  }
  // A vault's .md notes, or (every = true) a plain folder's files: names only, the same limits. Folder
  // level by folder level, so the names found before the count runs out are the least buried ones.
  async function notes(dir, every = false) {
    const out = [];
    const queue = [{ rel: '', deep: 0 }];
    let more = false, unread = 0, tooDeep = 0, links = 0, repos = 0;
    // No name from inside a git project one level or more below, so no untracked or ignored file's name
    // reaches the map. A plain folder isn't one itself either (it became one after it was added); a
    // vault may be: git keeps Blue's.
    const isRepo = async (rel) => !!(await there(path.join(dir, ...rel.split('/').filter(Boolean), '.git')));
    if (every) {
      let repo;
      try { repo = await isRepo(''); } catch (e) { throw new Error(`it cannot be checked for a git project (${why(e)})`); }
      if (repo) throw new Error('it is a git project now: take it off the map and add it again');
    }
    for (let i = 0; i < queue.length && !more; i++) {
      const { rel, deep } = queue[i];
      let entries;
      try { entries = await fsp.readdir(path.join(dir, ...rel.split('/').filter(Boolean)), { withFileTypes: true }); }
      catch (e) { if (!rel) throw new Error(`the folder cannot be read (${why(e)})`); unread++; continue; }
      for (const ent of entries) {
        if (ent.name.startsWith('.')) continue;
        if (ent.isSymbolicLink()) { links++; continue; }
        const child = rel ? `${rel}/${ent.name}` : ent.name;
        if (!safeRel(child, isWin)) continue;
        if (ent.isDirectory()) {
          let repo = false;
          // Can't tell whether it is a git project: left off and counted, never listed.
          try { repo = await isRepo(child); } catch { unread++; continue; }
          if (repo) repos++; else if (deep < vaultDepth) queue.push({ rel: child, deep: deep + 1 }); else tooDeep++;
        }
        else if (ent.isFile() && (every || /\.md$/i.test(ent.name))) out.push(child);
        if (out.length > vaultMax) { more = true; break; }
      }
    }
    // Nothing found but something left out is not an empty vault.
    if (!out.length && unread) throw new Error(`none of its ${every ? 'files' : 'notes'} could be read`);
    if (!out.length && (links || tooDeep || repos)) throw new Error(`no ${every ? 'file' : 'note'} in it can be reached: links to other places, very deep folders and git projects are left out`);
    const n = (count, one, many) => (count ? [`${count} ${count === 1 ? one : many}`] : []);
    return { names: out, more, notes: [...n(unread, 'folder in it could not be read.', 'folders in it could not be read.'),
      ...n(tooDeep, 'folder is too many levels down and is left off.', 'folders are too many levels down and are left off.'),
      ...n(links, 'link to another place is not followed.', 'links to other places are not followed.'),
      ...n(repos, 'git project inside it is left off: add it as a project of its own.', 'git projects inside it are left off: add each as a project of its own.')] };
  }
  async function realFolder(dir) {
    if (isNetworkPath(dir) || !path.isAbsolute(dir)) throw new Error('it is not a folder on this PC');
    let real;
    try { real = await fsp.realpath(dir); } catch (e) { throw new Error(e && e.code === 'ENOENT' ? 'its folder is not there' : `the folder cannot be read (${why(e)})`); }
    if (isNetworkPath(real)) throw new Error('it is not a folder on this PC');
    if (!(await fsp.stat(real)).isDirectory()) throw new Error('it is not a folder');
    return real;
  }
  async function listRoot(root) {
    const dir = await realFolder(root.dir);
    if (path.relative(root.dir, dir) !== '') throw new Error('its folder is now a link to another place');
    const { names, more, notes: said } = root.kind === 'vault' ? await notes(dir) : root.kind === 'folder' ? await notes(dir, true) : { names: parseLsFiles(await git(dir), isWin), more: false, notes: [] };
    if (root.kind === 'git' && !names.length) { // files git doesn't track are not "nothing in it yet"
      let inside;
      try { inside = await fsp.readdir(dir); } catch (e) { throw new Error(`the folder cannot be read (${why(e)})`); }
      if (inside.some((n) => n !== '.git')) throw new Error('git tracks no file in it that the map can show: files git does not track are left off');
    }
    const all = names.sort(shallowFirst);
    const kept = all.slice(0, maxFiles);
    const files = new Map();
    for (let i = 0; i < kept.length; i += 64) {
      const part = kept.slice(i, i + 64);
      const stats = await Promise.all(part.map((rel) => fsp.lstat(path.join(dir, ...rel.split('/'))).catch((e) => {
        if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return null; // tracked, but deleted on disk
        throw new Error(`a file in it cannot be read (${why(e)})`);
      })));
      part.forEach((rel, k) => { if (stats[k] && stats[k].isFile()) files.set(rel, Math.floor(stats[k].mtimeMs / 1000)); });
    }
    const left = all.length - kept.length;
    const what = root.kind === 'vault' ? 'notes' : 'files';
    const note = [...(more ? [`It holds more than ${vaultMax} ${what}: Mako stopped counting there and shows the ${kept.length} least buried.`] : left ? [`${left} more files are left off the map, to keep it fast.`] : []), ...said].join(' ');
    return { dir, kind: root.kind, files, note, error: '' };
  }
  const onMap = (state) => { const ids = new Set(Object.values(state.slots).map((u) => u && u.root)); return state.roots.filter((r) => ids.has(r.id)); };
  // Lists every project on the map whose list is older than FRESH_MS, one after the other, and
  // forgets the ones taken off it. Calls that overlap wait for the run in progress, then check again.
  async function refresh(state) {
    while (running) await running;
    const want = onMap(state);
    for (const id of [...lists.keys()]) if (!want.some((r) => r.id === id)) lists.delete(id);
    const old = want.filter((r) => { const l = lists.get(r.id); return !l || now() - l.at >= FRESH_MS; });
    if (!old.length) return;
    running = (async () => {
      for (const root of old) {
        let l;
        try { l = await listRoot(root); } catch (e) { l = { dir: null, files: new Map(), note: '', error: why(e) }; }
        lists.set(root.id, { ...l, at: now() });
      }
    })();
    try { await running; } finally { running = null; }
  }

  async function data() {
    try {
      const state = load();
      await refresh(state);
      const files = [];
      const roots = state.roots.map(({ id, kind }, i) => {
        const l = lists.get(id);
        if (!l) return { id, kind }; // not on the map, so not read: no error and no files, and the page must not call it empty
        for (const [rel, at] of l.files) files.push([i, rel, at]);
        return { id, kind, error: l.error, note: l.note };
      });
      const stamp = crypto.createHash('sha256').update(JSON.stringify([roots, files])).digest('hex');
      return { ok: true, roots, files, stamp, state: { slots: state.slots, places: state.places, names: state.names, last: state.last } };
    } catch (e) { return { ok: false, error: why(e) }; }
  }

  // forget (optional): folders the page lets go of (S98, #848). Only folders off the map; each leaves
  // the list with its name, its last place and its stars' places. Its files are never touched.
  function save(next) {
    try {
      let { roots } = load();
      const forget = isObject(next) && next.forget !== undefined ? next.forget : [];
      if (!Array.isArray(forget) || forget.length > MAX_ROOTS || !forget.every((id) => typeof id === 'string' && roots.some((r) => r.id === id))) throw new Error('a folder to forget that is not in the list');
      if (forget.length && isObject(next.slots) && Object.values(next.slots).some((u) => isObject(u) && forget.includes(u.root))) throw new Error('a folder to forget is still on the map');
      roots = roots.filter((r) => !forget.includes(r.id));
      const state = checkState(next, new Set(roots.map((r) => r.id)));
      for (const k of Object.keys(state.places)) if (forget.some((id) => k.startsWith(`${id}/`))) delete state.places[k];
      store({ roots, ...state });
      for (const id of forget) lists.delete(id);
      return { ok: true };
    } catch (e) { return { ok: false, error: why(e) }; }
  }

  // ---- one file, to read only
  const no = (error) => ({ ok: false, error });
  async function file(id) {
    if (typeof id !== 'string' || id.length > 2000) return no('This file is not on the map.');
    const cut = id.indexOf('/');
    const rel = id.slice(cut + 1);
    let list;
    try {
      const state = load();
      await refresh(state);
      list = cut > 0 ? lists.get(id.slice(0, cut)) : null;
    } catch (e) { return no(`The map could not read its settings: ${why(e)}`); }
    if (list && list.error) return no(`Mako could not read this project: ${list.error}`);
    if (!list || !list.files.has(rel)) return no('This file is not on the map.');
    if (list.kind === 'folder') return no('This project is a plain folder, not a git project or a vault, so the map shows its files\' names only and does not open them.');
    if (isSecretName(rel) || SECRET_FOLDER.test(list.dir)) return no('This file may hold a key or a password, so the map does not open it.');
    const full = path.join(list.dir, ...rel.split('/'));
    // The real path must be this very path: a link anywhere on the way leads somewhere else.
    const inPlace = async () => path.relative(await fsp.realpath(full), full) === '';
    let handle;
    try {
      if (!(await inPlace())) return no('This is a link to another place, so it is not opened.');
      const before = await fsp.lstat(full, { bigint: true });
      if (!before.isFile()) return no('This is not a file.');
      handle = await fsp.open(full, 'r');
      const st = await handle.stat({ bigint: true });
      if (!st.isFile() || st.ino !== before.ino || st.dev !== before.dev || !(await inPlace())) return no('This file changed while it was being opened. Try again.');
      const size = Number(st.size);
      const buf = Buffer.alloc(Math.min(size, PREVIEW_MAX));
      let got = 0;
      while (got < buf.length) {
        const { bytesRead } = await handle.read(buf, got, buf.length - got, got);
        if (!bytesRead) break;
        got += bytesRead;
      }
      const text = buf.subarray(0, got);
      if (text.subarray(0, 8000).includes(0)) return no('This is not a text file, so there is no preview.');
      return { ok: true, text: text.toString('utf8') + (size > PREVIEW_MAX ? '\n\n[Only the first part is shown.]' : '') };
    } catch (e) {
      return no(e && (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? 'This file is no longer there.' : `This file could not be read (${why(e)}).`);
    } finally {
      if (handle) await handle.close().catch(() => {}); // the answer above stands; there is nothing left to do with it
    }
  }

  // ---- a new folder, only from the folder window
  async function kindOf(dir) {
    // Up from the picked folder: the nearest git project decides before a vault around it does, so a git
    // project in a vault, or one opened in Obsidian, shows its tracked files only. The vault Mako is set
    // to is a vault even though git keeps it.
    const set = d.getVaultDir();
    const vault = set ? await fsp.realpath(set).catch(() => set) : '';
    const look = async (at, name, what) => {
      try { return await there(path.join(at, name)); } catch (e) {
        // The picked folder itself must be known; one above it that can't be looked into stops nothing.
        if (at === dir) throw new Error(`it cannot be checked for a ${what} (${why(e)})`);
        return null;
      }
    };
    let obsidian = false;
    for (let at = dir; ; at = path.dirname(at)) { // a vault, or a topic folder inside one
      if (vault && path.relative(vault, at) === '') return 'vault';
      if (await look(at, '.git', 'git project')) { obsidian = false; break; }
      const st = await look(at, '.obsidian', 'vault');
      if (st && st.isDirectory()) obsidian = true;
      if (path.dirname(at) === at) break;
    }
    if (obsidian) return 'vault';
    try { parseLsFiles(await git(dir), isWin); } catch (e) {
      // Blue, 2026-12-23 (Q40): any folder is a project. Only git's own "not a git repository" makes it
      // a plain folder; any other git failure (git missing, an untrusted owner) is still named.
      // A folder that holds .git is never drawn as a plain folder, even if git can't read it: that would
      // show the names of its untracked and ignored files.
      if (!/not a git project/.test(why(e))) throw e;
      let own;
      try { own = await there(path.join(dir, '.git')); } catch (x) { throw new Error(`it cannot be checked for a git project (${why(x)})`); }
      if (!own) return 'folder';
      throw e;
    }
    return 'git';
  }
  async function addFolder() {
    try {
      const picked = await d.chooseFolder();
      if (!picked) return { ok: false, cancelled: true };
      const dir = await realFolder(picked);
      const base = path.basename(dir);
      if (!base) return no('Choose a folder, not a whole drive.');
      let kind;
      try { kind = await kindOf(dir); } catch (e) { return no(`That folder cannot join the map: ${why(e)}.`); }
      const state = load(); // read after the window closed: the page may have saved meanwhile
      const same = state.roots.find((r) => path.relative(r.dir, dir) === '');
      if (same) return { ok: true, id: same.id, kind: same.kind };
      if (state.roots.length >= MAX_ROOTS) return no(`The map keeps at most ${MAX_ROOTS} folders.`);
      const stem = sliceWhole(base, MAX_NAME - 4);
      let id = stem;
      for (let n = 2; state.roots.some((r) => r.id.toLowerCase() === id.toLowerCase()); n++) id = `${stem}-${n}`;
      state.roots.push({ id, dir, kind });
      store(state);
      return { ok: true, id, kind };
    } catch (e) { return no(`That folder could not be added: ${why(e)}`); }
  }

  // "Find its folder again": a project whose folder can't be read gets a new folder from the same
  // window. The root keeps its id, so its place on the shark, its stars' places and its name stay. A
  // folder already on the map (as another root) is refused.
  async function relink(id) {
    try {
      const first = load();
      if (!first.roots.some((r) => r.id === id)) return no('That project has no folder on the map.');
      const picked = await d.chooseFolder();
      if (!picked) return { ok: false, cancelled: true };
      const dir = await realFolder(picked);
      if (!path.basename(dir)) return no('Choose a folder, not a whole drive.');
      let kind;
      try { kind = await kindOf(dir); } catch (e) { return no(`That folder cannot join the map: ${why(e)}.`); }
      const state = load(); // read after the window closed: the page may have saved meanwhile
      const root = state.roots.find((r) => r.id === id);
      if (!root) return no('That project has no folder on the map.');
      const other = state.roots.find((r) => r.id !== id && path.relative(r.dir, dir) === '');
      if (other) return no('That folder is on the map already, as another project.');
      root.dir = dir; root.kind = kind;
      store(state);
      lists.delete(id); // read again at once, from the new folder
      return { ok: true, id, kind };
    } catch (e) { return no(`That folder could not be linked: ${why(e)}`); }
  }

  return { data, save, file, addFolder, relink };
}

module.exports = { createBrainMap, KINDS, parseLsFiles, checkState, safeRel, isSecretName, FRESH_MS, PREVIEW_MAX, MAX_FILES, MAX_ROOTS, LS_ARGS, SLOT_KEYS };
