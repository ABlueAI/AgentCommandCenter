'use strict';
// Run: node app/e2e/long-output.js [--only <id>] [--artifacts <dir>] [--keep]
//
// S74: Mako left alone with busy agents. Agents may work for hours unattended, so what Mako keeps must not
// grow with what they print or with how many panes were opened. The real Mako, as the dev copy in a
// fresh `mako-e2e-*` profile (cut-checks.js's harness), with a stand-in `claude` (stubs/output-stub.js):
//   1. one agent's pane is opened and closed CYCLES times: page elements, listeners and memory end where
//      they were after the first WARM_CYCLES;
//   2. PANES agents print at once, in batches (TARGETS). A pane keeps 5,000 lines, so after the first
//      batches every pane is full and memory must stay where it is;
//   3. while they print, a line Blue types reaches its agent once, and the tabs still answer;
//   4. every pane ends on its agent's last line, whole.
// A second run plants three leaks (PLANTED) and must fail exactly the checks they should trip: the window
// keeps every piece of output, main keeps every message it sends, and the window keeps each closed pane.
//
// It plays the output of a long session fast. It is not a long session: what goes wrong only after
// hours on the clock (a timer, a login, the PC going to sleep) is not covered, nor are pane status's hooks,
// the shark (GitHub's machines have no graphics card) and a real Claude Code.

const fs = require('fs');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const PANES = 4;
const WARM_CYCLES = 5;
const CYCLES = 20;
// How many turns each agent has played after each batch; a turn is about 4 KB (stubs/output-stub.js).
// The third is long, so Blue's typing and clicks fall in the middle of it.
const TARGETS = Object.freeze([1200, 2400, 6000, 7200]);
const WARM_BATCHES = 2; // the first fills every pane's 5,000 lines, the second settles the engine
const BATCHES = TARGETS.length;
const TURNS = TARGETS[BATCHES - 1];
const STEP_MS = 20000;
const BATCH_MS = 45000;
const TAB_MS = 5000;
const TYPED = 'a line typed while the agents are busy';
const MB = 1024 * 1024;
// How much may be left over, after a garbage collection. Each planted leak keeps far more.
const LIMITS = Object.freeze({ windowMB: 10, mainMB: 10, nodes: 400, listeners: 30 });
const PLANTED = Object.freeze(['cycle-elements', 'output-window', 'output-main']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms) {
  const end = Date.now() + (ms || STEP_MS);
  let v;
  while (!(v = await pred()) && Date.now() < end) await sleep(100);
  return v;
}

/** What is kept now: { windowMB, mainMB, nodes, listeners }. */
function kept(raw) {
  const out = {
    windowMB: (raw.heap.usedSize + raw.heap.backingStorageSize) / MB, mainMB: (raw.main.heapUsed + raw.main.external) / MB,
    nodes: raw.dom.nodes, listeners: raw.dom.jsEventListeners,
  };
  // A number that isn't there must not pass as "no growth".
  for (const [k, v] of Object.entries(out)) if (!Number.isFinite(v)) throw new Error(`Mako's ${k} could not be measured`);
  return out;
}
/** Which of `keys` grew past their limit from `a` to `b`: null, or a sentence with the numbers. */
function grown(a, b, keys) {
  const over = keys.filter((k) => b[k] - a[k] > LIMITS[k]);
  return over.length ? over.map((k) => `${k} ${a[k].toFixed(1)} to ${b[k].toFixed(1)}, limit +${LIMITS[k]}`).join('; ') : null;
}

/** Did the planted run fail exactly the checks it should? Returns null, or what is wrong. */
function plantedProblem(failed, want) {
  const missed = want.filter((id) => !failed.includes(id));
  const extra = failed.filter((id) => !want.includes(id));
  if (!missed.length && !extra.length) return null;
  return [missed.length ? `not noticed: ${missed.join(', ')}` : '', extra.length ? `also failed: ${extra.join(', ')}` : ''].filter(Boolean).join('; ');
}

function installStub(ctx) {
  const calls = ctx.installClaudeStub(); // sets MAKO_E2E_CLAUDE_LOG for every launch
  const { bin, root } = ctx.paths;
  const stub = path.join(__dirname, 'stubs', 'output-stub.js');
  if (ctx.isWindows) fs.writeFileSync(path.join(bin, 'claude.cmd'), `@node "${stub}" %*\r\n`);
  else {
    // Elsewhere a stand-in for PowerShell runs the same command, enough to work on this file.
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec node "${stub}" "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'powershell.exe'), '#!/bin/sh\nfor last; do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 });
  }
  // Written beside it and renamed, so an agent never reads half a number.
  const file = path.join(root, 'claude-stub.log.turns');
  const play = (turns) => { fs.writeFileSync(`${file}.new`, String(turns)); fs.renameSync(`${file}.new`, file); };
  return { calls, play };
}

function scenario(planted) {
  return {
    id: planted ? 'long-output-planted' : 'long-output',
    steps: [],
    rows: ['S74'],
    title: planted ? 'planted leaks, which must be noticed: output kept in the window and in main, and closed panes kept'
      : 'busy agents print for a long time: nothing Mako keeps grows, typing and the tabs still work',
    async run(ctx) {
      const failed = [];
      // In the planted run a failing check is what is wanted: it is kept and judged at the end.
      const check = (id, label, ok, detail) => {
        if (!planted) return ctx.check(label, ok, detail);
        if (!ok) failed.push(id);
        process.stdout.write(`    . ${ok ? 'holds' : 'fails'}: ${label}${ok ? '' : ` (${detail})`}\n`);
        return !!ok;
      };
      const { calls, play } = installStub(ctx);
      const repo = ctx.repo('busy');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: repo });
      for (let i = 0; i < PANES; i += 1) ctx.agentWorktree(repo, `task-${i}`);

      const m = await ctx.launch();
      const cdp = await m.page.context().newCDPSession(m.page);
      const measure = async (label) => {
        // Twice: what the first collection lets go of can hold more.
        for (let i = 0; i < 2; i += 1) { await cdp.send('HeapProfiler.collectGarbage'); await sleep(200); }
        const main = await m.app.evaluate(() => {
          const load = process.mainModule.require;
          load('v8').setFlagsFromString('--expose-gc');
          const gc = load('vm').runInNewContext('gc');
          gc(); gc();
          const { heapUsed, external } = process.memoryUsage();
          return { heapUsed, external };
        });
        const now = kept({ main, heap: await cdp.send('Runtime.getHeapUsage'), dom: await cdp.send('Memory.getDOMCounters') });
        process.stdout.write(`    . ${label}: window ${now.windowMB.toFixed(1)} MB, main ${now.mainMB.toFixed(1)} MB, ${now.nodes} page elements, ${now.listeners} listeners\n`);
        return now;
      };
      const view = async (tab) => {
        await m.page.click(`.tab[data-tab="${tab}"]`, { timeout: STEP_MS });
        await m.waitFor((t) => document.querySelector(`.tab[data-tab="${t}"]`).classList.contains('active'), tab, `the ${tab} view`);
      };
      const open = async (i) => {
        await view('agents');
        const n = calls().length;
        await m.page.locator('#agentGrid [data-act="claude"]').nth(i).click();
        // The pane must be gone or there for real: the next step closes it or counts on it.
        if (!await until(() => calls().length === n + 1)) throw new Error(`agent ${i} did not start`);
      };
      const PANE_X = '#terminalGrid .term-pane .x, #terminalDock .term-pane .x';
      const cycle = async () => {
        await open(0);
        await view('terminals');
        if (planted) await m.page.evaluate(() => { (window.plantedPanes = window.plantedPanes || []).push(document.querySelector('.term-pane')); });
        await m.page.click(PANE_X);
        await m.waitFor(() => terms.size === 0, null, 'the pane to close');
      };

      // 1. Panes opened and closed.
      await m.waitFor((n) => document.querySelectorAll('#agentGrid [data-act="claude"]').length === n, PANES, 'the agents');
      for (let i = 0; i < WARM_CYCLES; i += 1) await cycle();
      const few = await measure(`after ${WARM_CYCLES} panes opened and closed`);
      for (let i = 0; i < CYCLES; i += 1) await cycle();
      const many = await measure(`after ${WARM_CYCLES + CYCLES}`);
      const elements = grown(few, many, ['nodes', 'listeners']);
      check('cycle-elements', `1: ${CYCLES} more panes opened and closed leave no page elements or listeners behind`, !elements, elements);
      const memory = grown(few, many, ['windowMB', 'mainMB']);
      check('cycle-memory', '1: and no memory', !memory, memory);

      // 2. All agents print at once.
      for (let i = 0; i < PANES; i += 1) await open(i);
      await view('terminals');
      if (!ctx.check(`2: ${PANES} agents are open`, await m.page.evaluate(() => terms.size) === PANES)) return;
      if (planted) {
        await m.page.evaluate(() => { window.plantedOutput = []; window.cc.onPtyData(({ data }) => window.plantedOutput.push(data)); });
        await m.app.evaluate(({ BrowserWindow }) => {
          const wc = BrowserWindow.getAllWindows()[0].webContents;
          const send = wc.send.bind(wc);
          global.plantedSent = [];
          wc.send = (...args) => { global.plantedSent.push(JSON.stringify(args)); return send(...args); };
        });
      } else {
        await m.page.evaluate(() => { window.outputSeen = 0; window.cc.onPtyData(({ data }) => { window.outputSeen += data.length; }); });
      }
      // Which panes show `text` near the end of what they hold, and how many lines each holds.
      const ends = (text) => m.page.evaluate((want) => [...terms.values()].map((t) => {
        const b = t.term.buffer.active;
        for (let i = b.length - 1; i >= Math.max(0, b.length - 120); i -= 1) {
          if (b.getLine(i).translateToString(true).includes(want)) return b.length;
        }
        return 0;
      }), text);
      let warm = null;
      for (let batch = 1; batch <= BATCHES; batch += 1) {
        const started = Date.now();
        play(TARGETS[batch - 1]);
        if (batch === WARM_BATCHES + 1) {
          // 3. In the middle of it: the first pane's agent gets a typed line, and the views change.
          const at = Date.now();
          await view('agents');
          await view('terminals');
          const took = Date.now() - at;
          check('tabs', `3: the tabs answer within ${TAB_MS / 1000} seconds while ${PANES} agents print`, took <= TAB_MS, `${took} ms`);
          await m.page.locator('.xterm-screen:visible').first().click();
          await m.page.keyboard.type(TYPED);
          await m.page.keyboard.press('Enter');
          const over = await ends(`batch ${batch} done`);
          ctx.check('3: the agents were still printing then', !over.some(Boolean), JSON.stringify(over));
        }
        const all = await until(async () => (await ends(`batch ${batch} done`)).every(Boolean), BATCH_MS);
        if (!ctx.check(`2: batch ${batch} of ${BATCHES} is on every pane`, all, `not after ${BATCH_MS / 1000} seconds: ${JSON.stringify(await ends(`batch ${batch} done`))}`)) return;
        process.stdout.write(`    . batch ${batch} took ${((Date.now() - started) / 1000).toFixed(1)} s\n`);
        if (batch === WARM_BATCHES) warm = await measure(`after ${batch} batches`);
      }
      const last = await measure(`after ${BATCHES}`);
      // Not the page elements: how many a full screen needs depends on what is on it.
      const win = grown(warm, last, ['windowMB', 'listeners']);
      check('output-window', '2: the window keeps no more after three times the output', !win, win);
      const main = grown(warm, last, ['mainMB']);
      check('output-main', '2: nor does Mako\'s main program', !main, main);
      if (!planted) {
        const seen = await m.page.evaluate(() => window.outputSeen);
        // Windows redraws a pane itself and passes on less than the agent printed, so this has a low bar.
        ctx.check('2: the panes really got that output', seen > PANES * TURNS * 500, `${seen} characters`);
        process.stdout.write(`    . the window was sent ${(seen / 1e6).toFixed(0)} million characters\n`);
      }
      await until(() => calls.typed().length > 0);
      check('typed', '3: the line typed meanwhile reached one agent, once and whole', JSON.stringify(calls.typed().map((t) => t.text)) === JSON.stringify([TYPED]), JSON.stringify(calls.typed()));

      // 4. What Blue finds when he comes back.
      const held = await ends(`step ${TURNS} finished`);
      check('last-line', '4: every pane ends on its agent\'s last step', held.length === PANES && held.every(Boolean), JSON.stringify(held));
      check('bounded', '4: and holds a full history of 5,000 lines and its screen, no more', held.every((n) => n > 5000 && n < 5200), JSON.stringify(held));
      ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
      if (planted) {
        const wrong = plantedProblem(failed, PLANTED);
        ctx.check('exactly the checks the planted leaks should trip failed', wrong === null, wrong);
      }
    },
  };
}

const SCENARIOS = [scenario(false), scenario(true)];

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  let chosen = SCENARIOS;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else if (argv[i] === '--only' && SCENARIOS.some((s) => s.id === argv[i + 1])) { chosen = SCENARIOS.filter((s) => s.id === argv[i + 1]); i++; }
    else { process.stderr.write(`long-output: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const results = [];
  for (const s of chosen) results.push(await runScenario(s, opts));
  const v = verdict(results, { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nlong output: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`long-output crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIOS, PLANTED, LIMITS, kept, grown, plantedProblem };
