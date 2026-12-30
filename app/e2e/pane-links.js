'use strict';
// Run: node app/pane-links-app-integration.test.js   (npm test runs it; Linux: under xvfb-run -a)
//
// S74: links in a terminal pane, clicked for real in the running app. Each run opens a + Shell pane,
// shows a text with links, moves the mouse over a link and clicks it, and reads what Mako asks ("Open
// this terminal link in your browser?") and which address it would then hand to Windows:
//   plain    what a command prints: a short link, one longer than the pane is wide, one behind a name,
//            and three that Mako refuses;
//   agent    what a real Claude Code drew (AGENT_FRAME): it breaks a long link over two rows itself, and
//            takes the mouse;
//   planted  the plain text with the pane's two link handlers taken away: nothing may open, or the
//            check would prove nothing.
// Three things are replaced, all where Mako meets Windows: the question box (a stand-in answers it and
// keeps what it showed), the browser (the address is kept, nothing opens) and the clipboard. On Windows the pane is a
// real PowerShell; elsewhere a small shell script stands in for powershell.exe.

const fs = require('fs');
const path = require('path');

const isWindows = process.platform === 'win32';
const JOB = 'https://github.com/ABlueAI/AgentCommandCenter/actions/runs/52659717316/job/162964702042';
const PR = 'https://github.com/ABlueAI/AgentCommandCenter/pull/1233';
const SHORT = 'https://example.com/short/1';
const NAMED = 'https://example.com/behind-a-name';
const LONG = `https://example.com/long/${'0123456789'.repeat(24)}/last`; // over 240 characters: wider than the pane

const osc8 = (url, text) => `\x1b]8;;${url}\x07${text}\x1b]8;;\x07`;
const REFUSED = Object.freeze({
  'a file': ['file:///C:/Windows/win.ini', 'OPENFILE', 'url-protocol-not-allowed'],
  'an app': ['claude://claude.ai/new', 'OPENAPP', 'url-protocol-not-allowed'],
  'a sign-in in the address': ['https://github.com@example.com/', 'OPENUSER', 'url-userinfo-not-allowed'],
});
const PLAIN = ['\x1b[2J\x1b[H', `see (${SHORT}).`, `long ${LONG} tail`, `named ${osc8(NAMED, 'PR-1233')} here`,
  ...Object.values(REFUSED).map(([url, text]) => `refused ${osc8(url, text)}`), 'nothing to click here', 'ALLSHOWN'].join('\r\n');

// The end of an answer as Claude Code 2.1.358 drew it in a pane of 60 columns and 40 rows on 2026-12-30,
// byte for byte, after the switches it sets at its start (its own screen, and the mouse). The answer was
// made up and came from a stand-in service on the same machine. To record it again: start Claude Code in a
// pty of that size with ANTHROPIC_BASE_URL at such a service (e2e/real-claude-resume.js in PR #1148 has
// one), let it answer with these links, and keep what it writes.
const link = (id, url, text) => `\x1b]8;id=${id};${url}\x07${text}`;
const END = '\x1b]8;;\x07';
const AGENT_FRAME = '\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[2J\x1b[H'
  + '\x1b[38;5;231m●\x1b[3G\x1b[39mThe\x1b[7GPR\x1b[10Gis\x1b[13Gready:\r\x1b[2C\x1b[1B'
  + `${link('136dczx', PR, PR)}${END}\r\x1b[2C\x1b[1Band\x1b[7Gthe\x1b[11Glog\x1b[15Gis\x1b[18Gat\x1b[21G`
  + `${link('1k96xsv', JOB, 'https://github.com/ABlueAI/AgentCommandC')}${END}\r\x1b[2C\x1b[1B`
  + `${link('1k96xsv', JOB, 'enter/actions/runs/52659717316/job/162964702042')}\x1b[51G${END}for\x1b[55Gyou.\r\x1b[2C\x1b[2B`
  + '-\x1b[5GA\x1b[7Gnamed\x1b[13Gone:\x1b[18GPR\x1b[21G1233\x1b[26G('
  + `${link('136dczx', PR, 'https://github.com/ABlueAI/AgentCo')}${END}\r\x1b[4C\x1b[1B`
  + `${link('136dczx', PR, 'mmandCenter/pull/1233')}${END})\r\x1b[2C\x1b[2BALLSHOWN`;

const STAND_IN = '#!/bin/sh\necho "PS stand-in>"; read -r f; cat "$f"; exec sleep 600\n';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, ms) {
  for (const end = Date.now() + (ms || 20000); Date.now() < end;) { const v = await fn(); if (v) return v; await sleep(50); }
  throw new Error(`waited too long for ${label}`);
}

/* global terms */
async function one(m, ctx, { text, planted }, act) {
  const { page } = m;
  const screen = () => page.evaluate(() => { const t = [...terms.values()][0]; if (!t) return []; const b = t.term.buffer.active; return Array.from({ length: t.term.rows }, (_, i) => { const l = b.getLine(b.viewportY + i); return l ? l.translateToString(true) : ''; }); });
  // The middle of the cell where `word` starts on the pane's screen, plus `along` cells.
  const at = async (word, along) => {
    const rows = await screen();
    const y = rows.findIndex((r) => r.includes(word));
    if (y < 0) throw new Error(`"${word}" is not on the pane's screen`);
    return page.evaluate(([x, yy]) => { const t = [...terms.values()][0].term; const r = t.element.querySelector('.xterm-screen').getBoundingClientRect(); return { x: r.left + (x + 0.5) * r.width / t.cols, y: r.top + (yy + 0.5) * r.height / t.rows }; }, [rows[y].indexOf(word) + (along || 0), y]);
  };
  const seen = () => m.app.evaluate(() => { const s = globalThis.__makoLinks; const out = { asked: s.asked, opened: s.opened }; s.asked = []; s.opened = []; return out; });
  const over = async (p) => { await page.mouse.move(p.x, p.y + 1); await page.mouse.move(p.x, p.y); await sleep(150); };
  const tools = {
    screen, seen,
    cols: () => page.evaluate(() => [...terms.values()][0].term.cols),
    answer: (yes) => m.app.evaluate((_e, v) => { globalThis.__makoLinks.answer = v; }, yes),
    // slip: how far the mouse moves while the button is down; a hand is never quite still.
    async click(word, along, slip) { const p = await at(word, along); await over(p); await page.mouse.down(); if (slip) await page.mouse.move(p.x + slip, p.y); await page.mouse.up(); await sleep(400); return seen(); },
    async twice(word, along) { const p = await at(word, along); await over(p); await page.mouse.dblclick(p.x, p.y); await sleep(400); return seen(); },
    // The right button: copies what is selected, or pastes.
    async right(word, along) { const p = await at(word, along); await over(p); await page.mouse.click(p.x, p.y, { button: 'right' }); await sleep(400); return { ...await seen(), clipboard: await m.app.evaluate(() => globalThis.__makoLinks.clipboard) }; },
    // Drags over part of the text, as when Blue selects a link to copy it. `down`: that many rows straight down.
    async drag(word, cells, shift, down) {
      const a = await at(word, 1), b = await at(word, 1 + cells);
      if (down) b.y += down * await page.evaluate(() => { const t = [...terms.values()][0].term; return t.element.querySelector('.xterm-screen').getBoundingClientRect().height / t.rows; });
      if (shift) await page.keyboard.down('Shift');
      await over(a); await page.mouse.down(); await page.mouse.move((a.x + b.x) / 2, b.y); await page.mouse.move(b.x, b.y); await page.mouse.up();
      if (shift) await page.keyboard.up('Shift');
      await sleep(400);
      const selected = await page.evaluate(() => { const t = [...terms.values()][0].term; return t.getSelection(); });
      return { selected, ...await seen() };
    },
    refusals: async () => (await m.log()).split(/\r?\n/).filter((l) => l.includes('Open link refused')),
  };

  await page.evaluate((bare) => {
    const T = window.makoTerminal || (window.makoTerminal = window.Terminal);
    const W = window.makoWebLinks || (window.makoWebLinks = window.WebLinksAddon);
    window.Terminal = bare ? class extends T { constructor(o) { super({ ...o, linkHandler: { activate() {} } }); } } : T;
    window.WebLinksAddon = bare ? { WebLinksAddon: class { activate() {} dispose() {} } } : W;
  }, !!planted);
  const file = path.join(ctx.paths.root, 'links.txt');
  fs.writeFileSync(file, text);
  await page.click('.tab[data-tab="terminals"]');
  await page.click('#newTermShell');
  await until(async () => (await screen()).some((l) => /^PS .*>/.test(l)), 'the prompt', 45000);
  await page.click('.term-pane .xterm');
  // PowerShell shows the text and then waits, so that its own prompt changes nothing on the screen.
  await page.keyboard.type(isWindows ? `[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Console]::Write([IO.File]::ReadAllText('${file}')); while ($true) { Start-Sleep 60 }` : file);
  await page.keyboard.press('Enter');
  await until(async () => (await screen()).some((l) => l.trim() === 'ALLSHOWN'), 'the text');
  await sleep(500);
  await seen();
  const out = await act(tools);
  await page.click('.term-pane .x');
  await until(() => page.evaluate(() => terms.size === 0), 'the pane to close');
  return out;
}

async function plain(t) {
  const out = { cols: await t.cols(), text: await t.screen() };
  await t.answer(true);
  out.short = await t.click(SHORT, 3);
  out.longFirst = await t.click('https://example.com/long/', 3);
  out.longLast = await t.click('/last', 1);
  out.named = await t.click('PR-1233', 2);
  out.nothing = await t.click('nothing to click', 3);
  out.dragged = await t.drag(SHORT, 12);
  out.copied = await t.right(SHORT, 5);
  out.pasted = await t.right(SHORT, 5);
  out.little = await t.drag(SHORT, 2);
  out.down = await t.drag('https://example.com/long/', 0, false, 1);
  out.slipped = await t.click(SHORT, 3, 2);
  out.twice = await t.twice(SHORT, 3);
  await t.answer(false);
  out.cancelled = await t.click(SHORT, 3);
  await t.answer(true);
  out.refused = {};
  for (const [name, [, text]] of Object.entries(REFUSED)) {
    const before = (await t.refusals()).length;
    out.refused[name] = { ...await t.click(text, 2), logs: (await t.refusals()).slice(before) };
  }
  return out;
}

async function agent(t) {
  await t.answer(true);
  return {
    cols: await t.cols(), text: await t.screen(),
    whole: await t.click(PR, 3),
    first: await t.click('at https://github.com/ABlueAI/AgentCommandC', 6),
    second: await t.click('enter/actions/runs', 3),
    nested: await t.click('mmandCenter/pull/1233', 3),
    words: await t.click('ready:', 2),
    dragged: await t.drag('enter/actions/runs', 12, true),
    after: await t.click('enter/actions/runs', 3),
    handed: await t.drag('enter/actions/runs', 12),
  };
}

const RUNS = Object.freeze({
  plain: [{ text: PLAIN }, plain],
  agent: [{ text: AGENT_FRAME }, agent],
  planted: [{ text: PLAIN, planted: true }, async (t) => { await t.answer(true); return { short: await t.click(SHORT, 3), named: await t.click('PR-1233', 2) }; }],
});

/** The scenario; what each run found goes into `results` by name. */
const scenario = (results) => ({
  id: 'pane-links',
  steps: [],
  rows: ['S74'],
  title: 'a link clicked in a pane asks once, with its whole address',
  async run(ctx) {
    if (!isWindows) {
      const shim = path.join(ctx.paths.bin, 'powershell.exe');
      fs.writeFileSync(shim, STAND_IN);
      fs.chmodSync(shim, 0o755);
    }
    ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: ctx.repo('alpha') });
    const m = await ctx.launch();
    await m.app.evaluate(({ BrowserWindow, clipboard, dialog, shell }) => {
      const s = globalThis.__makoLinks = { asked: [], opened: [], answer: false, clipboard: 'made-up' };
      clipboard.readText = () => s.clipboard;
      clipboard.writeText = (text) => { s.clipboard = String(text); };
      shell.openExternal = async (url) => { s.opened.push(String(url)); };
      dialog.showMessageBox = async (...args) => {
        const o = args[args.length - 1];
        s.asked.push({ detail: o.detail, safe: o.buttons[o.defaultId] === 'Cancel' && o.buttons[o.cancelId] === 'Cancel' });
        return { response: o.buttons.indexOf(s.answer ? 'Open Link' : 'Cancel') };
      };
      BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(0.6); // more rows on a small screen
    });
    for (const [name, [how, act]] of Object.entries(RUNS)) {
      try { results[name] = await one(m, ctx, how, act); } catch (e) {
        const text = await m.page.evaluate(() => { const t = [...terms.values()][0]; if (!t) return ['no pane']; const b = t.term.buffer.active; return [`${t.term.cols}x${t.term.rows}`, ...Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true))]; }).catch((x) => [String(x)]);
        process.stderr.write(`${name} stopped; its pane held:\n${text.map((l) => `    | ${l}`).join('\n')}\n`);
        throw e;
      }
    }
    ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
  },
});

module.exports = { scenario, SHORT, LONG, NAMED, PR, JOB, REFUSED };
