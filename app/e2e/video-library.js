'use strict';
// Used by app/video-library-app-integration.test.js (part of `npm test`).
//
// S74: Video Scout's Library in the real Mako (the dev copy in a fresh `mako-e2e-*` profile,
// cut-checks.js's harness), by real clicks. The runs are saved by Mako's own save script
// (save-claude-video-scout-run.ps1) and listed and read by its own Library script, in real PowerShell.
//   1. A folder holding only runs whose record can't be read is not called empty.
//   2. With three good runs added, Refresh lists them newest first and still says two are not shown.
//   3. Search, the outcome filter and the sort change the list; a report opens letter for letter, its
//      text is never read as a page, and Copy puts the same text on the clipboard.
//   4. A failed run and a report file that is gone each say so; Ask without a Gemini key asks nothing.
//   5. In this ordinary window the report keeps some lines, and the wheel reaches what is under it.
//   6. 300 more runs: all listed, and the last row can be scrolled to and opened.
//   7. Main says it stopped at its folder limit: the Library says so too.
// Planted: main's answer without its list of unreadable runs, and the reader's old style (it cut off
// what didn't fit), which the same checks must notice.
//
// Mako's run folder is fixed (D:\Gemini_Video_Review\downloads) and may hold real reports, so the
// Library script's -RunRoot is swapped in main for a folder of this scenario's own; a call that would
// still use another folder is refused. Off Windows it needs a PowerShell named by MAKO_E2E_POWERSHELL.
// It uses the PC's real clipboard and puts its text back; a copied picture or file is not kept.
// Not covered: a real download or model answer, and Open Report on a live Video Scout pane.

const fs = require('fs');
const path = require('path');
const helpers = require('../helper-programs.js');

const STEP_MS = 40000;
const MANY = 300;
const REPORT = 'Fiskmåsar över hamnen 🦈 — sammanfattning\n\n1. <img src=x onerror="document.title=\'owned\'"> stays text\n2. "quoted", `ticks` & 100 %\n\tan indented line\n\nLast line, no newline';
const RUNS = {
  old: { id: 'run-20261201-090000-000-11-aaaaaaaa', startedAt: '2026-12-01T09:00:00.000Z', title: 'Båtar & <b>gulls</b>', outcome: 'completed', report: REPORT, reason: null },
  failed: { id: 'run-20261202-090000-000-12-bbbbbbbb', startedAt: '2026-12-02T09:00:00.000Z', title: 'Cranes at night', outcome: 'error', report: null, reason: 'The video could not be read.' },
  fresh: { id: 'run-20261203-090000-000-13-cccccccc', startedAt: '2026-12-03T09:00:00.000Z', title: 'Anchors', outcome: 'completed', report: 'Anchors, in short.', reason: null },
};

const CUT = 'run-20261104-090000-000-21-dddddddd';
const NONE = 'run-20261105-090000-000-22-eeeeeeee';

const powershell = () => (process.platform === 'win32' ? helpers.path('powershell') : process.env.MAKO_E2E_POWERSHELL || '');

/** What is wrong with a run, as short names; empty when all is well. */
function problems(S) {
  const out = [];
  const need = (ok, name) => { if (!ok) out.push(name); };
  const says2 = (t) => /\b2 runs not shown: the record can't be read \(see Logs\)/.test(t || '');
  need(S.onlyBroken && says2(S.onlyBroken.list) && !/No Video Scout runs found yet/.test(S.onlyBroken.list), 'called-empty');
  need(S.listed && says2(S.listed.status), 'left-out-unsaid');
  need(S.listed && S.listed.titles.join('|') === [RUNS.fresh, RUNS.failed, RUNS.old].map((r) => r.title).join('|') && /\b3 run\(s\) · 2 with report\b/.test(S.listed.status), 'list');
  need(/GEMINI_API_KEY is not configured/.test(S.asked), 'ask-without-key');
  need(S.reader && S.reader.reportHeight >= 150 && S.reader.reached === true, 'reader-cut-off');
  if (S.planted) return out;
  need(S.search && S.search.join('|') === RUNS.old.title && S.onlyFailed.join('|') === RUNS.failed.title
    && S.sorted.join('|') === [RUNS.fresh, RUNS.old, RUNS.failed].map((r) => r.title).join('|'), 'filters');
  need(S.opened && S.opened.text === REPORT && S.opened.title === RUNS.old.title && S.opened.elements === 0 && !S.opened.owned, 'report-text');
  need(S.clipboard === REPORT, 'copy');
  need(/This run ended with an error; no report was produced\./.test(S.failed) && /The report file for this run is missing\./.test(S.gone), 'no-report-unsaid');
  need(S.top && S.top[0] === true && S.top[1].at === 0 && S.top[1].scrolls === true, 'reader-place');
  need(S.logged && [CUT, NONE].every((id) => S.logged.includes(`[library] not shown: ${id} (`)) && !S.logged.includes('my notes'), 'logs-unnamed');
  need(/some runs are not shown/.test(S.capped), 'limit-unsaid');
  need(S.many && S.many.rows === MANY + 3 && S.many.lastOpened === true, 'many');
  need(S.root && S.root.used > 0 && S.root.refused === 0, 'run-folder');
  need(Array.isArray(S.pageErrors) && S.pageErrors.length === 0, 'page-error');
  return out;
}

/** S collects what happened; the test file judges it with problems(). */
function scenario(S, planted) {
  return {
    id: planted ? 'video-library-planted' : 'video-library',
    steps: [],
    rows: ['S74'],
    title: planted ? 'planted: main leaves out its list of unreadable runs' : 'Video Scout\'s Library, clicked for real',
    async run(ctx) {
      S.planted = !!planted;
      const root = path.join(ctx.paths.root, 'video-runs');
      const save = (r) => {
        const done = helpers.spawnSync(powershell(), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
          path.join(__dirname, '..', '..', 'scripts', 'save-claude-video-scout-run.ps1'), '-RunRoot', root, '-RunId', r.id], {
          encoding: 'utf8', windowsHide: true, timeout: 60000,
          input: JSON.stringify({ url: 'https://www.youtube.com/watch?v=makoe2e0001', title: r.title, startedAt: r.startedAt, outcome: r.outcome, report: r.report, reason: r.reason }),
        });
        if (done.error || done.status !== 0) throw new Error(`the save script failed: ${String((done.error && done.error.code) || done.stdout || done.stderr).trim().slice(0, 200)}`);
      };
      // Two runs whose record can't be read (cut off half-way; none at all), and a folder that is no run.
      const cut = path.join(root, CUT);
      for (const d of [cut, path.join(root, NONE), path.join(root, 'my notes')]) fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(cut, 'manifest.json'), '{\n  "schemaVersion": 1,\n  "runId": "run-2026');

      const m = await ctx.launch();
      await m.app.evaluate((_electron, o) => {
        const { createRequire } = process.getBuiltinModule('module');
        const h = createRequire(o.main)('./helper-programs.js');
        const real = h.execFile;
        if (o.powershell) {
          const where = h.path;
          h.path = (name) => (name === 'powershell' ? o.powershell : where(name));
        }
        const seen = { used: 0, refused: 0, capped: false };
        globalThis.makoE2eLibrary = seen;
        h.execFile = (cmd, args, opts, cb) => {
          if (!args.some((a) => /video-scout-library\.ps1$/.test(String(a)))) return real(cmd, args, opts, cb);
          const at = args.indexOf('-RunRoot') + 1;
          if (at === 0) { seen.refused += 1; setImmediate(cb, new Error('e2e: no -RunRoot to swap'), Buffer.alloc(0), Buffer.alloc(0)); return undefined; }
          const mine = args.slice();
          mine[at] = o.root;
          seen.used += 1;
          return real(cmd, mine, opts, (err, out, errOut) => {
            if (!(o.planted || seen.capped) || err) return cb(err, out, errOut);
            const answer = JSON.parse(out.toString('utf8'));
            if (o.planted && answer.invalid) answer.invalid = [];
            if (seen.capped) answer.capExceeded = true;
            return cb(err, Buffer.from(JSON.stringify(answer)), errOut);
          });
        };
      }, { main: path.join(__dirname, '..', 'main.js'), root, planted: !!planted, powershell: ctx.isWindows ? '' : powershell() });

      const page = m.page;
      const settled = () => m.waitFor(() => !document.querySelector('#libRefresh').disabled && document.querySelector('#libStatus').textContent !== 'Scanning…', null, 'the scan to end', STEP_MS);
      const text = (sel) => page.locator(sel).textContent();
      const titles = () => page.locator('#libList .lib-row-title').allTextContents();
      const row = (title) => page.locator('#libList .lib-row').filter({ has: page.getByText(title, { exact: true }) });
      const read = async (title) => {
        await row(title).click();
        await m.waitFor((t) => document.querySelector('#libMetaHost .lib-meta-title')?.textContent === t
          && document.querySelector('#libReportStatus').textContent !== 'Loading…', title, `the reader to show ${title}`, STEP_MS);
      };
      const shot = async (name) => {
        if (!ctx.opts.artifactsDir) return;
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        await page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}-${name}.png`), timeout: 10000 });
      };

      await page.click('.tab[data-tab="library"]');
      await m.waitFor(() => /run\(s\)|Scan /.test(document.querySelector('#libStatus').textContent), null, 'the first scan', STEP_MS);
      S.onlyBroken = { list: await text('#libList'), status: await text('#libStatus') };
      await shot('1-only-broken');

      for (const r of Object.values(RUNS)) save(r);
      const refresh = async () => { await page.click('#libRefresh'); await settled(); };
      await refresh();
      S.listed = { titles: await titles(), status: await text('#libStatus') };
      S.logged = await m.log();
      await shot('2-listed');

      if (planted) await page.addStyleTag({ content: '.lib-reader { overflow: hidden } .lib-reader > .lib-report-text { flex: 1; min-height: 0 }' });
      await read(RUNS.old.title);
      await page.fill('.lib-followup-q', 'Which gulls?');
      await page.click('.lib-followup-submit');
      await m.waitFor(() => document.querySelector('.lib-followup-error').textContent !== '', null, 'Ask to answer', STEP_MS);
      // A fresh profile holds no Gemini key, so Ask refuses and nothing is sent.
      S.asked = await text('.lib-followup-error');
      // Clicking may have scrolled the reader; the wheel alone must get from its top to its end.
      await page.evaluate(() => { document.querySelector('#libReader').scrollTop = 0; });
      await page.hover('#libMetaHost');
      await page.mouse.wheel(0, 5000);
      const reader = () => page.evaluate(() => {
        const box = (sel) => document.querySelector(sel).getBoundingClientRect();
        return { reportHeight: Math.round(box('#libReportText').height), reached: box('.lib-followup-error').bottom <= box('#libReader').bottom + 1 };
      });
      for (const end = Date.now() + 3000; Date.now() < end && !(await reader()).reached;) await page.waitForTimeout(150);
      S.reader = await reader();
      await shot('3-reader');

      if (!planted) {
        // Scrolled to the end, the buttons (Copy, Maximize) are still there; the next run opens at its top.
        const headShown = await page.evaluate(() => {
          const b = document.querySelector('#libCopy').getBoundingClientRect();
          return document.querySelector('#libReader').scrollTop > 0 && document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.id === 'libCopy';
        });
        await read(RUNS.fresh.title);
        S.top = [headShown, await page.evaluate(() => { const r = document.querySelector('#libReader'); return { at: r.scrollTop, scrolls: r.scrollHeight > r.clientHeight + 20 }; })];
        await page.locator('#libSearch').pressSequentially('GULLS');
        S.search = await titles();
        await page.fill('#libSearch', '');
        await page.selectOption('#libOutcome', 'error');
        S.onlyFailed = await titles();
        await page.selectOption('#libOutcome', 'all');
        await page.selectOption('#libSort', 'title');
        S.sorted = await titles();
        await page.selectOption('#libSort', 'date-newest');

        await read(RUNS.old.title);
        S.opened = await page.evaluate(() => {
          const el = document.querySelector('#libReportText');
          return { text: el.textContent, title: document.querySelector('#libMetaHost .lib-meta-title').textContent, elements: el.children.length, owned: document.title === 'owned' };
        });
        await shot('4-report');
        const had = await m.app.evaluate(({ clipboard }) => { const t = clipboard.readText(); clipboard.writeText('before the copy'); return t; });
        try {
          await page.click('#libCopy');
          const clip = () => m.app.evaluate(({ clipboard }) => clipboard.readText());
          for (const end = Date.now() + 10000; Date.now() < end && await clip() === 'before the copy';) await page.waitForTimeout(150);
          S.clipboard = await clip();
        } finally {
          await m.app.evaluate(({ clipboard }, t) => clipboard.writeText(t), had);
        }

        await read(RUNS.failed.title);
        S.failed = await text('#libReportStatus');
        const manifest = ctx.readJson(path.join(root, RUNS.old.id, 'manifest.json'));
        fs.rmSync(path.join(root, RUNS.old.id, manifest.reportFile));
        await read(RUNS.old.title);
        S.gone = await text('#libReportStatus');

        // A year of use: copies of a saved run, each with its own ID and an older date.
        const source = path.join(root, RUNS.fresh.id);
        const like = ctx.readJson(path.join(source, 'manifest.json'));
        for (let i = 0; i < MANY; i += 1) {
          const at = new Date(Date.UTC(2026, 0, 1, 8) + i * 86400000 / 2).toISOString();
          const id = `run-${at.slice(0, 10).replace(/-/g, '')}-${at.slice(11, 19).replace(/:/g, '')}-000-${1000 + i}-${String(i).padStart(8, '0')}`;
          fs.mkdirSync(path.join(root, id));
          fs.copyFileSync(path.join(source, like.reportFile), path.join(root, id, like.reportFile));
          ctx.writeJson(path.join(root, id, 'manifest.json'), { ...like, runId: id, startedAt: at, videoTitle: `Clip ${i}` });
        }
        const started = Date.now();
        await refresh();
        S.many = { ms: Date.now() - started, rows: (await titles()).length, status: await text('#libStatus') };
        await read('Clip 0');
        S.many.lastOpened = await text('#libReportText') === RUNS.fresh.report;
        await shot('5-many');
        await m.app.evaluate(() => { globalThis.makoE2eLibrary.capped = true; });
        await refresh();
        S.capped = await text('#libStatus');
        process.stdout.write(`    ${MANY + 3} runs scanned in ${S.many.ms} ms\n`);
      }
      S.root = await m.app.evaluate(() => globalThis.makoE2eLibrary);
      S.pageErrors = m.pageErrors.slice();
      await m.close();
      ctx.check('the steps ran to their end', true);
    },
  };
}

module.exports = { scenario, problems, powershell };
