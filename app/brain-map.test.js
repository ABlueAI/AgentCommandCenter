'use strict';
// Run: node app/brain-map.test.js
//
// S98: the main-process half of the brain map (brain-map.js) over real folders and real git, plus the
// map's own star-building code (renderer/brain-map/data.js). Every name is made up. The real window is
// checked in brain-map-app.test.js.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const helpers = require('./helper-programs.js');
const B = require('./brain-map.js');

let passed = 0, failed = 0;
function assert(cond, label, detail) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}${detail === undefined ? '' : ` (got ${JSON.stringify(detail)})`}\n`); failed++; }
}
// .native: the temp folder on GitHub's Windows runners is a short name (RUNNER~1), which it spells out.
const top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'mako brain map ')));
const git = (dir, ...args) => helpers.execFileSync(helpers.path('git'), ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (rel, text = 'x\n') => { const f = path.join(top, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const repo = (name, files) => { for (const f of files) put(`${name}/${f}`); const dir = path.join(top, name); git(dir, 'init', '-q'); if (files.length) git(dir, 'add', '-A'); return dir; };

let n = 0;
// A map over its own settings file. `ran` records every program it starts.
function map(over = {}) {
  const ran = [];
  const stateFile = over.stateFile || path.join(top, `state-${++n}.json`);
  const clock = { t: 1_000_000 };
  const m = B.createBrainMap({
    fs, stateFile, now: () => clock.t, getVaultDir: () => over.vault || '', chooseFolder: async () => m.next,
    execFile: (file, args, opts, cb) => { ran.push([file, args, opts]); return helpers.execFile(helpers.path('git'), args, opts, cb); }, ...over.deps,
  });
  return Object.assign(m, { ran, stateFile, clock, next: null });
}
const seed = (m, roots, slots) => fs.writeFileSync(m.stateFile, JSON.stringify({ version: 1, roots, slots: slots || Object.fromEntries(roots.map((r, i) => [[...B.SLOT_KEYS][i], { root: r.id }])), places: {}, names: {} }));
const names = (d) => d.files.map((f) => f[1]);

async function main() {
  // ---- names from git
  const L = (mode, p, stage = 0) => `${mode} ${'a'.repeat(40)} ${stage}\t${p}\0`;
  const parsed = B.parseLsFiles(L(100644, 'a b.txt') + L(100755, 'run.sh') + L(120000, 'link') + L(160000, 'sub') + L(100644, 'c.txt', 1) + L(100644, 'c.txt', 2) + L(100644, 'node_modules/x.js') + L(100644, 'é\nx'), false);
  assert(JSON.stringify(parsed) === JSON.stringify(['a b.txt', 'run.sh', 'c.txt', 'é\nx']), 'links, submodules and node_modules are left out, a conflicted file counts once', parsed);
  for (const bad of ['garbage\0', '100644 abc 0\tx', 'x']) { let threw = false; try { B.parseLsFiles(bad, false); } catch { threw = true; } assert(threw, `an answer that is not git's list is refused, never read as empty (${JSON.stringify(bad)})`); }
  assert(B.parseLsFiles('', false).length === 0, 'an empty list is an empty project');
  for (const bad of ['../x', 'a/../../x', '/etc/x', 'a//b', '.git/config', 'a/.GIT/x', './x', '', 'a\0b']) assert(!B.safeRel(bad, false), `not a safe name: ${JSON.stringify(bad)}`);
  for (const bad of ['a\\..\\..\\x', 'C:x', 'a.txt:stream']) assert(!B.safeRel(bad, true) && B.safeRel(bad, false), `not a safe name on Windows: ${bad}`);
  for (const s of ['.env', 'x/.env.local', 'k/server.PEM', 'id_rsa', 'secrets.json', 'a/.npmrc', '.ssh/config', '.mcp.json', 'my.kdbx', '.aws/x', '.azure/x', 'a/.gnupg/x', 'Passwords.md', 'my password.txt', 'api-key.txt', 'apiKeys.json', 'API keys.md', 'client_secret.json', 'credentials-prod.json', 'Notes/gh token.md', 'service-account.json', 'recovery codes.txt', 'prod.env', '.envrc']) assert(B.isSecretName(s), `a key or password by its name: ${s}`);
  for (const s of ['README.md', 'AGENTS.md', 'src/monkey.js', 'envelope.md', 'keyboard.md', 'monkeys.md', 'token-usage.js', 'app/password-box.css', 'secretary.md', 'Key ideas.md']) assert(!B.isSecretName(s), `not one: ${s}`);

  // Common variants: a copy or backup of a key file, other tools' key files, and the words people use (#848's security check).
  for (const s of ['server.key.bak', 'server.pem.txt', 'k/server.pem.old', 'id_rsa.bak', 'id_ed25519 - Copy', 'id_rsa (1)', '.env~', '.npmrc.save', 'secrets.json.bak.1', 'authkey.p8', 'a.gpg', 'a.asc', 'old.kdb', 'home.ovpn', 'x.tfstate', 'x.tfstate.backup', 'prod.tfvars', '.pgpass', '_netrc', '.s3cfg', '.boto', '.vault_pass', '.dockercfg', 'kubeconfig', 'wallet.dat', '.docker/config.json', '.kube/config', 'auth.json', 'keyfile.json', 'ssh_host_rsa_key', 'deploy_key', 'privkey.txt', 'sshkey.md', 'SSH key.txt', 'master key.md', 'wi-fi key.txt', 'rootkey.csv', 'keys.txt', 'Key.md', 'pwd.txt', 'my-pwds.md', 'Passwort.txt', 'mysecret.txt', 'mytoken.txt', 'logins.csv', 'Login details.md', 'backup codes.txt', '2FA codes.md', 'PIN codes.md', 'otp secret.txt', 'mnemonic.txt', 'connection string.txt', 'connectionStrings.config']) assert(B.isSecretName(s), `a key or password file: ${s}`);
  for (const s of ['copy.md', 'README.md.bak', 'notes (1).md', 'keynote.md', 'hotkeys.md', 'Key.js', 'login.html', 'login page.md', 'pinboard.md', 'author.json', 'Answer key ideas.md', 'code-signing.md', 'donkey.md', 'forward.md', 'docker/config.json', 'mnemonics.md', 'package.json', 'keys/README.md']) assert(!B.isSecretName(s), `not one: ${s}`);

  // ---- a git project
  const light = repo('lighthouse', ['README.md', 'docs/a.md', 'docs/deep/er/b.md', 'gone.txt', '.env']);
  put('lighthouse/loose.txt'); fs.unlinkSync(path.join(light, 'gone.txt'));
  let m = map();
  assert((await m.data()).ok === true && (await m.data()).files.length === 0 && !fs.existsSync(m.stateFile), 'with no settings file the map is new and empty, and reading writes nothing');
  m.next = light;
  let r = await m.addFolder();
  assert(r.ok && r.id === 'lighthouse' && r.kind === 'git', 'a picked git project joins under its folder\'s name', r);
  let d = await m.data();
  assert(d.roots.length === 1 && d.files.length === 0 && !JSON.stringify(d).includes(JSON.stringify(light).slice(1, -1)), 'until it is on the map its files are not listed, and the page never gets its path');
  assert((await m.file('lighthouse/README.md')).ok === false, 'nor read');
  assert(m.save({ slots: { head: { root: 'lighthouse' } }, places: { 'lighthouse/docs': [1, 2, 3] }, names: { lighthouse: 'Lighthouse' } }).ok, 'the page saves its state');
  d = await m.data();
  assert(names(d).join() === '.env,README.md,docs/a.md,docs/deep/er/b.md', 'tracked files only, shallow first; one deleted on disk is left out', names(d));
  assert(d.files[0][0] === 0 && Math.abs(d.files[0][2] - Date.now() / 1000) < 600 && d.state.names.lighthouse === 'Lighthouse' && d.state.places['lighthouse/docs'][2] === 3, 'with their dates, and the state it saved');
  assert(m.ran.every(([f, a]) => f === 'git' && a.slice(2).join(' ') === B.LS_ARGS.join(' ')), 'the only program it starts is git ls-files');
  const env = m.ran[0][2].env;
  assert(env.GIT_ALLOW_PROTOCOL === 'none' && env.GIT_OPTIONAL_LOCKS === '0' && !Object.keys(env).some((k) => /TOKEN|KEY$/i.test(k)), 'with git-hardening\'s small environment');
  const before = m.ran.length;
  put('lighthouse/new.md'); git(light, 'add', 'new.md');
  assert(!names(await m.data()).includes('new.md') && m.ran.length === before, 'a list is kept for a while');
  m.clock.t += B.FRESH_MS;
  const [x, y] = await Promise.all([m.data(), m.data()]);
  assert(names(x).includes('new.md') && x.stamp === y.stamp && x.stamp !== d.stamp && m.ran.length === before + 1, 'then read again, once, however many ask', m.ran.length - before);
  assert((await m.file('lighthouse/README.md')).text === 'x\n', 'a file on the map is read');
  for (const id of ['lighthouse/loose.txt', 'lighthouse/../lighthouse/README.md', 'lighthouse', '/README.md', '', 5, null, `lighthouse/${'a'.repeat(3000)}`, 'other/README.md']) assert((await m.file(id)).ok === false, `not on the map: ${JSON.stringify(id).slice(0, 50)}`);
  assert(/key or a password/.test((await m.file('lighthouse/.env')).error), 'a key file is not opened');
  fs.unlinkSync(path.join(light, 'new.md'));
  assert(/no longer there/.test((await m.file('lighthouse/new.md')).error), 'a file that went away says so');
  put('lighthouse/new.md', ''); assert((await m.file('lighthouse/new.md')).text === '', 'an empty file is empty, not an error');
  assert(m.save({ slots: { head: null }, places: {}, names: {} }).ok && (await m.file('lighthouse/README.md')).ok === false, 'taken off the map, its files are no longer read');

  // ---- links
  put('elsewhere/secret.txt', 'private');
  const boat = repo('paper-boat', ['a/one.txt', 'b.txt']);
  m = map(); seed(m, [{ id: 'paper-boat', dir: boat, kind: 'git' }]); await m.data();
  fs.rmSync(path.join(boat, 'a'), { recursive: true });
  put('elsewhere/one.txt', 'private');
  fs.symlinkSync(path.join(top, 'elsewhere'), path.join(boat, 'a'), 'junction');
  r = await m.file('paper-boat/a/one.txt');
  assert(!r.ok && /link to another place/.test(r.error), 'a file behind a folder link is refused', r);
  let fileLink = true; fs.unlinkSync(path.join(boat, 'b.txt'));
  try { fs.symlinkSync(path.join(top, 'elsewhere', 'secret.txt'), path.join(boat, 'b.txt')); } catch { fileLink = false; } // Windows needs a right to make one
  // GitHub's Windows runners may make links, so there a skip would hide a lost check.
  if (!fileLink) { process.stdout.write('  - skipped: this PC may not make a file link, so two checks on one did not run\n'); assert(process.env.GITHUB_ACTIONS !== 'true', 'a file link could be made on the CI machine'); }
  if (fileLink) { r = await m.file('paper-boat/b.txt'); assert(!r.ok && /link to another place/.test(r.error), 'a file that became a link is refused', r); m.clock.t += B.FRESH_MS; assert(!names(await m.data()).includes('b.txt'), 'and leaves the map at the next read'); }
  fs.renameSync(boat, `${boat}-real`); fs.symlinkSync(path.join(top, 'elsewhere'), boat, 'junction'); m.clock.t += B.FRESH_MS;
  d = await m.data();
  assert(d.files.length === 0 && /now a link/.test(d.roots[0].error), 'a project whose whole folder became a link is not followed', d.roots[0]);
  r = await m.file('paper-boat/b.txt');
  assert(/could not read this project: its folder is now a link/.test(r.error), 'and opening one of its stars gives that reason', r);
  { // the chosen folder is itself one that holds keys
    const dir = repo('.ssh', ['config-notes.md']); m = map(); seed(m, [{ id: 'keys', dir, kind: 'git' }]);
    assert(/key or a password/.test((await m.file('keys/config-notes.md')).error), 'nothing is opened when the picked folder is itself a key folder');
  }
  { // the file is swapped between the check and the opening
    const dir = repo('swap', ['s.txt']);
    const other = put('elsewhere/other.txt', 'private');
    const fsp = { ...fs.promises, open: async (f, ...a) => { fs.unlinkSync(f); fs.copyFileSync(other, f); return fs.promises.open(f, ...a); } };
    // keep the first file's number in use, so the new one cannot be given it
    fs.linkSync(path.join(dir, 's.txt'), path.join(top, 'held'));
    m = map({ deps: { fs: { ...fs, promises: fsp } } }); seed(m, [{ id: 'swap', dir, kind: 'git' }]);
    r = await m.file('swap/s.txt');
    assert(!r.ok && /changed while/.test(r.error), 'a file swapped while it is being opened is refused', r);
  }

  // ---- a vault
  const vault = path.join(top, 'garden');
  for (const f of ['Hello.md', 'Roses/red.md', 'Roses/Old/blue.MD', 'pic.jpg', '.obsidian/app.json', '.trash/x.md', 'node_modules/y.md']) put(`garden/${f}`);
  fs.symlinkSync(path.join(top, 'elsewhere'), path.join(vault, 'Linked'), 'junction');
  m = map(); m.next = vault; r = await m.addFolder();
  assert(r.ok && r.kind === 'vault', 'a folder with .obsidian is a vault', r);
  m.next = path.join(vault, 'Roses'); r = await m.addFolder();
  assert(r.ok && r.kind === 'vault' && r.id === 'Roses', 'a topic folder inside it can be a project of its own', r);
  m.save({ slots: { head: { root: 'garden' }, top: { root: 'Roses' } }, places: {}, names: {} });
  d = await m.data();
  assert(d.files.map((f) => `${f[0]}:${f[1]}`).join() === '0:Hello.md,0:Roses/red.md,0:Roses/Old/blue.MD,1:red.md,1:Old/blue.MD', 'its notes only: no dot folder, picture, link or node_modules', d.files);
  assert(d.roots[0].note === '1 link to another place is not followed.' && d.roots[1].note === '', 'and the link left out is counted out loud', d.roots);
  assert(m.ran.length === 0, 'and git is not started for it');
  const bare = path.join(top, 'plain-vault'); put('plain-vault/n.md');
  m = map({ vault: bare }); m.next = bare; assert((await m.addFolder()).kind === 'vault', 'so is the vault folder Mako is set to');
  put('plain-vault/Topic/t.md'); put('plain-vault-2/n.md');
  m.next = path.join(bare, 'Topic'); assert((await m.addFolder()).kind === 'vault', 'and a topic in it');
  for (const p of [top, `${bare}-2`]) { m.next = p; r = await m.addFolder(); assert(r.ok && r.kind === 'folder', `but its parent or a folder beside it is a plain folder, not a vault: ${path.basename(p).slice(0, 14)}`, r); }
  { // one folder in it can't be read
    const fsp = { ...fs.promises, readdir: async (f, ...a) => { if (path.basename(f) === 'Old') throw Object.assign(new Error('no'), { code: 'EACCES' }); return fs.promises.readdir(f, ...a); } };
    m = map({ deps: { fs: { ...fs, promises: fsp } } }); seed(m, [{ id: 'garden', dir: vault, kind: 'vault' }]);
    d = await m.data(); assert(d.files.length === 2 && /1 folder in it could not be read/.test(d.roots[0].note), 'a folder in it that cannot be read is counted out loud', d.roots[0]);
  }

  { // nothing but folders that can't be read is not an empty vault
    put('locked/.obsidian/x.json'); put('locked/In/a.md');
    const fsp = { ...fs.promises, readdir: async (f, ...a) => { if (path.basename(f) === 'In') throw Object.assign(new Error('no'), { code: 'EACCES' }); return fs.promises.readdir(f, ...a); } };
    m = map({ deps: { fs: { ...fs, promises: fsp } } }); seed(m, [{ id: 'locked', dir: path.join(top, 'locked'), kind: 'vault' }]);
    d = await m.data(); assert(/none of its notes could be read/.test(d.roots[0].error), 'a vault whose every folder is locked is an error, not an empty project', d.roots[0]);
  }
  m = map({ deps: { vaultDepth: 1 } }); seed(m, [{ id: 'garden', dir: vault, kind: 'vault' }]); d = await m.data();
  assert(names(d).join() === 'Hello.md,Roses/red.md' && /^1 folder is too many levels down/.test(d.roots[0].note), 'folders too deep are left off, and called that', d.roots[0]);
  m = map({ deps: { vaultMax: 2 } }); seed(m, [{ id: 'garden', dir: vault, kind: 'vault' }]); d = await m.data();
  assert(!d.roots[0].error && names(d).includes('Hello.md') && /more than 2 notes/.test(d.roots[0].note), 'a vault with too many notes shows the ones Mako counted, and says it stopped', [names(d), d.roots[0]]);
  { // untracked notes of a git project never reach the map through a vault (#848's last look)
    put('garden2/top.md'); put('garden2/.obsidian/app.json'); repo('garden2/code', ['README.md']); put('garden2/code/private.md'); put('garden2/code/Sub/also-private.md');
    const g2 = path.join(top, 'garden2');
    m = map(); seed(m, [{ id: 'g2', dir: g2, kind: 'vault' }]); d = await m.data();
    assert(names(d).join() === 'top.md' && /1 git project inside it is left off/.test(d.roots[0].note), 'a git project inside a vault is left off, and named', [names(d), d.roots[0]]);
    assert(!(await m.file('g2/code/private.md')).ok, 'and none of its files opens through the vault');
    for (const [vaultDir, how] of [[null, 'an Obsidian vault'], [g2, 'the vault Mako is set to']]) for (const sub of ['code', 'code/Sub']) {
      m = map({ vault: vaultDir }); m.next = path.join(g2, ...sub.split('/')); r = await m.addFolder();
      assert(r.ok && r.kind === 'git', `a git project, or a folder in it, picked inside ${how} is a git project (${sub})`, r);
    }
    const noted = repo('noted', ['README.md']); put('noted/.obsidian/app.json'); put('noted/private.md'); put('noted/docs/.obsidian/app.json'); put('noted/docs/x.md');
    m = map(); m.next = noted; r = await m.addFolder();
    assert(r.ok && r.kind === 'git', 'a git project opened in Obsidian stays a git project', r);
    m.save({ slots: { head: { root: 'noted' } }, places: {}, names: {} });
    assert(names(await m.data()).join() === 'README.md', 'so only its tracked files show');
    m = map(); m.next = path.join(noted, 'docs'); r = await m.addFolder();
    assert(r.ok && r.kind === 'git', 'and so does a notes folder inside a git project', r);
    m = map({ vault: noted }); m.next = noted; r = await m.addFolder();
    assert(r.ok && r.kind === 'vault', 'but the vault Mako is set to is a vault, also when git keeps it', r);
  }

  // ---- what can't be read says so
  const plain = path.join(top, 'plain'); put('plain/a.txt');
  { // Blue, 2026-12-23 (Q40): any folder is a project. A plain folder shows its names only, under the vault's limits.
    for (const f of ['Sub/b.txt', 'Sub/Deeper/c.log', '.hidden/d.txt', 'node_modules/e.js', '.f.txt']) put(`plain/${f}`);
    let lk = false; try { fs.symlinkSync(path.join(top, 'elsewhere'), path.join(plain, 'Linked'), 'junction'); lk = true; } catch { /* no links on this machine: the count below is skipped */ }
    m = map(); m.next = plain; r = await m.addFolder();
    assert(r.ok && r.kind === 'folder' && r.id === 'plain', 'a folder that is neither git nor a vault joins the map as a plain folder', r);
    m.save({ slots: { head: { root: 'plain' } }, places: {}, names: {} });
    d = await m.data();
    assert(names(d).sort().join() === 'Sub/Deeper/c.log,Sub/b.txt,a.txt' && d.roots[0].kind === 'folder' && !d.roots[0].error, 'its files, names only: no dot entry, node_modules or link', d);
    if (lk) assert(/1 link to another place is not followed/.test(d.roots[0].note), 'and the link left out is counted out loud', d.roots[0]);
    r = await m.file('plain/a.txt');
    assert(!r.ok && /plain folder/.test(r.error) && /names only/.test(r.error), 'a plain folder\'s file does not open, and says why', r);
    m = map({ deps: { vaultDepth: 1 } }); seed(m, [{ id: 'plain', dir: plain, kind: 'folder' }]); d = await m.data();
    assert(!names(d).includes('Sub/Deeper/c.log') && /too many levels down/.test(d.roots[0].note), 'the depth cap holds for it', d.roots[0]);
    m = map({ deps: { vaultMax: 1 } }); seed(m, [{ id: 'plain', dir: plain, kind: 'folder' }]); d = await m.data();
    assert(!d.roots[0].error && names(d).includes('a.txt') && /more than 1 files/.test(d.roots[0].note), 'and the count cap: it shows what it counted and says so', [names(d), d.roots[0]]);
    { // past the count, the least buried files are the ones kept (#848's last look)
      for (const f of ['A/B/C/1.txt', 'A/B/C/2.txt', 'A/B/C/3.txt', 'A/x.txt', 'Z/y.txt', 'z.txt']) put(`buried/${f}`);
      m = map({ deps: { vaultMax: 4, maxFiles: 3 } }); seed(m, [{ id: 'b', dir: path.join(top, 'buried'), kind: 'folder' }]); d = await m.data();
      assert(names(d).sort().join() === 'A/x.txt,Z/y.txt,z.txt' && /more than 4 files/.test(d.roots[0].note) && /3 least buried/.test(d.roots[0].note), 'a folder past the count shows its least buried files, not "cannot be read"', [names(d), d.roots[0]]);
    }
    if (lk) fs.unlinkSync(path.join(plain, 'Linked'));
    { // a git project inside a plain folder is left off, named; one that became a git project is an error
      const holder = path.join(top, 'holder'); put('holder/top.txt'); repo('holder/inner', ['tracked.txt']); put('holder/inner/ignored-secret.txt');
      m = map(); seed(m, [{ id: 'holder', dir: holder, kind: 'folder' }]); d = await m.data();
      assert(names(d).join() === 'top.txt' && /1 git project inside it is left off/.test(d.roots[0].note), 'a git project inside a plain folder is left off, and named', d.roots[0]);
      const only = path.join(top, 'only-repos'); repo('only-repos/inner', ['tracked.txt']);
      m = map(); seed(m, [{ id: 'only', dir: only, kind: 'folder' }]); d = await m.data();
      assert(/git projects/.test(d.roots[0].error) && d.files.length === 0, 'a plain folder that holds only a git project says git projects are left out', d.roots[0]);
      m = map(); seed(m, [{ id: 'inner', dir: path.join(holder, 'inner'), kind: 'folder' }]); d = await m.data();
      assert(/git project now/.test(d.roots[0].error) && d.files.length === 0, 'a plain folder that became a git project lists nothing and says why', d.roots[0]);
    }
    // A folder with .git that git can't read is named, never drawn as a plain folder.
    const broken = path.join(top, 'broken-git'); put('broken-git/x.txt'); fs.mkdirSync(path.join(broken, '.git'));
    m = map(); m.next = broken; r = await m.addFolder();
    assert(!r.ok && /not a git project/.test(r.error), 'a folder holding .git that git cannot read is refused, never a plain folder', r);
    { // "is this a git project" that can't be answered is never read as "no" (#848's security check)
      const locked = (hit, code = 'EACCES') => ({ fs: { ...fs, promises: { ...fs.promises, lstat: async (f, ...o) => { if (hit(f)) throw Object.assign(new Error('no'), { code }); return fs.promises.lstat(f, ...o); } } } });
      const dotGit = (dir) => (f) => f === path.join(dir, '.git');
      put('mixed/top.txt'); put('mixed/shut/private-name.txt'); put('mixed/open/ok.txt'); const mixed = path.join(top, 'mixed');
      m = map({ deps: locked(dotGit(plain)) }); m.next = plain; r = await m.addFolder();
      assert(!r.ok && /cannot be checked for a git project \(EACCES\)/.test(r.error) && !fs.existsSync(m.stateFile), 'a picked folder whose .git cannot be looked up is refused, never a plain folder', r);
      m = map({ deps: locked((f) => f === path.join(plain, '.obsidian'), 'EPERM') }); m.next = plain; r = await m.addFolder();
      assert(!r.ok && /cannot be checked for a vault \(EPERM\)/.test(r.error), 'nor one whose .obsidian cannot be', r);
      m = map({ deps: locked((f) => f === path.join(top, '.obsidian')) }); m.next = plain; r = await m.addFolder();
      assert(r.ok && r.kind === 'folder', 'a folder above it that cannot be looked into stops nothing', r);
      m = map({ deps: locked(dotGit(mixed)) }); seed(m, [{ id: 'mixed', dir: mixed, kind: 'folder' }]); d = await m.data();
      assert(d.files.length === 0 && /cannot be checked for a git project/.test(d.roots[0].error), 'a plain folder on the map that can no longer be checked lists nothing, and says why', d.roots[0]);
      m = map({ deps: locked(dotGit(path.join(mixed, 'shut'))) }); seed(m, [{ id: 'mixed', dir: mixed, kind: 'folder' }]); d = await m.data();
      assert(names(d).sort().join() === 'open/ok.txt,top.txt' && /^1 folder in it could not be read\.$/.test(d.roots[0].note), 'a folder inside it that cannot be checked is left off, and counted out loud', [names(d), d.roots[0]]);
    }
    // other git failures are still named, not taken for a plain folder
    m = map({ deps: { execFile: (f, a, o, cb) => cb(Object.assign(new Error('x'), { killed: true })) } }); m.next = plain; r = await m.addFolder();
    assert(!r.ok && /too long/.test(r.error), 'git failing for another reason is named, not read as a plain folder', r);
  }
  { // full of files git doesn't track is not "nothing in it yet" (#848's last look)
    const inner = path.join(repo('half', ['kept.txt']), 'drafts'); put('half/drafts/one.txt');
    m = map(); seed(m, [{ id: 'drafts', dir: inner, kind: 'git' }]); d = await m.data();
    assert(d.files.length === 0 && /git tracks no file in it/.test(d.roots[0].error), 'a folder whose files git does not track says so', d.roots[0]);
    fs.mkdirSync(path.join(top, 'bare-new')); const bareRepo = repo('bare-new', []); m = map(); seed(m, [{ id: 'new', dir: bareRepo, kind: 'git' }]); d = await m.data();
    assert(!d.roots[0].error, 'a git project with nothing in it is still just empty', d.roots[0]);
  }
  { // the place each folder last held is kept, checked like the rest
    m = map(); seed(m, [{ id: 'light', dir: light, kind: 'git' }]);
    assert(m.save({ slots: {}, places: {}, names: {}, last: { light: 'tail', gone: 'head' } }).ok && (await m.data()).state.last.light === 'tail' && !('gone' in (await m.data()).state.last), 'the last place of a chosen folder is kept, of an unknown one dropped');
    assert(m.save({ slots: {}, places: {}, names: {}, last: { light: 'moon' } }).ok === false && m.save({ slots: {}, places: {}, names: {}, last: 'x' }).ok === false, 'an unknown place or a broken list is refused');
  }
  { // forget a folder that is off the map: it leaves the list with its name, last place and stars' places (S98, #848)
    m = map(); seed(m, [{ id: 'light', dir: light, kind: 'git' }, { id: 'boat', dir: path.join(top, 'nowhere-boat'), kind: 'git' }]);
    m.save({ slots: { head: { root: 'light' } }, places: { 'boat/x': [1, 2, 3], 'light/y': [4, 5, 6] }, names: { boat: 'Paper boat', light: 'Lighthouse' }, last: { boat: 'tail' } });
    const kept = fs.readFileSync(m.stateFile, 'utf8');
    for (const bad of [{ forget: ['light'] }, { forget: ['nobody'] }, { forget: 'boat' }, { forget: [5] }]) assert(m.save({ slots: { head: { root: 'light' } }, places: {}, names: {}, ...bad }).ok === false && fs.readFileSync(m.stateFile, 'utf8') === kept, `a folder on the map, unknown or sent wrong is not forgotten, and nothing changes: ${JSON.stringify(bad)}`);
    r = m.save({ slots: { head: { root: 'light' } }, places: { 'boat/x': [1, 2, 3], 'light/y': [4, 5, 6] }, names: { boat: 'Paper boat', light: 'Lighthouse' }, last: { boat: 'tail' }, forget: ['boat'] });
    const s = JSON.parse(fs.readFileSync(m.stateFile, 'utf8'));
    assert(r.ok && s.roots.map((q) => q.id).join() === 'light' && !('boat' in s.names) && !('boat' in s.last) && !('boat/x' in s.places) && s.places['light/y'] && s.names.light === 'Lighthouse', 'a forgotten folder leaves with its name, last place and stars; the rest stays', JSON.stringify(s));
    d = await m.data(); assert(d.ok && d.roots.length === 1 && d.roots[0].id === 'light', 'the map no longer lists a forgotten folder', d.roots);
    const before = fs.readFileSync(m.stateFile, 'utf8');
    assert(m.save({ slots: { head: { root: 'light' }, tail: { root: 'light' } }, places: {}, names: {} }).ok === false && fs.readFileSync(m.stateFile, 'utf8') === before, 'one folder in two places is refused, and nothing changes');
  }
  { // "Find its folder again": the root keeps its id, place and name; a folder on the map already is refused
    const moved = repo('moved-boat', ['a.txt']);
    m = map(); seed(m, [{ id: 'boat', dir: path.join(top, 'nowhere-boat'), kind: 'git' }, { id: 'light', dir: light, kind: 'git' }]);
    m.save({ slots: { tail: { root: 'boat', name: 'Paper boat' }, head: { root: 'light' } }, places: { 'boat/x': [1, 2, 3] }, names: { boat: 'Paper boat' } });
    d = await m.data(); assert(/not there/.test(d.roots[0].error), 'a moved folder is an error first', d.roots[0]);
    m.next = light; r = await m.relink('boat');
    assert(!r.ok && /on the map already/.test(r.error), 'a folder already on the map is refused', r);
    m.next = null; assert((await m.relink('boat')).cancelled === true, 'closing the window changes nothing');
    assert((await m.relink('nobody')).ok === false, 'a project with no folder is refused');
    m.next = moved; r = await m.relink('boat');
    d = await m.data();
    const st = JSON.parse(fs.readFileSync(m.stateFile, 'utf8'));
    assert(r.ok && r.id === 'boat' && !d.roots[0].error && names(d).includes('a.txt') && st.slots.tail.root === 'boat' && st.names.boat === 'Paper boat' && JSON.stringify(st.places['boat/x']) === '[1,2,3]' && st.roots.find((q) => q.id === 'boat').dir === fs.realpathSync(moved), 'the new folder is read at once, under the same id, place, name and star places', [r, st]);
  }
  m = map(); m.next = plain;
  m.next = null; assert((await m.addFolder()).cancelled === true, 'closing the folder window is not an error');
  m.next = path.parse(top).root; assert((await m.addFolder()).ok === false, 'a whole drive is refused');
  for (const p of ['\\\\server\\share', '//server/share', 'relative']) { m.next = p; r = await m.addFolder(); assert(!r.ok && /not a folder on this PC/.test(r.error), `refused: ${p}`, r); }
  seed(m, [{ id: 'plain', dir: plain, kind: 'git' }, { id: 'gone', dir: path.join(top, 'nowhere'), kind: 'git' }, { id: 'gonev', dir: path.join(top, 'nowhere'), kind: 'vault' }]);
  d = await m.data();
  assert(/not a git project/.test(d.roots[0].error) && /not there/.test(d.roots[1].error) && /not there/.test(d.roots[2].error) && d.files.length === 0, 'each project that cannot be read carries its reason', d.roots);
  const failing = [[(f, a, o, cb) => cb(Object.assign(new Error('x'), { killed: true })), /too long/], [(f, a, o, cb) => cb(new Error('boom'), '', `fatal: detected dubious ownership in repository at '${light.replace(/\\/g, '/')}'`), /another Windows user owns/], [(f, a, o, cb) => cb(Object.assign(new Error(`Command failed: git -C ${light}`), { code: 128 }), '', `fatal: cannot change to '${light}': No such file`), /cannot change to '\(a folder\)': No such file/], [(f, a, o, cb) => cb(Object.assign(new Error('x'), { code: 128 }), '', `error: bad config line 1 in file ${light}`), /bad config line 1 in file \(a folder\)/], [(f, a, o, cb) => cb(new Error(`Command failed: git -C ${light}`), '', ''), /git stopped\)/], [() => { throw new Error('git is missing'); }, /could not start \(git is missing\)/], [(f, a, o, cb) => cb(null, 'nonsense'), /unfinished/]];
  for (const [execFile, re] of failing) { m = map({ deps: { execFile } }); seed(m, [{ id: 'lighthouse', dir: light, kind: 'git' }]); d = await m.data(); assert(re.test(d.roots[0].error) && d.files.length === 0 && !JSON.stringify(d.roots).includes('mako brain map'), `git failing is shown, with no path in it: ${re.source}`, d.roots); }

  { // a folder with an apostrophe in its name: git's quotes end early at it
    const odd = repo("o'brien", ['a.txt']);
    for (const p of [odd, odd.replace(/\\/g, '/')]) {
      m = map({ deps: { execFile: (f, a, o, cb) => cb(Object.assign(new Error('x'), { code: 128 }), '', `fatal: cannot change to '${p}': No such file`) } }); seed(m, [{ id: 'odd', dir: odd, kind: 'git' }]);
      d = await m.data(); assert(/cannot change to '\(a folder\)': No such file/.test(d.roots[0].error) && !/brien/.test(JSON.stringify(d.roots)), 'nor when the folder name has an apostrophe', d.roots);
    }
  }

  // ---- the star cap
  const big = repo('big', [...Array.from({ length: 12 }, (_, i) => `sub/f${i}.txt`), 'top.txt', '.claude/agents/one.md']);
  m = map({ deps: { maxFiles: 5 } }); seed(m, [{ id: 'big', dir: big, kind: 'git' }]); d = await m.data();
  assert(d.files.length === 5 && names(d)[0] === 'top.txt' && /^9 more files are left off the map/.test(d.roots[0].note), 'a big project shows exactly the cap, shallow files first, and says how many are left out', d.roots);

  // ---- the settings file
  for (const text of ['{ damaged', '[]', '{"roots":[{"id":"a/b","dir":"x","kind":"git"}],"slots":{},"places":{},"names":{}}', '{"roots":[],"slots":{"head":{"root":"x"}},"places":{},"names":{}}']) {
    m = map(); fs.writeFileSync(m.stateFile, text); m.next = light;
    const all = [await m.data(), m.save({ slots: {}, places: {}, names: {} }), await m.file('a/b'), await m.addFolder()];
    assert(all.every((q) => q.ok === false && /damaged/.test(q.error)) && fs.readFileSync(m.stateFile, 'utf8') === text, `a damaged settings file stops everything and is never written over (${text.slice(0, 20)})`, all);
  }
  m = map(); seed(m, [{ id: 'lighthouse', dir: light, kind: 'git' }]); const kept = fs.readFileSync(m.stateFile, 'utf8');
  const good = { slots: {}, places: {}, names: {} };
  for (const bad of [null, 1, [], {}, { ...good, slots: { nose: null } }, { ...good, slots: { head: { root: 'x' } } }, { ...good, slots: { head: {} } }, { ...good, slots: { head: { name: ' ' } } }, { ...good, slots: { head: { name: 'a'.repeat(81) } } }, { ...good, places: { a: [1, 2] } }, { ...good, places: { a: [1, 2, NaN] } }, { ...good, names: { lighthouse: 5 } }, { ...good, places: Object.fromEntries(Array.from({ length: 90000 }, (_, i) => [`lighthouse/a-long-enough-name-${i}`, [1.2345, 1.2345, 1.2345]])) }]) assert(m.save(bad).ok === false && fs.readFileSync(m.stateFile, 'utf8') === kept, `a broken save changes nothing: ${String(JSON.stringify(bad)).slice(0, 60)}`);
  assert(m.save({ ...good, roots: [{ id: 'x', dir: '/', kind: 'git' }], slots: { head: { root: 'lighthouse', dir: '/' } } }).ok && JSON.parse(fs.readFileSync(m.stateFile, 'utf8')).roots.length === 1 && !/"dir":"\/"/.test(fs.readFileSync(m.stateFile, 'utf8')), 'a folder path sent by the page is dropped');
  m = map({ stateFile: path.join(top, 'no', 'such', 'folder.json') }); r = m.save(good); assert(r.ok === false && /ENOENT/.test(r.error), 'a save that cannot be written says so', r);
  m = map(); m.next = light; await m.addFolder(); const again = await m.addFolder(); put('second/lighthouse/a.txt'); git(path.join(top, 'second', 'lighthouse'), 'init', '-q'); m.next = path.join(top, 'second', 'lighthouse'); r = await m.addFolder();
  assert(again.id === 'lighthouse' && r.id === 'lighthouse-2', 'the same folder is one project; another of the same name gets its own id', [again, r]);

  { // the page saves while the folder window is open
    const mine = map({ deps: { chooseFolder: async () => { mine.save({ slots: { fin: { name: 'Trip' } }, places: {}, names: {} }); return light; } } });
    r = await mine.addFolder(); const kept2 = JSON.parse(fs.readFileSync(mine.stateFile, 'utf8'));
    assert(r.ok && kept2.slots.fin.name === 'Trip' && kept2.roots.length === 1, 'a change saved while the folder window is open is kept', kept2);
  }

  // ---- the approved star code, with this module's answers
  const D = await import(pathToFileURL(path.join(__dirname, 'renderer', 'brain-map', 'data.js')).href);
  assert(D.SLOTS.length === B.SLOT_KEYS.size && D.SLOTS.every((s) => B.SLOT_KEYS.has(s.key)), 'both halves know the same places on the shark');
  assert(Object.keys(D.NAMES).length === 0 && Object.keys(D.FIRST).length === 0, 'no folder name is built in');
  const files = [[0, 'README.md', 1], [0, '.claude/agents/keeper.md', 1], [0, '.claude/agents/README.md', 1], ...Array.from({ length: 10 }, (_, i) => [0, `docs/plans/p${i}.md`, 1])];
  const roots = [{ id: 'lh', kind: 'git', error: '', note: 'n' }, { id: 'none', kind: 'git', error: '' }, { id: 'bad', kind: 'git', error: 'it broke' }, { id: 'new', kind: 'git' }];
  const slots = { head: { root: 'lh' }, top: { root: 'none' }, heart: { root: 'bad' }, fin: { name: 'Trip' }, tail: { root: 'unknown' }, low: { root: 'new' } };
  const places = {}; const S = D.buildStars({ roots, files }, slots, places), at = (id) => S.byId.get(id);
  assert(at('slot:top').empty && at('slot:top').tint === '#ffffff' && at('slot:fin').empty && at('slot:fin').tint === '#ffffff', 'a project with nothing in it is white');
  assert(!at('slot:heart').empty && at('slot:heart').error === 'it broke' && at('slot:heart').tint !== '#ffffff' && at('slot:tail').error && !at('slot:tail').empty, 'one that cannot be read is not');
  assert(at('slot:low').error === 'its files are not read yet' && !at('slot:low').empty, 'nor is one whose files were not read yet');
  assert(at('lh/.claude/agents/keeper.md').kind === 'agent' && at('lh/docs/plans').kind === 'folder' && !at('slot:head').error && at('slot:head').note === 'n', 'agents and folders get stars');
  const S2 = D.buildStars({ roots, files: [...files, [0, 'new/a.md', 1]] }, slots, JSON.parse(JSON.stringify(places)));
  assert(S.stars.every((s) => JSON.stringify(S2.byId.get(s.id).p) === JSON.stringify(s.p)), 'no star moves when a new one appears');
  assert(![...S.stars].some((s) => /^#(ff5b5b|ffb340|4fe08a|f00|0f0)/i.test(s.tint)), 'no star has a task\'s red, amber or green');
}

{ // the map's frame rates are shark-shape.js's FRAME_RATES, word for word
  const mapRates = /const RATES = (\[[^\]]*\]);/.exec(fs.readFileSync(path.join(__dirname, 'renderer', 'brain-map', 'map.js'), 'utf8'));
  const shapeRates = /const FRAME_RATES = Object\.freeze\((\[[^\]]*\])\);/.exec(fs.readFileSync(path.join(__dirname, 'renderer', 'shark-shape.js'), 'utf8'));
  assert(!!mapRates && !!shapeRates && mapRates[1] === shapeRates[1], 'the map\'s frame rates are shark-shape.js\'s FRAME_RATES', [mapRates && mapRates[1], shapeRates && shapeRates[1]]);
}
main().then(() => {
  fs.rmSync(top, { recursive: true, force: true, maxRetries: 5 });
  process.stdout.write(`\nbrain-map: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
}, (e) => { process.stderr.write(`  ✗ FAIL: it threw: ${(e && e.stack) || e}\n`); process.exit(1); });
