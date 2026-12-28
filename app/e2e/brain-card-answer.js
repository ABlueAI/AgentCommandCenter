'use strict';
// Run: node app/e2e/brain-card-answer.js [--artifacts <dir>] [--keep]
//
// S18 (the brain tab), "Done when": "... a card answer reaches the pane ...". The real Mako, started
// as the stable copy (the dev copy never sets pane status up) in a fresh `mako-e2e-*` profile through
// cut-checks.js's harness (isolated-profile.js, no real GitHub), with the stub `claude`
// (stubs/claude-stub.js) in question mode:
//   1. pane status is set up from its own button in the Terminals bar, as Blue does it once, and
//      reads "on" (the version probe asks the stub, which answers a made-up 2.1.330);
//   2. a Claude pane opened from the Agents grid draws a numbered question menu and runs the
//      Notification hook pane status installed, as Claude Code does when it waits for an answer; the
//      brain tab then shows the pane's node as "Needs you" and a question card with the menu's
//      question and one button per choice;
//   3. a click the page makes itself (not Blue's) is refused on screen and sends nothing;
//   4. Blue's click on the second choice sends exactly the key "2" to that pane, and the stage
//      says the key was sent.
// With --artifacts it takes one picture of the card before the click (brain-card-answer.png).
//
// S74 (checklist step 86), three more launches: the stub draws the screen a REAL Claude Code drew
// when it asked for permission to run a long, three-line command (fixtures/claude-permission-prompt.json,
// recorded with scripts/record-claude-prompt.js), and the permission card must show the whole command:
//   5. in a pane the prompt fits in, every word is on the card, no button approves it, and Blue's
//      click on Deny sends exactly one key, Esc;
//   6. with the prompt's top cut off (a lower pane), the card says it can't show the whole request;
//   7. planted: a line of the command is wiped from the screen, and the check must notice.
// Every check fails the run visibly; nothing is skipped. It runs on Windows only: pane status talks
// over a Windows named pipe and its hook runs cmd.exe (app/pane-status/), so elsewhere it fails with
// that reason. What it doesn't cover: a real Claude Code waiting in the pane (its screen is a
// recording, made on Linux) and what it does with the key.

const fs = require('fs');
const path = require('path');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

// Written out here, never read from the code under test.
const QUESTION = 'Which colour should the e2e button be?';
const OPTIONS = ['Red', 'Blue', 'Green'];
const STEP_MS = 20000;
// The stage redraws on a pane's status and every 5 s while the brain tab shows (renderer/app.js).
const STAGE_MS = 20000;
const CARD = '#makoPanel-brain .mk-card[data-kind="question"]';
const PERMISSION_CARD = '#makoPanel-brain .mk-card[data-kind="permission"]';
const RECORDED = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-permission-prompt.json'), 'utf8'));

const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// Launch Mako with a stub `claude` that will ask `menu`, set pane status up (part 1) and open a Claude
// pane. Returns null when a check on the way failed (it is already recorded).
async function askingPane(ctx, menu) {
  if (!ctx.isWindows) {
    ctx.check('runs on Windows (pane status uses a Windows named pipe and cmd.exe)', false, `this is ${process.platform}`);
    return null;
  }
  const shot = async (m, name) => {
    if (!ctx.opts.artifactsDir) return;
    fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
    await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, name), timeout: 10000 });
  };
  const calls = ctx.installClaudeStub();
  // The stub runs the hook through app/helper-programs.js, found beside it, so claude.cmd starts the
  // stub where it is in the repository instead of the harness's copy.
  fs.writeFileSync(path.join(ctx.paths.bin, 'claude.cmd'), `@node "${path.join(__dirname, 'stubs', 'claude-stub.js')}" %*\r\n`);
  const stubLog = path.join(ctx.paths.root, 'claude-stub.log');
  fs.writeFileSync(`${stubLog}.menu.json`, JSON.stringify(menu));
  const keys = () => readLines(`${stubLog}.keys.jsonl`);
  const events = () => readLines(`${stubLog}.events.jsonl`);
  const main = ctx.repo('alpha');
  ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: main }, 'stable');
  ctx.agentWorktree(main, 'card-task');
  const m = await ctx.launch({ instance: 'stable' });

  // ---- 1. pane status set up from its own button ----
  await m.page.click('.tab[data-tab="terminals"]');
  const SETUP = '#paneStatusHost .pane-status-setup';
  const setupText = () => m.page.evaluate((sel) => { const el = document.querySelector(sel); return el ? `${el.className} | ${el.textContent}` : 'no setup control'; }, SETUP);
  const offered = await m.waitFor((sel) => { const el = document.querySelector(`${sel}.ps-setup-off .pane-status-setup-action`); return !!el && !el.hidden; }, SETUP, 'the Set up button', STEP_MS).then(() => true, () => false);
  ctx.check('1: a fresh profile offers pane status\'s Set up button', offered, await setupText());
  if (!offered) { await m.close(); return null; }
  await m.page.click(`${SETUP} .pane-status-setup-action`);
  const on = await m.waitFor((sel) => !!document.querySelector(`${sel}.ps-setup-on`), SETUP, 'pane status on', 30000).then(() => true, () => false);
  ctx.check('1: after the click pane status is on', on, `${await setupText()} / ${(await m.log()).split(/\r?\n/).filter((l) => /pane-status/.test(l)).slice(-4).join(' / ')}`);
  if (!on) { await m.close(); return null; }

  // ---- a Claude pane asks ----
  // GitHub's Windows screen is 1024 by 768, where a new pane is only 11 rows high. Zoomed out, the
  // recorded screen fits in the pane.
  if (menu.screen) await m.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.setZoomFactor(0.5)));
  await m.page.click('.tab[data-tab="agents"]');
  await m.page.click('#agentGrid [data-act="claude"]');
  const end = Date.now() + STEP_MS;
  while (calls().length < 1 && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  ctx.check('the Agents grid\'s Claude button started the stub claude', calls().length >= 1, `${calls().length} call(s)`);
  await m.page.click('#makoTab-brain');
  return { m, shot, calls, keys, events };
}

const SCENARIO = {
  id: 'brain-card-answer',
  steps: [],
  title: 'S18: a question card\'s answer, clicked by Blue, reaches the Claude pane that asked',
  async run(ctx) {
    const pane = await askingPane(ctx, { question: QUESTION, options: OPTIONS });
    if (!pane) return;
    const { m, shot, calls, keys, events } = pane;

    // ---- 2. the brain tab shows a question card ----
    const NODES = '#makoStageField .mk-node[data-task]';
    const cardUp = await m.waitFor((sel) => document.querySelectorAll(`${sel} button[data-action="answer"]`).length > 0, CARD, 'the question card', STAGE_MS).then(() => true, () => false);
    const card = await m.page.evaluate((sel) => {
      const cards = [...document.querySelectorAll(sel)];
      const c = cards[0];
      return {
        count: cards.length,
        task: c ? c.getAttribute('data-task') : null,
        question: c ? ((c.querySelector('.mk-question') || {}).textContent || '') : '',
        answers: c ? [...c.querySelectorAll('button[data-action="answer"]')].map((b) => [b.getAttribute('data-answer'), b.textContent]) : [],
      };
    }, CARD);
    const paneStatusLog = async () => (await m.log()).split(/\r?\n/).filter((l) => /pane-status/.test(l)).slice(-4).join(' / ');
    ctx.check('2: the brain tab shows one question card for the pane', cardUp && card.count === 1, `${JSON.stringify(card)} / hook: ${JSON.stringify(events())} / ${await paneStatusLog()}`);
    if (!cardUp) { await m.close(); return; }
    ctx.check('2: the card shows the pane\'s question', card.question === QUESTION, card.question);
    ctx.check('2: one answer button per choice, in the menu\'s order', JSON.stringify(card.answers) === JSON.stringify(OPTIONS.map((o, i) => [`opt-${i + 1}`, o])), JSON.stringify(card.answers));
    const node = await m.page.evaluate(([sel, id]) => { const n = document.querySelector(`${sel}[data-task="${id}"]`); return n ? n.getAttribute('data-state') : null; }, [NODES, card.task]);
    ctx.check('2: the pane\'s node reads "needs you"', node === 'needs', String(node));
    // cmd.exe's exit code can't say the reporter ran (pane status's entry ends in `exit /b 0`); the
    // card above, which needs the pane's "attention" status, is the proof that it did.
    ctx.check('2: the stub started the Notification hook and cmd.exe exited 0', events().filter((e) => e.step === 'hook').length > 0 && events().every((e) => e.ok !== false), JSON.stringify(events()));
    ctx.check('2: no logged call to the stub was the version probe', calls().every((c) => !(c.argv.length === 1 && c.argv[0] === '--version')), JSON.stringify(calls()));
    await shot(m, 'brain-card-answer.png');

    // ---- 3. a click the page makes itself is refused and sends nothing ----
    const BUTTON = `${CARD} button[data-answer="opt-2"]`;
    const status = () => m.page.evaluate(() => (document.getElementById('makoStageFindStatus') || {}).textContent || '');
    await m.page.evaluate((sel) => document.querySelector(sel).click(), BUTTON);
    const refused = await m.waitFor(() => /^Not sent: not-blue\./.test((document.getElementById('makoStageFindStatus') || {}).textContent || ''), null, 'the refusal', 5000).then(() => true, () => false);
    ctx.check('3: a click the page made itself is refused on screen ("not-blue")', refused, await status());
    await new Promise((r) => setTimeout(r, 1500));
    ctx.check('3: and no key reached the pane', keys().length === 0, JSON.stringify(keys()));

    // ---- 4. Blue's click sends "2" to the pane ----
    await m.page.click(BUTTON);
    const kEnd = Date.now() + STEP_MS;
    while (keys().length < 1 && Date.now() < kEnd) await new Promise((r) => setTimeout(r, 200));
    await new Promise((r) => setTimeout(r, 1000));
    const got = keys();
    ctx.check('4: Blue\'s click on "Blue" sent exactly the key "2" to the pane', got.length === 1 && got[0].key === '2', JSON.stringify(got));
    const sent = await m.waitFor(() => /^Key sent to /.test((document.getElementById('makoStageFindStatus') || {}).textContent || ''), null, 'the sent line', 5000).then(() => true, () => false);
    ctx.check('4: the stage says the key was sent', sent, await status());

    const pageErrors = m.pageErrors.slice();
    ctx.check('no uncaught error in the page', pageErrors.length === 0, pageErrors.join(' | '));
    await m.close();
  },
};

// What a permission card says of a command. Spaces don't count: the screen wraps the command's lines.
function cardVerdict(card, command) {
  const squeeze = (t) => String(t).replace(/\s+/g, '');
  if (squeeze(card.detail.join('')).includes(squeeze(command)) && !card.incomplete) return 'whole';
  return card.incomplete ? 'says it is cut' : 'CUT WITHOUT SAYING SO';
}

// screen: { cols, rows, bytes }; want: cardVerdict's answer.
function permissionScenario({ id, title, n, screen, want, deny }) {
  return {
    id,
    steps: [86],
    title,
    bytes: screen.bytes,
    async run(ctx) {
      const pane = await askingPane(ctx, { screen: screen.bytes });
      if (!pane) return;
      const { m, shot, keys, events } = pane;
      const up = await m.waitFor((sel) => !!document.querySelector(sel), PERMISSION_CARD, 'the permission card', STAGE_MS).then(() => true, () => false);
      const size = events().find((e) => e.step === 'screen') || {};
      ctx.check(`${n}: the pane is large enough for the recorded screen (${screen.cols} x ${screen.rows})`, size.cols >= screen.cols && size.rows >= screen.rows, JSON.stringify(size));
      ctx.check(`${n}: the brain tab shows a permission card`, up, JSON.stringify(events()));
      if (!up) { await m.close(); return; }
      const card = await m.page.evaluate((sel) => {
        const c = document.querySelector(sel);
        return {
          detail: [...c.querySelectorAll('.mk-prompt-detail')].map((p) => p.textContent),
          incomplete: !!c.querySelector('[data-incomplete]'),
          buttons: [...c.querySelectorAll('button')].map((b) => b.getAttribute('data-action')),
        };
      }, PERMISSION_CARD);
      const got = cardVerdict(card, RECORDED.command);
      ctx.check(`${n}: the card's command: ${want}`, got === want, `${got}: ${JSON.stringify(card)}`);
      if (ctx.opts.artifactsDir) await m.page.locator(PERMISSION_CARD).first().scrollIntoViewIfNeeded(); // it is below the stage
      await shot(m, `${id}.png`);
      if (deny) {
        ctx.check(`${n}: Deny is there and no button approves`, card.buttons.includes('deny') && !card.buttons.some((b) => /allow|answer/.test(String(b))), JSON.stringify(card.buttons));
        ctx.check(`${n}: no key reached the pane before the click`, keys().length === 0, JSON.stringify(keys()));
        await m.page.click(`${PERMISSION_CARD} button[data-action="deny"]`);
        const end = Date.now() + STEP_MS;
        while (keys().length < 1 && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
        await new Promise((r) => setTimeout(r, 1000)); // long enough for an unwanted second key
        ctx.check(`${n}: Blue's click on Deny sent exactly one key, Esc`, JSON.stringify(keys().map((k) => k.key)) === JSON.stringify(['\x1b']), JSON.stringify(keys()));
      }
      ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
      await m.close();
    },
  };
}

const WIPED = "printf 'two' > made-up-two.txt";
const PERMISSION_SCENARIOS = [
  { id: 'brain-card-permission', title: 'S74: the permission card shows the whole of a real Claude Code request, and Deny sends one key', n: 5, screen: RECORDED.screens.whole, want: 'whole', deny: true },
  { id: 'brain-card-permission-cut', title: 'S74: a request cut off by a low pane is called cut', n: 6, screen: RECORDED.screens.cut, want: 'says it is cut' },
  { id: 'brain-card-permission-planted', title: 'S74: planted: a line of the command is missing, and it must be noticed', n: 7, want: 'CUT WITHOUT SAYING SO',
    screen: Object.assign({}, RECORDED.screens.whole, { bytes: RECORDED.screens.whole.bytes.replace(WIPED, ' '.repeat(WIPED.length)) }) },
].map(permissionScenario);

async function main() {
  const argv = process.argv.slice(2);
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`brain-card-answer: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const results = [];
  for (const one of [SCENARIO, ...PERMISSION_SCENARIOS]) results.push(await runScenario(one, opts));
  const v = verdict(results, { ci: process.env.GITHUB_ACTIONS === 'true' });
  process.stdout.write(`\nbrain card answer: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`brain-card-answer crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SCENARIO, PERMISSION_SCENARIOS, QUESTION, OPTIONS, cardVerdict };
