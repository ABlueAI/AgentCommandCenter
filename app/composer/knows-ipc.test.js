'use strict';
// Run: node app/composer/knows-ipc.test.js
// S82: the IPC behind "What Mako knows" and Topics. Trusted sender first on every channel; a
// missing vault comes back named, never as an empty panel; links open only if they were served,
// and only as Obsidian's open-by-path or the one fixed GitHub URL; the vault folder is chosen in
// main's picker and saved there; a typed topic phrase writes the note. Also pins the main.js and
// preload wiring, and that save-settings can't set `vaultDir`.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createKnowsIpc, isKnowsUrl, REPO_DECISIONS_URL } = require('./knows-ipc');
const { createVaultKnows } = require('./vault-knows');
const { createTopics } = require('./topics');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const eq = (a, b, label) => assert(JSON.stringify(a) === JSON.stringify(b), `${label} (got ${JSON.stringify(a)})`);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-knows-ipc-'));
const VAULT = path.join(TMP, 'Vault');
fs.mkdirSync(path.join(VAULT, 'Notes'), { recursive: true });
fs.writeFileSync(path.join(VAULT, 'Notes', 'Planted.md'), 'the quokka ledger\n');
const DEC = path.join(TMP, 'DECISIONS.md');
fs.writeFileSync(DEC, '## 2026-12-08: a decision\n');

function rig(over) {
  const o = over || {};
  const state = { vault: o.vault === undefined ? VAULT : o.vault, opened: [], saved: [], logs: [] };
  const knows = createVaultKnows({ fs, now: () => new Date(2026, 11, 9), getVaultDir: () => state.vault, getRepoDecisionsFile: () => DEC, isWin: false });
  const topics = createTopics({ fs, now: () => new Date(2026, 11, 9), openVault: knows.openVault });
  const ipc = createKnowsIpc({
    assessSender: (e) => (e && e.trusted ? { ok: true } : { ok: false, reason: 'untrusted-sender' }),
    knows: o.knows || knows,
    topics,
    ...(o.daily !== undefined ? { daily: o.daily } : {}),
    ...(o.ledger !== undefined ? { ledger: o.ledger } : {}),
    ...(o.metrics !== undefined ? { metrics: o.metrics } : {}),
    chooseFolder: o.chooseFolder || (async () => path.join(TMP, 'Vault')),
    saveVaultDir: o.saveVaultDir || ((dir) => { state.saved.push(dir); state.vault = dir; }),
    openExternal: o.openExternal || (async (url) => { state.opened.push(url); }),
    logRefusal: (line) => state.logs.push(line),
  });
  return { ipc, state, topics };
}
const BLUE = { trusted: true };
const OTHER = { trusted: false };

(async () => {
  process.stdout.write('knows-ipc: trusted sender first\n');
  {
    const { ipc, state } = rig();
    eq(ipc.handleRead(OTHER).reason, 'untrusted-sender', 'knows-read');
    eq(ipc.handleSearch(OTHER, 'quokka').reason, 'untrusted-sender', 'knows-search');
    eq((await ipc.handleOpen(OTHER, 'Notes/Planted.md')).reason, 'untrusted-sender', 'knows-open');
    eq((await ipc.handleChooseVault(OTHER)).reason, 'untrusted-sender', 'knows-choose-vault');
    eq(ipc.handlePhrase(OTHER, 'new topic: X').reason, 'untrusted-sender', 'topics-phrase');
    eq([state.opened, state.saved], [[], []], 'nothing opened or saved for an untrusted sender');
    assert(!fs.existsSync(path.join(VAULT, 'Mako')), 'nothing written to the vault');
    eq(state.logs.length, 5, 'each refusal is logged');
    ipc.handleRead(OTHER);
    eq(state.logs.length, 5, 'a repeated refusal is logged once (the panel polls)');
    // A gate that returns nothing, or one that throws, never lets the vault be read.
    let read = 0;
    const counting = { overview: () => { read++; return { ok: true }; }, search: () => { read++; return { ok: true }; } };
    const rest = { knows: counting, topics: {}, chooseFolder: async () => null, saveVaultDir: () => {}, openExternal: async () => {} };
    const blank = createKnowsIpc({ ...rest, assessSender: () => undefined });
    eq(blank.handleRead(BLUE).reason, 'untrusted-sender', 'a gate that returns nothing refuses');
    const thrower = createKnowsIpc({ ...rest, assessSender: () => { throw new Error('gate broke'); } });
    let threw = false;
    try { thrower.handleSearch(BLUE, 'quokka'); } catch { threw = true; }
    assert(threw, 'a gate that throws rejects the call instead of answering it');
    eq(read, 0, 'neither gate let the vault be read');
  }

  process.stdout.write('knows-ipc: the panel data, or the vault named\n');
  {
    const { ipc } = rig();
    const r = ipc.handleRead(BLUE);
    eq([r.ok, r.knows.ok, r.topics.ok, r.topics.topics], [true, true, true, []], 'knows and topics together');
    const none = rig({ vault: '' }).ipc.handleRead(BLUE);
    eq([none.ok, none.reason], [false, 'vault-not-set'], 'no vault chosen yet is named');
    const gone = rig({ vault: path.join(TMP, 'missing') }).ipc.handleRead(BLUE);
    eq([gone.ok, gone.reason, gone.detail], [false, 'vault-not-readable', 'ENOENT'], 'a missing vault is named with its reason');
    assert(gone.path.endsWith('missing'), 'and its path');
    const boom = rig({ knows: { serveTopicLinks: (l) => l, overview: () => { throw new Error('kaboom'); } } });
    const b = boom.ipc.handleRead(BLUE);
    eq([b.ok, b.reason, b.detail], [false, 'internal-error', 'kaboom'], 'a throw inside is returned named, not thrown at the page');
    eq(boom.state.logs.length, 1, 'and logged');
  }

  process.stdout.write('knows-ipc: the Composer\'s numbers (V14 "Metrics")\n');
  {
    const NUMBERS = { head: ['Since 2026-12-08 22:00: 1 task, 1 lane.'], tasks: ['Task a: 5 min'], gaps: [], unread: false };
    let counted = 0;
    const metrics = () => { counted += 1; return NUMBERS; };
    const { ipc } = rig({ metrics });
    eq(ipc.handleRead(BLUE).metrics, NUMBERS, 'the panel\'s read carries them');
    ipc.handleRead(BLUE, 'topics'); ipc.handleRead(BLUE, 'daily'); ipc.handleRead(OTHER);
    eq(counted, 1, 'the frequent reads and an untrusted sender never count them');
    const gone = rig({ metrics, vault: '' }).ipc.handleRead(BLUE);
    eq([gone.ok, gone.reason, gone.metrics], [false, 'vault-not-set', NUMBERS], 'they don\'t come from the vault, so a missing vault doesn\'t hide them');
    const none = rig().ipc.handleRead(BLUE).metrics;
    eq([none.unread, none.head.length], [true, 1], 'numbers that are not wired are named, never left out');
    const boom = rig({ metrics: () => { throw new Error('kaboom'); } });
    const b = boom.ipc.handleRead(BLUE);
    eq([b.ok, b.metrics.unread, b.metrics.head], [true, true, ['Unavailable (Mako failed while counting; Logs has the reason).']], 'a failed count doesn\'t take the panel down');
    assert(boom.state.logs.some((l) => l.includes('kaboom')), 'and its reason is in Logs');
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    assert(/metrics: \(\) => createDayMetrics\(\{ dir: path\.join\(app\.getPath\('userData'\), 'composer'\), log: tlog \}\)\.soFar\(Date\.now\(\)\),/.test(main), 'main.js counts them from the app\'s own event log');
  }

  process.stdout.write('knows-ipc: search and open\n');
  {
    const { ipc, state } = rig();
    eq((await ipc.handleOpen(BLUE, 'Notes/Planted.md')).reason, 'link-not-served', 'a link not yet shown is refused');
    const s = ipc.handleSearch(BLUE, 'quokka');
    eq(s.results.map((x) => x.link), ['Notes/Planted.md'], 'search finds the planted note');
    eq(await ipc.handleOpen(BLUE, 'Notes/Planted.md'), { ok: true }, 'a served link opens');
    eq(state.opened, [`obsidian://open?path=${encodeURIComponent(path.join(fs.realpathSync(VAULT), 'Notes', 'Planted.md'))}`], 'in Obsidian, by its real path');
    ipc.handleRead(BLUE);
    eq(await ipc.handleOpen(BLUE, 'repo:docs/DECISIONS.md'), { ok: true }, 'the repo decisions log opens');
    eq(state.opened[1], REPO_DECISIONS_URL, 'on GitHub, at the fixed URL');
    eq((await ipc.handleOpen(BLUE, { toString: () => 'Notes/Planted.md' })).reason, 'link-not-served', 'a non-string link is refused');
    const failing = rig({ openExternal: async () => { throw new Error('no handler for obsidian:'); } });
    failing.ipc.handleSearch(BLUE, 'quokka');
    const f = await failing.ipc.handleOpen(BLUE, 'Notes/Planted.md');
    eq([f.ok, f.reason, f.detail], [false, 'open-failed', 'no handler for obsidian:'], 'a failed open is named (Obsidian not installed)');
    eq(ipc.handleSearch(BLUE, 'q').reason, 'search-query-invalid', 'a bad query is refused');
    assert(isKnowsUrl('obsidian://open?path=%2Fa%2Fb.md') && !isKnowsUrl('obsidian://open?path=a&vault=b') && !isKnowsUrl('file:///etc/passwd') && !isKnowsUrl('https://example.com'), 'isKnowsUrl: open-by-path or the fixed URL only');
  }

  process.stdout.write('knows-ipc: choosing the vault folder\n');
  {
    const { ipc, state } = rig({ vault: '' });
    eq(await ipc.handleChooseVault(BLUE), { ok: true }, 'a readable folder is saved');
    eq(state.saved, [path.join(TMP, 'Vault')], 'saved through main, from main\'s own picker');
    eq((await rig({ chooseFolder: async () => null }).ipc.handleChooseVault(BLUE)).reason, 'cancelled', 'a cancelled picker changes nothing');
    eq((await rig({ chooseFolder: async () => { throw new Error('no window'); } }).ipc.handleChooseVault(BLUE)).reason, 'picker-failed', 'a picker that fails is named');
    eq((await rig({ saveVaultDir: () => { throw new Error('Cannot save settings.json.'); } }).ipc.handleChooseVault(BLUE)).reason, 'settings-write-failed', 'a failed save is named');
    const bad = await rig({ chooseFolder: async () => path.join(TMP, 'nope') }).ipc.handleChooseVault(BLUE);
    eq([bad.ok, bad.reason], [false, 'vault-not-readable'], 'a folder that can not be read is named at once');
  }

  process.stdout.write('knows-ipc: topic phrases\n');
  {
    const { ipc } = rig();
    const r = ipc.handlePhrase(BLUE, 'new topic: Quokka ledger');
    eq([r.ok, r.action, r.topic.slug], [true, 'new', 'quokka-ledger'], 'new topic by phrase');
    eq(ipc.handleRead(BLUE).topics.topics.map((t) => t.name), ['Quokka ledger'], 'the list shows it');
    eq(ipc.handlePhrase(BLUE, 'close topic quokka ledger').topic.state, 'done', 'close topic by phrase');
    eq(ipc.handlePhrase(BLUE, 42).reason, 'not-a-topic-phrase', 'a non-string is refused');
    eq(ipc.handlePhrase(BLUE, 'x'.repeat(401)).reason, 'not-a-topic-phrase', 'an over-long text is refused');
  }

  process.stdout.write('knows-ipc: a topic\'s Open button opens its note; the topics-only read\n');
  {
    const { ipc, state } = rig();
    ipc.handlePhrase(BLUE, 'new topic: Wombat plan');
    const only = ipc.handleRead(BLUE, 'topics');
    eq([only.ok, Object.keys(only).sort(), only.topics.topics.map((t) => t.name).sort()], [true, ['ok', 'topics'], ['Quokka ledger', 'Wombat plan']], 'knows-read "topics" returns the Topics list only (no vault walk)');
    const link = only.topics.topics.find((t) => t.name === 'Wombat plan').link;
    const r = await ipc.handleOpen(BLUE, link);
    eq(r, { ok: true }, 'a fresh topic (no Unsure lines) opens from its Open button');
    assert(state.opened.length === 1 && state.opened[0].startsWith('obsidian://open?path=') && state.opened[0].includes('wombat-plan.md'), 'as Obsidian\'s open-by-path for that note');
    eq(ipc.handleRead(BLUE, 'everything').reason, 'read-refused', 'any other read word is refused');
    eq(ipc.handleRead(BLUE, { what: 'topics' }).reason, 'read-refused', 'a non-string read word is refused');
  }

  process.stdout.write('knows-ipc: each open topic\'s sessions with their state after a restart (withLedger)\n');
  {
    const S1 = '11111111-1111-4111-8111-111111111111';
    const S2 = '22222222-2222-4222-8222-222222222222';
    const S3 = '33333333-3333-4333-8333-333333333333';
    const card = [
      { session_id: S1, true_state: 'resumed', pane_id: 'p1', lane_id: 'A-1' },
      { session_id: S2, true_state: 'pane_gone', pane_id: 'p2', lane_id: 'A-2' },
    ];
    let calls = 0;
    const { ipc, topics } = rig({ ledger: () => { calls++; return { ok: true, tasks: card }; } });
    eq(ipc.handlePhrase(BLUE, 'new topic: Otter restart').ok, true, 'a topic to hold sessions');
    for (const s of [S1, S2, S3]) eq(topics.update('Otter restart', { addSession: s }).ok, true, `session ${s.slice(0, 8)} added`);
    const otter = (r) => r.topics.topics.find((t) => t.name === 'Otter restart');
    const full = otter(ipc.handleRead(BLUE));
    eq(full.ledger, { ok: true, sessions: [
      { session_id: S1, state: 'resumed', pane_id: 'p1', lane_id: 'A-1' },
      { session_id: S2, state: 'pane_gone', pane_id: 'p2', lane_id: 'A-2' },
      { session_id: S3, state: 'not_in_ledger', pane_id: null, lane_id: null },
    ], problems: 0 }, 'the panel read gives each session its state from the recovery card, and names one not on it');
    eq(otter(ipc.handleRead(BLUE, 'topics')).ledger.sessions.map((s) => s.state), ['resumed', 'pane_gone', 'not_in_ledger'], 'the control room\'s topics-only read carries it too');
    eq(ipc.handlePhrase(BLUE, 'new topic: Seal closed').ok, true, 'a second topic with a session');
    eq(topics.update('Seal closed', { addSession: S1 }).ok, true, 'it gets a session');
    eq(ipc.handlePhrase(BLUE, 'close topic seal closed').topic.state, 'done', 'and is closed');
    const others = ipc.handleRead(BLUE).topics.topics.filter((t) => t.name !== 'Otter restart');
    assert(others.some((t) => t.name === 'Seal closed' && t.sessions.length === 1), 'the closed topic still lists its session');
    assert(others.every((t) => t.ledger === undefined), 'a topic with no sessions, or a closed one with sessions, gets no ledger');
    const before = calls;
    ipc.handleRead(BLUE);
    eq(calls - before, 1, 'the recovery card is asked once per read, not once per topic');

    let quiet = 0;
    const fresh = fs.mkdtempSync(path.join(TMP, 'v-'));
    const q = rig({ vault: fresh, ledger: () => { quiet++; return { ok: true, tasks: card }; } });
    eq(q.ipc.handlePhrase(BLUE, 'new topic: Empty one').ok, true, 'an open topic with no sessions');
    eq(q.ipc.handleRead(BLUE, 'topics').topics.topics.map((t) => [t.name, t.sessions.length]), [['Empty one', 0]], 'the read lists it');
    q.ipc.handleRead(BLUE);
    eq(quiet, 0, 'with no open topic that lists sessions, the recovery card is not read');

    // A readable card with damaged lines passes their count, so the panel can say so.
    const torn = rig({ ledger: () => ({ ok: true, tasks: card, problems: 2 }) });
    eq(otter(torn.ipc.handleRead(BLUE)).ledger.problems, 2, 'a card with torn or corrupt records carries their count');

    // An unreadable card, a ledger that throws, and no ledger wired: each is named, never "not on the card".
    const down = rig({ ledger: () => ({ ok: false, reason: 'the event log is not open' }) });
    eq(otter(down.ipc.handleRead(BLUE)).ledger, { ok: false, reason: 'the event log is not open' }, 'an unreadable recovery card is named on the topic');
    assert(down.state.logs.some((l) => l.includes('knows-read refused: ledger-unreadable (the event log is not open)')), 'and logged');
    down.ipc.handleRead(BLUE);
    eq(down.state.logs.filter((l) => l.includes('ledger-unreadable')).length, 1, 'once, though the panel polls');
    const broke = rig({ ledger: () => { throw new Error('card broke'); } });
    eq(otter(broke.ipc.handleRead(BLUE)).ledger, { ok: false, reason: 'the restart record could not be read (card broke)' }, 'a ledger that throws is named, and the read still answers');
    const none = rig();
    eq(otter(none.ipc.handleRead(BLUE)).ledger, { ok: false, reason: 'the restart record is not wired' }, 'no ledger wired is named');
    const odd = rig({ ledger: () => ({ ok: true }) });
    eq(otter(odd.ipc.handleRead(BLUE)).ledger.ok, false, 'a card with no task list is refused, not read as empty');

    // main.js passes the start-up's recovery card, and names an unreadable one.
    // CRLF on a Windows checkout (.gitattributes text=auto), so the block is matched on LF.
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
    const wire = /\n  ledger: \(\) => \{[\s\S]*?\n  \},\n/.exec(main);
    assert(!!wire, 'main.js wires ledger into createKnowsIpc');
    const { runInNewContext } = require('vm');
    const call = (composerRecovery) => runInNewContext(`(${wire[0].trim().replace(/^ledger: /, '').replace(/,$/, '')})()`, { composerRecovery });
    eq(call({ card: { log: { state: 'ok', problems: [] }, tasks: card } }), { ok: true, tasks: card, problems: 0 }, 'main: a readable card gives its rows');
    eq(call({ card: { log: { state: 'ok', problems: [{ kind: 'torn' }, { kind: 'corrupt' }] }, tasks: [] } }).problems, 2, 'main: and the count of its damaged lines');
    // An empty log's card (as startup.js builds it, with no live panes) gives no rows.
    const { recoveryCard } = require('./recovery');
    const rows = recoveryCard({ state: 'ok', records: [], problems: [] }, new Map(), {}).tasks;
    eq(call({ card: { log: { state: 'ok', problems: [] }, tasks: rows } }), { ok: true, tasks: [], problems: 0 }, 'main: an empty log gives no rows');
    eq(call({ readBack: { reason: 'lease held elsewhere' }, card: { log: { state: 'unreadable' }, tasks: [] } }), { ok: false, reason: 'lease held elsewhere' }, 'main: an unreadable card gives the read-back\'s reason');
    eq(call(null), { ok: false, reason: 'the event log is not open' }, 'main: no start-up read yet is named');
  }

  process.stdout.write('knows-ipc: S84, the jobs\' states\n');
  {
    const status = { ok: true, jobs: [{ id: 'brief', state: 'done' }], missed: [] };
    const { ipc } = rig({ daily: { status: () => status } });
    eq(ipc.handleRead(BLUE, 'daily'), { ok: true, daily: status }, 'knows-read "daily" returns the jobs\' states only');
    eq(ipc.handleRead(BLUE).daily, status, 'the full read carries them too');
    eq(ipc.handleRead(OTHER, 'daily').reason, 'untrusted-sender', 'the sender check comes first');
    const missing = rig().ipc.handleRead(BLUE, 'daily');
    eq(missing, { ok: true, daily: { ok: false, reason: 'daily-notes-missing' } }, 'no job module is named, never shown as no brief');
    const thrown = rig({ daily: { status: () => { throw new Error('disk gone'); } } }).ipc.handleRead(BLUE, 'daily');
    eq(thrown.daily, { ok: false, reason: 'internal-error', detail: 'disk gone' }, 'a throwing status is named');
    const pre = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
    assert(pre.includes("knowsDaily: () => ipcRenderer.invoke('knows-read', 'daily'),"), 'preload: knowsDaily sends only the fixed word "daily"');
  }

  process.stdout.write('knows-ipc: a repeated refusal is logged once, a new detail again\n');
  {
    let n = 0;
    const { ipc, state } = rig({ openExternal: async () => { n += 1; throw new Error(`no handler ${n}`); } });
    const link = ipc.handleSearch(BLUE, 'quokka').results[0].link;
    await ipc.handleOpen(BLUE, link);
    await ipc.handleOpen(BLUE, link);
    eq(state.logs.filter((l) => l.includes('open-failed')).length, 2, 'two different failure details are both logged');
    n = 0;
    const again = rig({ openExternal: async () => { throw new Error('same'); } });
    await again.ipc.handleOpen(BLUE, again.ipc.handleSearch(BLUE, 'quokka').results[0].link);
    await again.ipc.handleOpen(BLUE, again.ipc.handleSearch(BLUE, 'quokka').results[0].link);
    eq(again.state.logs.filter((l) => l.includes('open-failed')).length, 1, 'the same failure twice is logged once');
  }

  process.stdout.write('knows-ipc: main.js and preload wiring\n');
  {
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    for (const [ch, h] of [['knows-read', 'handleRead(e, what)'], ['knows-search', 'handleSearch(e, query)'], ['knows-open', 'handleOpen(e, link)'], ['knows-choose-vault', 'handleChooseVault(e)'], ['topics-phrase', 'handlePhrase(e, text)']]) {
      assert(main.includes(`ipcMain.handle('${ch}', (e${h.includes(',') ? `, ${h.split(', ')[1].slice(0, -1)}` : ''}) => knowsIpc.${h});`), `main.js wires ${ch}`);
    }
    assert(/createKnowsIpc\(\{\s*assessSender: \(e\) => launcherGate\.assess\(e\),/.test(main), 'the trusted-sender gate is the launcher gate');
    const keys = /const SETTING_KEYS = new Set\(\[([\s\S]*?)\]\);/.exec(main);
    assert(keys && !keys[1].includes('vaultDir'), 'vaultDir is not a key save-settings accepts');
    assert(/settings\.vaultDir === undefined \|\| typeof settings\.vaultDir === 'string'/.test(main), 'the settings shape check covers vaultDir');
    assert(/getVaultDir: \(\) => loadSettings\(\)\.vaultDir \|\| ''/.test(main), 'the vault folder comes from the settings file only');
    const pre = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
    assert(pre.includes("knowsRead: () => ipcRenderer.invoke('knows-read'),"), 'preload: knowsRead takes nothing');
    assert(pre.includes("knowsTopics: () => ipcRenderer.invoke('knows-read', 'topics'),"), 'preload: knowsTopics sends only the fixed word "topics"');

    // saveVaultDir, run as written in main.js with its settings helpers stubbed: it keeps Blue's
    // other settings, refuses a bad shape, and creates a missing settings file only if none exists.
    const src = /^function saveVaultDir\(dir\) \{[\s\S]*?^\}$/m.exec(main);
    assert(!!src, 'main.js has saveVaultDir');
    const { runInNewContext } = require('vm');
    const run = (current, shapeOk) => {
      const writes = [];
      const ctx = {
        settingsPath: () => 'S.json',
        readSettings: () => current,
        defaultSettings: () => ({ projectsRoot: 'D:\\P', selectedRepo: '' }),
        validSettingsShape: () => shapeOk,
        settingsError: (m) => new Error(m),
        settingsFile: require('../settings-file'),
        // The safe writer (app/settings-file.js, tested in settings-file.test.js) is told whether a
        // file existed: an existing one is replaced whole ('w'), a missing one is only created ('wx').
        writeSettings: (f, settings, existed) => writes.push({ f, saved: JSON.parse(JSON.stringify(settings)), flag: existed ? 'w' : 'wx' }),
      };
      let err = null;
      try { runInNewContext(`${src[0]}\nsaveVaultDir('D:\\\\Vault');`, ctx); } catch (e) { err = e; }
      return { writes, err };
    };
    const kept = run({ theme: 'obsidian', projectsRoot: 'E:\\W', selectedRepo: 'r' }, true);
    eq(kept.writes.map((w) => [w.saved, w.flag]), [[{ theme: 'obsidian', projectsRoot: 'E:\\W', selectedRepo: 'r', vaultDir: 'D:\\Vault' }, 'w']], 'saveVaultDir keeps the other settings and adds vaultDir');
    const fresh = run(null, true);
    eq(fresh.writes.map((w) => [w.saved.vaultDir, w.saved.projectsRoot, w.flag]), [['D:\\Vault', 'D:\\P', 'wx']], 'with no settings file it starts from the defaults and creates the file only if none exists (wx)');
    const bad = run({ theme: 'obsidian' }, false);
    assert(bad.err && /Invalid settings\.json/.test(bad.err.message) && bad.writes.length === 0, 'a bad settings shape is refused and nothing is written');
    assert(pre.includes("knowsChooseVault: () => ipcRenderer.invoke('knows-choose-vault'),"), 'preload: knowsChooseVault takes no path');
    assert(pre.includes("knowsOpen: (link) => ipcRenderer.invoke('knows-open', link),"), 'preload: knowsOpen takes a served link');
  }

  fs.rmSync(TMP, { recursive: true, force: true });
  process.stdout.write(`\nknows-ipc: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})().catch((e) => { process.stderr.write(`knows-ipc test crashed: ${e && e.stack}\n`); process.exit(1); });
