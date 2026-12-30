'use strict';
// TEMPORARY (issue #1229): records what a real Gemini pane receives and shows. Removed before review.
const path = require('path'); const fs = require('fs'); const os = require('os'); const zlib = require('zlib');
const { runScenario } = require('./cut-checks.js');
const { startService, geminiEnv, ANSWER, INSTALL, SETTINGS } = require('./real-gemini-pane.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const build = Number(os.release().split('.')[2]) || 0;

const variant = (name, windowsPty) => ({
  id: `probe-${name}`, steps: [], rows: ['S74'], title: name,
  async run(ctx) {
    const service = await startService();
    const before = { ...process.env };
    try {
      const env = geminiEnv(before, service, path.join(INSTALL, 'node_modules', '.bin'), ctx.paths.home);
      ctx.writeJson(path.join(ctx.paths.home, '.gemini', 'settings.json'), SETTINGS);
      for (const k of Object.keys(process.env)) delete process.env[k];
      Object.assign(process.env, env);
      if (!ctx.isWindows) {
        const shim = path.join(ctx.paths.bin, 'powershell.exe');
        fs.writeFileSync(shim, '#!/bin/sh\nfor last; do :; done\nexec sh -c "$last"\n'); fs.chmodSync(shim, 0o755);
      }
      const main = ctx.repo('alpha');
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: main, authority: 'medium' });
      ctx.agentWorktree(main, 'real-task');
      const m = await ctx.launch();
      await m.page.evaluate((wp) => {
        const T = window.Terminal; window.probeLog = [];
        const t0 = Date.now();
        window.Terminal = class extends T {
          constructor(o) {
            super(wp ? { ...o, windowsPty: wp } : o);
            window.probeLog.push([0, 'start', this.cols, this.rows]);
            this.onResize(({ cols, rows }) => window.probeLog.push([Date.now() - t0, 'resize', cols, rows]));
          }
          write(d, cb) { window.probeLog.push([Date.now() - t0, 'data', d]); return super.write(d, cb); }
        };
      }, windowsPty);
      await m.page.click('.tab[data-tab="agents"]');
      await m.page.click('#agentGrid [data-act="gemini"]');
      const state = () => m.page.evaluate(() => {
        const t = [...terms.values()][0].term; const b = t.buffer.active; // eslint-disable-line no-undef
        return { cols: t.cols, rows: t.rows, baseY: b.baseY, viewportY: b.viewportY, cursorY: b.cursorY, length: b.length, all: Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)) };
      });
      const print = (label, s) => {
        const view = s.all.slice(s.viewportY, s.viewportY + s.rows).join('\n');
        process.stdout.write(`== ${name}: ${label}: ${s.cols}x${s.rows} baseY=${s.baseY} viewportY=${s.viewportY} cursorY=${s.cursorY} length=${s.length}; answer in view: ${view.includes(ANSWER)}\n`);
        s.all.forEach((l, i) => process.stdout.write(`   ${i === s.viewportY ? 'V' : i === s.baseY ? 'B' : ' '}${String(i).padStart(3)}| ${l}\n`));
      };
      for (const end = Date.now() + 45000; Date.now() < end;) { if ((await state()).all.join('\n').includes('Type your message')) break; await sleep(300); }
      await sleep(3000);
      print('waiting', await state());
      await m.page.locator('.term-pane .xterm-screen').last().click();
      for (let i = 1; i <= 3; i++) {
        await m.page.keyboard.type(`made-up question ${i}`, { delay: 15 });
        await sleep(700);
        await m.page.keyboard.press('Enter');
        for (const end = Date.now() + 20000; service.turns.length < i && Date.now() < end;) await sleep(200);
        await sleep(3500);
        print(`after answer ${i} (${service.turns.length} sent)`, await state());
      }
      const size = (h) => m.app.evaluate(({ BrowserWindow }, d) => { const w = BrowserWindow.getAllWindows()[0]; const [x, y] = w.getSize(); w.setSize(x, y + d); }, h);
      await size(-120); await sleep(2000); print('window 120 px lower', await state());
      await size(120); await sleep(2000); print('window as before', await state());
      const log = await m.page.evaluate(() => window.probeLog);
      const packed = zlib.gzipSync(JSON.stringify(log), { level: 9 }).toString('base64');
      for (let i = 0; i < packed.length; i += 3000) process.stdout.write(`PACK-${name} ${packed.slice(i, i + 3000)}\n`);
    } finally {
      await ctx.closeAll();
      for (const k of Object.keys(process.env)) delete process.env[k];
      Object.assign(process.env, before);
      await service.stop();
    }
  },
});
(async () => {
  process.stdout.write(`${os.release()} build ${build}\n`);
  for (const [n, w] of [['plain', null], ['conpty', { backend: 'conpty', buildNumber: build }]]) if (n === process.argv[2]) await runScenario(variant(n, w), { artifactsDir: null, keep: false });
  process.exit(0);
})();
