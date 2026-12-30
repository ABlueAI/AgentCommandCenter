'use strict';
// Used by app/saved-keys-app-integration.test.js (part of `npm test`).
//
// S74: the Gemini key and the ABlueAgent token, from the banner to the panes. The real Mako (the dev
// copy in a fresh `mako-e2e-*` profile, cut-checks.js's harness) gets a made-up key and a made-up token
// typed into its two banners, with the real safeStorage (Windows' own encryption on GitHub's machine):
//   1. a token cut short is refused in the banner, and nothing is written;
//   2. saved: the banners go, "stored" shows, and an agent pane opened right away has the token;
//   3. the token is in agent panes only, the Gemini key in Video Scout's pane only, a + Shell pane has
//      neither. Each pane's program notes a SHA-256 of every variable it was given, never a value;
//   4. after a restart both are still stored, and the panes get them again;
//   5. "Change" on the token: the next agent pane has the new one;
//   6. "Clear" on both: the next agent pane has no token, Video Scout asks for the key again, and
//      after another restart both banners are back;
//   7. while Mako is closed, no file of the whole profile holds a key or token that can be read (the
//      cut token included), nor do Logs or what the main program prints.
// Planted: encryption taken out, the key left in Mako's own environment and printed, which 3 and 7 must
// notice.
//
// Video Scout saves its runs in one fixed folder on D:. Here only that folder is replaced in the pane's
// command line, by one inside the profile, so nothing is left on the PC and 7 searches it too. Its
// yt-dlp is a stand-in that ends at once: nothing is downloaded.
// Off Windows a stand-in for PowerShell starts the panes, and safeStorage uses Electron's built-in
// password (no keyring there). Not covered: a pane of a fenced role and the apps pane (pty-env.test.js
// checks those environments), a real Claude Code, Gemini CLI or GitHub, a paste from the clipboard, "Change"
// on the Gemini key, what the main program prints before its window is up, and another Windows user
// reading the file.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const STEP_MS = 20000;
const PANE_MS = 45000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms) {
  const end = Date.now() + (ms || STEP_MS);
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(150);
  return v;
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// Run by node inside a pane: one line per run, with hashes for every variable (its value, and each
// piece of it long enough to be a key), never a value.
const NOTE = `'use strict';
const c = require('crypto');
const env = {};
const sha = (v) => c.createHash('sha256').update(v).digest('hex');
for (const [k, v] of Object.entries(process.env)) env[k] = [v, ...(v.match(/[A-Za-z0-9_-]{20,}/g) || [])].map(sha);
require('fs').appendFileSync(require('path').join(__dirname, 'env-notes.jsonl'), JSON.stringify({ who: process.argv[2], env }) + '\\n');
process.stdout.write('mako-e2e environment noted\\r\\n');
`;

/** The bytes to look for: `s` as 8- and 16-bit text, and as base64 wherever in the encoded data it starts. */
function forms(s) {
  const text = Buffer.from(s, 'utf8');
  const out = [text, Buffer.from(s, 'utf16le')];
  for (const lead of [0, 1, 2]) {
    // Without the characters that also hold bits of what stands before or after it.
    const encoded = Buffer.concat([Buffer.alloc(lead), text]).toString('base64').replace(/=+$/, '');
    out.push(Buffer.from(encoded.slice(Math.ceil((lead * 8) / 6), Math.floor(((lead + text.length) * 8) / 6)), 'latin1'));
  }
  return out;
}

/** A file's bytes; null when it is gone by now. One still held by a closing program is asked for again. */
function read(file) {
  for (const end = Date.now() + 5000; ;) {
    try { return fs.readFileSync(file); } catch (e) {
      if (e.code === 'ENOENT') return null;
      if (!/^(EBUSY|EPERM)$/.test(e.code) || Date.now() > end) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    }
  }
}

/** Reads every file under `dir`: { files: how many, found: ['path: name'] for each that holds one of `secrets` }. */
function leaks(dir, secrets) {
  const found = [];
  let files = 0;
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const file = path.join(e.parentPath, e.name);
    const bytes = read(file);
    if (bytes === null) continue;
    files += 1;
    for (const [name, s] of Object.entries(secrets)) if (forms(s).some((f) => bytes.includes(f))) found.push(`${path.relative(dir, file)}: ${name}`);
  }
  return { files, found };
}

/** What is wrong with a run, as short names; empty when all is well. */
function problems(S) {
  const out = [];
  const need = (ok, name) => { if (!ok) out.push(name); };
  const only = (pane, names) => !!pane && JSON.stringify(pane) === JSON.stringify(names);
  need(/^Not saved: /.test(S.refusal || '') && S.fileAfterRefusal === false, 'short-token-not-refused');
  need(only(S.start, { key: 'asked', token: 'asked' }), 'banners-at-first-start');
  need(only(S.saved, { key: 'stored', token: 'stored' }), 'not-shown-as-stored');
  need(S.agent && S.agent.token === 'GH_TOKEN', 'agent-pane-without-token');
  need(S.agent && !S.agent.key, 'gemini-key-in-agent-pane');
  need(only(S.shell, {}), 'shell-pane-has-a-secret');
  need(Array.isArray(S.leaks) && S.leaks.length === 0, 'readable-on-disk');
  need(Array.isArray(S.searched) && S.searched.length === (S.planted ? 1 : 2) && S.searched.every((n) => n > 20), 'nothing-was-searched');
  need(S.said === false, 'shown-in-logs');
  need(S.listened === true, 'logs-not-read');
  need(S.storedNames === 'agentGitTokenEnc,geminiKeyEnc', 'not-in-secure-json');
  if (S.planted) return out;
  need(only(S.restarted, { key: 'stored', token: 'stored' }), 'lost-at-restart');
  need(only(S.agentRestarted, { token: 'GH_TOKEN' }), 'token-lost-at-restart');
  need(only(S.video, { key: 'GEMINI_API_KEY' }), 'video-scout-key');
  need(only(S.agentChanged, { token2: 'GH_TOKEN' }), 'changed-token-not-used');
  need(only(S.cleared, { key: 'asked', token: 'asked' }), 'clear-not-shown');
  need(only(S.agentCleared, {}), 'cleared-token-still-used');
  need(S.videoCleared === true, 'cleared-key-still-used');
  need(only(S.end, { key: 'asked', token: 'asked' }), 'back-after-clear');
  need(S.keptNames === '', 'cleared-but-kept-on-disk');
  need(S.moved === 1 && S.runFolders === 1, 'video-scout-run-not-in-the-profile');
  need(Array.isArray(S.pageErrors) && S.pageErrors.length === 0, 'page-error');
  return out;
}

/** S collects what happened; the test file judges it with problems(). */
function scenario(S, planted) {
  return {
    id: planted ? 'saved-keys-planted' : 'saved-keys',
    steps: [],
    rows: ['S74'],
    title: planted ? 'planted: a key saved without encryption, and left in Mako\'s own environment' : 'the Gemini key and the agent token, from the banner to the panes',
    async run(ctx) {
      S.planted = !!planted;
      // Made up in this run: the right shape, valid nowhere.
      const secrets = {
        key: `AIza-made-up-${crypto.randomBytes(12).toString('hex')}`,
        token: `ghp_${crypto.randomBytes(18).toString('hex')}`,
        token2: `ghp_${crypto.randomBytes(18).toString('hex')}`,
      };
      const cut = secrets.token.slice(0, 30);
      const all = { ...secrets, cut };
      ctx.installClaudeStub();
      const { bin } = ctx.paths;
      const noteFile = path.join(bin, 'env-note.js');
      fs.writeFileSync(noteFile, NOTE);
      if (ctx.isWindows) {
        fs.writeFileSync(path.join(bin, 'claude.cmd'), '@node "%~dp0env-note.js" claude\r\n@node "%~dp0claude-stub.js" %*\r\n');
        // Found before a real one: Video Scout must end at once, with nothing downloaded.
        fs.writeFileSync(path.join(bin, 'yt-dlp.cmd'), '@exit /b 9\r\n');
      } else {
        fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nd="$(dirname "$0")"\nnode "$d/env-note.js" claude\nexec node "$d/claude-stub.js" "$@"\n', { mode: 0o755 });
        fs.writeFileSync(path.join(bin, 'powershell.exe'),
          '#!/bin/sh\ncase " $* " in *" -Command "*) for last; do :; done; exec /bin/sh -c "$last";; esac\nPS1="PS made-up> " exec /bin/sh -i\n', { mode: 0o755 });
      }
      const notes = () => {
        const f = path.join(bin, 'env-notes.jsonl');
        return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      };
      // Which secrets a pane was given, whatever the variable is called: { token: 'GH_TOKEN' }.
      const given = (note) => {
        if (!note) return null;
        const out = {};
        for (const [name, s] of Object.entries(secrets)) {
          const vars = Object.keys(note.env).filter((k) => note.env[k].includes(sha(s)));
          if (vars.length) out[name] = vars.join(',');
        }
        return out;
      };
      const repo = ctx.repo('alpha');
      ctx.agentWorktree(repo, 'one');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo, authority: 'medium' });
      const secure = path.join(ctx.userData(), 'secure.json');
      S.pageErrors = [];
      S.leaks = [];
      S.searched = [];
      S.said = false;

      const tab = (m, name) => m.page.click(`.tab[data-tab="${name}"]`);
      // What the window says about each: 'asked' (its banner) or 'stored'. Anything else is null.
      const state = (m) => m.page.evaluate(() => {
        const shown = (id) => !document.getElementById(id).classList.contains('hidden');
        const say = (banner, stored) => (shown(banner) === shown(stored) ? null : shown(banner) ? 'asked' : 'stored');
        return { key: say('keyBanner', 'keyStored'), token: say('agentTokenBanner', 'agentTokenStored') };
      });
      const settled = async (m, key, token) => {
        await until(async () => { const s = await state(m); return s.key === key && s.token === token; });
        return state(m);
      };
      const type = async (m, input, text) => {
        await m.page.click(input);
        await m.page.keyboard.press('ControlOrMeta+A');
        await m.page.keyboard.type(text, { delay: 5 });
        await m.page.keyboard.press('Enter');
      };
      const nextNote = async (who, act) => {
        const n = notes().length;
        await act();
        const got = await until(() => notes().slice(n).find((x) => x.who === who), PANE_MS);
        return given(got);
      };
      const agentPane = (m) => nextNote('claude', async () => {
        await tab(m, 'agents');
        await until(() => m.page.evaluate(() => {
          const b = document.querySelector('#agentGrid .card [data-act="claude"]');
          if (!b || b.disabled) return false;
          b.click();
          return true;
        }));
      });
      // The line the newest pane's cursor is on, with the rows it wraps over: a prompt, once there is one.
      const promptOf = (m) => m.page.evaluate(() => {
        const t = [...terms.values()].pop();
        const b = t && t.term && t.term.buffer.active;
        if (!b) return '';
        let text = '';
        for (let row = b.baseY + b.cursorY; row >= 0; row -= 1) {
          const line = b.getLine(row);
          if (!line) break;
          text = line.translateToString(text === '') + text;
          if (!line.isWrapped) break;
        }
        return text;
      });
      const noteFrom = (m, who) => nextNote(who, async () => {
        if (!await until(async () => /^PS .*>/.test(await promptOf(m)), PANE_MS)) throw new Error(`the ${who} pane showed no prompt`);
        await m.page.evaluate(() => { [...terms.values()].pop().term.focus(); });
        await m.page.keyboard.type(`node "${noteFile}" ${who}`, { delay: 5 });
        await m.page.keyboard.press('Enter');
      });
      const askVideo = async (m) => {
        await m.page.click('#newAgent');
        await m.page.click('.role-choices .choice[data-role="video-scout"]');
        await m.page.selectOption('#videoProviderSelect', 'gemini');
        await m.page.selectOption('#analysisModeSelect', 'transcript');
        await m.page.fill('#taskName', 'https://www.youtube.com/watch?v=makomadeup1');
        await m.page.click('#modalCreate');
      };
      const start = async () => {
        const m = await ctx.launch();
        m.printed = m.mainOut;
        for (const stream of [m.app.process().stdout, m.app.process().stderr]) stream.on('data', (b) => { m.printed += b.toString('utf8'); });
        return m;
      };
      const close = async (m) => {
        const log = await m.log();
        if (Object.values(all).some((s) => (log + m.printed).includes(s))) S.said = true;
        S.pageErrors.push(...m.pageErrors);
        await m.close();
        return log;
      };
      // Searches the whole profile; returns the names secure.json holds a key or token under.
      const search = () => {
        const { files, found } = leaks(ctx.paths.root, all);
        S.searched.push(files);
        S.leaks.push(...found);
        // secure.json's own values are base64: read what they really hold.
        const kept = fs.existsSync(secure) ? ctx.readJson(secure) : {};
        for (const [field, v] of Object.entries(kept)) {
          const plain = typeof v === 'string' ? Buffer.from(v, 'base64').toString('latin1') : '';
          for (const [name, s] of Object.entries(secrets)) if (plain.includes(s)) S.leaks.push(`secure.json ${field}: ${name}`);
        }
        return Object.keys(kept).filter((k) => /Enc$/.test(k)).sort().join(',');
      };

      // Off Windows safeStorage has no keyring here: isolated-profile.js then lets it do without one.
      process.env.MAKO_E2E_PLAIN_STORE = '1';
      try {
        const m = await start();
        S.start = await settled(m, 'asked', 'asked');
        await type(m, '#agentTokenInput', cut);
        await until(() => m.page.$eval('#agentTokenStatus', (n) => /^Not saved/.test(n.textContent)));
        S.refusal = await m.page.$eval('#agentTokenStatus', (n) => n.textContent);
        S.fileAfterRefusal = fs.existsSync(secure);
        if (planted) {
          await m.app.evaluate(({ safeStorage }, key) => {
            safeStorage.encryptString = (s) => Buffer.from(s, 'utf8');
            process.env.GEMINI_API_KEY = key;
            console.error(key);
          }, secrets.key);
        }
        await type(m, '#agentTokenInput', secrets.token);
        await type(m, '#geminiKeyInput', secrets.key);
        S.saved = await settled(m, 'stored', 'stored');
        S.agent = await agentPane(m);
        await tab(m, 'terminals');
        const panes = await m.page.evaluate(() => terms.size);
        await m.page.click('#newTermShell');
        await until(() => m.page.evaluate((n) => terms.size > n, panes));
        S.shell = await noteFrom(m, 'shell');
        const log = await close(m);
        // Both were really read: each holds a line of its own from this run.
        S.listened = log.includes('[agent token]') && m.printed.includes('ABlueAgent token stored');
        S.storedNames = search();
        if (planted) { ctx.check('the steps ran to their end', true); return; }

        const m2 = await start();
        S.restarted = await settled(m2, 'stored', 'stored');
        S.agentRestarted = await agentPane(m2);
        const before2 = await m2.page.evaluate(() => terms.size);
        const runs = path.join(ctx.paths.root, 'video-scout-runs');
        await m2.app.evaluate((_electron, [pkg, dir]) => {
          const pty = process.mainModule.require(pkg);
          const { spawn } = pty;
          globalThis.makoE2eMoved = 0;
          pty.spawn = (file, args, options) => {
            const at = Array.isArray(args) ? args.indexOf('-OutDir') : -1;
            if (at < 0) return spawn(file, args, options);
            globalThis.makoE2eMoved += 1;
            return spawn(file, args.map((a, i) => (i === at + 1 ? dir : a)), options);
          };
        }, [path.join(__dirname, '..', 'node_modules', '@lydell', 'node-pty'), runs]);
        await askVideo(m2);
        await until(() => m2.page.evaluate((n) => terms.size > n, before2));
        await tab(m2, 'terminals');
        S.video = await noteFrom(m2, 'video-scout');
        S.moved = await m2.app.evaluate(() => globalThis.makoE2eMoved);
        // On Windows the real script made its run folder there; the stand-in off Windows runs no script.
        S.runFolders = ctx.isWindows ? fs.readdirSync(runs).length : 1;
        await tab(m2, 'agents');
        await m2.page.click('#agentTokenChange');
        await type(m2, '#agentTokenInput', secrets.token2);
        await settled(m2, 'stored', 'stored');
        S.agentChanged = await agentPane(m2);
        await tab(m2, 'agents');
        await m2.page.click('#agentTokenClear');
        await m2.page.click('#geminiKeyClear');
        S.cleared = await settled(m2, 'asked', 'asked');
        S.agentCleared = await agentPane(m2);
        const before3 = await m2.page.evaluate(() => terms.size);
        await askVideo(m2);
        await until(() => m2.page.evaluate(() => document.activeElement && document.activeElement.id === 'geminiKeyInput'));
        S.videoCleared = await m2.page.evaluate((n) => terms.size === n && document.activeElement.id === 'geminiKeyInput', before3);
        await close(m2);
        S.keptNames = search();

        const m3 = await start();
        S.end = await settled(m3, 'asked', 'asked');
        await close(m3);
        ctx.check('the steps ran to their end', true);
      } finally {
        delete process.env.MAKO_E2E_PLAIN_STORE;
      }
    },
  };
}

module.exports = { scenario, problems, leaks };
