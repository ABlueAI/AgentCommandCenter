'use strict';
// Run: node app/e2e/terminal-paste.js [--artifacts <dir>] [--keep]
//
// S74: terminal paste and copy, the test that stands in for BLUE-CHECKLIST.md step 93's hand check.
// The real Mako, started as the dev copy in a fresh `mako-e2e-*` profile through cut-checks.js's
// harness, with a stub `claude` (stubs/paste-stub.js) that reads keys raw and turns bracketed paste
// on, as Claude Code does. The clipboard is set from Electron's main process. Then:
//   one line pasted with Ctrl+V, Shift+Insert and right-click reaches the program exactly once each;
//   three lines (Ctrl+V and right-click) arrive as ONE bracketed paste, so no line is submitted;
//   Ctrl+C with text selected copies it and sends no key; with nothing selected it sends Ctrl+C;
//   a program asking to set the clipboard (OSC 52) doesn't change it, and Logs says so; one asking
//   to read it gets no answer;
//   in a plain shell pane, several lines ask first and Cancel pastes nothing; one line pastes once.
// Each paste is read twice: what the page sent to the pane (an extra listener on main's `pty-write`
// channel) and what the program inside the pane read.
//
// Two more launches plant breaks in the page (PLANTED) and must fail exactly the checks named there:
// a run where a planted break goes unnoticed fails. Every check fails the run visibly; none is skipped.
// Not covered: a real Claude Code or Gemini reading the paste (Gemini's plain-text paste is unit
// tested in clipboard-consumer.test.js), and keys pressed on a real keyboard (Playwright's are sent
// to the page, so the window menu's own shortcuts never see them).
//
// It uses the machine's real clipboard: a run on a PC replaces what was copied, so copy nothing while
// it runs. Off CI, text that isn't the test's own is reported by its length only.

const fs = require('fs');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

// Written out here, never read from the code under test.
const ONE = 'echo "mako paste é 1" $HOME & {x}';
const LINES = ['mako line one', '  mako line two', 'mako line three'];
const START = '\x1b[200~';
const END = '\x1b[201~';
const WORD = 'makocopyword';
const KEPT = 'what Blue had copied before';
const PLANTED_TEXT = 'planted by a program';
const SHELL_LINES = ['echo mako-a', 'echo mako-b'];
const SHELL_ONE = 'echo mako-one';
const STEP_MS = 20000;
// How long a second, unwanted copy of a paste gets to arrive.
const SETTLE_MS = 1000;

// The breaks planted in the page before any pane opens, and the checks each launch must fail. A
// failed paste must also be wrong in the planted way (`wrong`), so a paste that never arrived is not
// taken for a caught break.
const PLANTED = [
  { id: 'a',
    title: 'every way of pasting pastes more than once, copy writes nothing, OSC 52 is obeyed, the shell never asks',
    plant() {
      window.ccTermKeys.handlePasteKey = (e, paste) => {
        if (e.type !== 'keydown' || !e.ctrlKey || String(e.key).toLowerCase() !== 'v') return false;
        paste(); // no preventDefault: the fault of 2026-11-02 (every Ctrl+V pasted twice)
        return true;
      };
      const make = window.ccClipboardConsumer.createClipboardConsumer;
      window.ccClipboardConsumer.createClipboardConsumer = (deps) => Object.assign(
        make(Object.assign({}, deps, { confirmMultiline: undefined })), { writeClip: async () => ({ ok: true }) });
      // Off Windows the browser's own copy can still take xterm's selection, so that goes too.
      document.addEventListener('copy', (e) => { e.preventDefault(); e.stopImmediatePropagation(); }, true);
      window.ccClipboardConsumer.createOscClipboardRefusal = () => (data) => {
        const b64 = String(data).split(';').pop();
        if (b64 !== '?') window.cc.clipboardWrite(atob(b64));
        return true;
      };
      document.addEventListener('paste', (e) => {
        if (!e.isTrusted) return;
        const again = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
        again.clipboardData.setData('text/plain', e.clipboardData.getData('text/plain'));
        setTimeout(() => e.target.dispatchEvent(again), 50);
      }, true);
      document.addEventListener('contextmenu', (e) => {
        if (!e.isTrusted || !e.target.closest('.term-body')) return;
        setTimeout(() => e.target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), 50);
      }, true);
    },
    // The whole paste, two or more times.
    wrong: (sent, want) => sent.length > want.length && sent === want.repeat(sent.length / want.length),
    mustFail: ['ctrl-v', 'shift-insert', 'right-click', 'lines-ctrl-v', 'lines-right-click', 'copy', 'osc52', 'osc52-log', 'shell-asks', 'shell-cancel', 'shell-one'] },
  { id: 'b',
    title: 'pastes are never bracketed, and copy also sends the program a Ctrl+C',
    plant() {
      const policy = window.ccClipboardConsumer.pastePolicyFor;
      window.ccClipboardConsumer.pastePolicyFor = (f) => Object.assign(policy(f), { ignoreBracketedPaste: true });
      const make = window.ccClipboardConsumer.createClipboardConsumer;
      window.ccClipboardConsumer.createClipboardConsumer = (deps) => {
        const real = make(deps);
        return Object.assign({}, real, { writeClip: (t) => { deps.paste('\x03'); return real.writeClip(t); } });
      };
    },
    // The paste once, without its markers.
    wrong: (sent, want) => sent === want.slice(START.length, -END.length),
    mustFail: ['ctrl-v', 'shift-insert', 'right-click', 'lines-ctrl-v', 'lines-right-click', 'copy-no-key'] },
];

const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
// What a failed check prints of text that came from the clipboard (see "real clipboard" above).
function shown(text) {
  const own = [START, END, '\x03', ...LINES, ONE, WORD, KEPT, SHELL_ONE, ...SHELL_LINES, PLANTED_TEXT, '\r', '\n']
    .reduce((left, t) => left.split(t).join(''), String(text)) === '';
  return own || process.env.GITHUB_ACTIONS === 'true' ? JSON.stringify(text) : `other text, ${String(text).length} characters`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms) {
  const end = Date.now() + (ms || STEP_MS);
  while (Date.now() < end) { if (await fn()) return true; await sleep(100); }
  return false;
}

// planted: one of PLANTED, or null for Mako as it is.
function scenario(planted) {
  return {
    id: planted ? `terminal-paste-planted-${planted.id}` : 'terminal-paste',
    steps: [93],
    title: planted ? `planted break, must be caught: ${planted.title}` : 'paste, copy and clipboard requests in real panes',
    async run(ctx) {
      const failed = [];
      // In a planted launch a failing check is what is wanted: it is kept and judged at the end.
      const check = (id, label, ok, detail) => {
        if (!planted) { ctx.check(label, ok, detail); return; }
        if (!ok) failed.push(id);
        process.stdout.write(`    . ${ok ? 'holds' : 'fails'}: ${label}${ok ? '' : ` (${detail})`}\n`);
      };
      // r: { sent, got }; want: the exact characters.
      const checkPaste = (id, label, r, want) => {
        const ok = r.sent === want && r.got === want;
        const asPlanted = ok || !planted || planted.wrong(r.sent, want);
        check(asPlanted ? id : `${id} (not in the planted way)`, label, ok, `sent ${shown(r.sent)}, read ${shown(r.got)}`);
      };
      const { bin, root } = ctx.paths;
      const stub = path.join(__dirname, 'stubs', 'paste-stub.js');
      ctx.installClaudeStub(); // sets MAKO_E2E_CLAUDE_LOG for the launch; the two files below replace its stub
      if (ctx.isWindows) fs.writeFileSync(path.join(bin, 'claude.cmd'), `@node "${stub}" %*\r\n`);
      else {
        fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec node "${stub}" "$@"\n`, { mode: 0o755 });
        // Every pane runs powershell.exe (app/main.js, pty-start), a shell pane with these two flags
        // only. Off Windows a stand-in starts the stub or /bin/sh; CI runs it with the real PowerShell.
        fs.writeFileSync(path.join(bin, 'powershell.exe'), '#!/bin/sh\n[ "$*" = "-NoLogo -NoProfile" ] && exec /bin/sh -i\nexec claude\n', { mode: 0o755 });
      }
      const log = path.join(root, 'claude-stub.log');
      const repo = ctx.repo('alpha');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
      ctx.agentWorktree(repo, 'paste-task');
      const m = await ctx.launch();
      // The harness takes its pictures of failures after this closes the window, so take one here.
      const close = async () => {
        if (ctx.opts.artifactsDir && ctx.checks.some((k) => !k.ok)) {
          fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
          await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}-failed.png`), timeout: 10000 })
            .catch((e) => process.stderr.write(`    ! no picture of the failure: ${oneLine(e)}\n`));
        }
        await m.close();
      };
      if (planted) await m.page.evaluate(planted.plant);
      await m.app.evaluate(({ ipcMain }) => {
        globalThis.__makoE2eWrites = [];
        ipcMain.on('pty-write', (e, p) => globalThis.__makoE2eWrites.push(p && p.data));
      });
      const setClip = (t) => m.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), t);
      const getClip = () => m.app.evaluate(({ clipboard }) => clipboard.readText());
      const sent = () => m.app.evaluate(() => globalThis.__makoE2eWrites.join(''));
      const got = () => readLines(`${log}.input.jsonl`).map((l) => l.text).join('');
      const reset = async () => {
        await m.app.evaluate(() => { globalThis.__makoE2eWrites.length = 0; });
        fs.rmSync(`${log}.input.jsonl`, { force: true });
      };
      // Run an action, wait for its bytes to arrive, then long enough for an unwanted second copy.
      const after = async (act, length) => {
        await reset();
        await act();
        await until(async () => (await sent()).length >= length && got().length >= length, 8000);
        await sleep(SETTLE_MS);
        return { sent: await sent(), got: got() };
      };

      // ---- a Claude pane ----
      await m.page.click('.tab[data-tab="agents"]');
      await m.page.click('#agentGrid [data-act="claude"]');
      const up = await until(() => readLines(log).length > 0);
      const info = readLines(log)[0] || {};
      ctx.check('a Claude pane runs the stub in a real terminal', up && info.tty === true, JSON.stringify(info));
      if (!up) { await close(); return; }
      const PANE = '.term-pane';
      const screen = m.page.locator(`${PANE} .xterm-screen`).first();
      await screen.waitFor({ state: 'visible', timeout: STEP_MS });
      await sleep(SETTLE_MS); // the terminal's own start-up answers settle
      await screen.click();

      const ROUTES = [
        ['ctrl-v', 'Ctrl+V', () => m.page.keyboard.press('Control+V')],
        ['shift-insert', 'Shift+Insert', () => m.page.keyboard.press('Shift+Insert')],
        ['right-click', 'a right-click', () => screen.click({ button: 'right' })],
      ];
      const bracketed = `${START}${ONE}${END}`;
      for (const [id, name, act] of ROUTES) {
        await setClip(ONE);
        checkPaste(id, `${name} pastes one line into the pane exactly once, byte for byte`, await after(act, bracketed.length), bracketed);
      }
      const many = `${START}${LINES.join('\r')}${END}`;
      for (const [id, name, act] of ROUTES.filter((x) => x[0] !== 'shift-insert')) {
        await setClip(LINES.join('\r\n'));
        checkPaste(`lines-${id}`, `${name} pastes three lines as one bracketed paste, with no Enter outside it`, await after(act, many.length), many);
      }

      // ---- copy: the word at the top left, selected with a real double-click ----
      await setClip(KEPT);
      await reset();
      const box = await screen.boundingBox();
      await screen.dblclick({ position: { x: (box.width / info.cols) * 3.5, y: (box.height / info.rows) * 0.5 } });
      await m.page.keyboard.press('Control+C');
      await until(async () => await getClip() === WORD, 5000);
      const copied = await getClip();
      await sleep(SETTLE_MS);
      check('copy', 'Ctrl+C with a word selected copies that word', copied === WORD, shown(copied));
      check('copy-no-key', 'and sends the program nothing', await sent() === '' && got() === '', `sent ${shown(await sent())}, read ${shown(got())}`);
      const c = await after(() => m.page.keyboard.press('Control+C'), 1);
      check('interrupt', 'Ctrl+C with nothing selected still reaches the program as Ctrl+C, once', c.sent === '\x03' && c.got === '\x03', `sent ${shown(c.sent)}, read ${shown(c.got)}`);

      // ---- a program asks for the clipboard ----
      await setClip(KEPT);
      await reset();
      fs.writeFileSync(`${log}.osc52`, PLANTED_TEXT);
      const asked = await until(() => fs.existsSync(`${log}.osc52.sent`));
      // The refusal is one Logs line; wait for it, so "unchanged" is read after the request arrived.
      let notSaid = '';
      const said = await m.waitFor(() => /\[osc52 [^\]]*\] A program asked to set the clipboard/.test((document.getElementById('logView') || {}).textContent || ''), null, 'the refusal', 5000).then(() => true, (e) => { notSaid = oneLine(e); return false; });
      await sleep(SETTLE_MS);
      ctx.check('the program sent its clipboard requests', asked);
      const now = await getClip();
      check('osc52', 'a program asking to set the clipboard (OSC 52) leaves it as it was', now === KEPT, shown(now));
      check('osc52-log', 'and Logs says it was blocked', said, `${notSaid} / ${(await m.log()).slice(-200)}`);
      check('osc52-read', 'a program asking to read the clipboard gets no answer', await sent() === '' && got() === '', `sent ${shown(await sent())}, read ${shown(got())}`);
      if (!planted && ctx.opts.artifactsDir) {
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, 'terminal-paste.png'), timeout: 10000 });
      }

      // ---- a plain shell pane asks before several lines ----
      await m.page.click('.tab[data-tab="terminals"]');
      const shells = async () => ((await m.log()).match(/pty-start: pty\.spawn END ok/g) || []).length;
      const before = await shells();
      await m.page.click('#newTermShell');
      const shellUp = await until(async () => await shells() > before);
      ctx.check('a shell pane opened', shellUp, (await m.log()).slice(-300));
      if (!shellUp) { await close(); return; }
      await sleep(2 * SETTLE_MS);
      await screen.click();
      await setClip(SHELL_LINES.join('\r\n'));
      await reset();
      await m.page.keyboard.press('Control+V'); // the harness answers every dialog with Cancel
      await until(() => m.dialogs.length > 0, 3000);
      await sleep(SETTLE_MS);
      const dialog = m.takeDialog();
      check('shell-asks', 'a shell pane asks before pasting several lines', !!dialog && dialog.type === 'confirm' && /multiple lines/i.test(dialog.message), JSON.stringify(dialog || null));
      const shellGot = await sent();
      check('shell-cancel', 'and Cancel pastes nothing', shellGot === '', shown(shellGot));
      await setClip(SHELL_ONE);
      await reset();
      await m.page.keyboard.press('Shift+Insert');
      await until(async () => (await sent()).includes(SHELL_ONE), 5000);
      await sleep(SETTLE_MS);
      // PowerShell may have bracketed paste on or off; the text is what counts here.
      const one = (await sent()).split(START).join('').split(END).join('');
      check(!planted || one === SHELL_ONE || one === SHELL_ONE.repeat(2) ? 'shell-one' : 'shell-one (not in the planted way)',
        'Shift+Insert pastes one line into a shell pane once, without asking', one === SHELL_ONE && m.dialogs.length === 0, `${shown(one)}, ${m.dialogs.length} question(s)`);

      if (planted) {
        const want = planted.mustFail.slice().sort().join(', ');
        ctx.check('exactly the checks the planted break should trip failed', failed.slice().sort().join(', ') === want, `failed: ${failed.join(', ') || 'none'}; wanted: ${want}`);
      }
      ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
      await close();
    },
  };
}

const SCENARIOS = [scenario(null), ...PLANTED.map(scenario)];

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`terminal-paste: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const results = [];
  for (const s of SCENARIOS) results.push(await runScenario(s, opts)); // one at a time: they share the PC's clipboard
  const v = verdict(results, { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nterminal paste: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`terminal-paste crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIOS, PLANTED };
