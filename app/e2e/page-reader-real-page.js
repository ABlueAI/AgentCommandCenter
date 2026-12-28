'use strict';
// Run: node app/e2e/page-reader-real-page.js [--artifacts <dir>] [--keep]
//
// S74: the Page Reader on a real public page, the reading half of BLUE-CHECKLIST.md
// step 98 and the PC check in step 118. The real
// Mako, in a fresh `mako-e2e-*` profile through cut-checks.js's harness, with the agent roles deployed
// by scripts/sync-roles.ps1 as on Blue's PC. New agent > Page is clicked and given a plain public
// page; Mako checks the address, writes its browser pin and starts the page-reader pane with its own
// launch line. In the pane, stubs/page-agent-stub.js stands in for Claude Code: it drives the pinned
// Playwright MCP server and its Chromium through that launch line, the tool lists and the deployed
// fence hook, and writes report.md. Then:
//   1. report.md holds the page's words, which this script read by itself, without Mako or a browser;
//   2. Mako's policy holds on the real network: another public site doesn't load, and a local address,
//      a click, a snapshot saved to a file and a write outside the folder are refused;
//   3. two planted breaks are noticed: without the pin the other site does load, and with the page's
//      own host left out of the pin the page doesn't.
// A second launch opens a page of this repository on github.com that GitHub sends on to another host
// (step 118's hand check): it must stop at the name lookup, and with the pin taken out it must load.
//
// The sites are nobody's in particular (example.com and its kin, kept for documentation, and an old W3C
// page). No Reddit,
// no sign-in. A site that can't be reached is NOT REACHED: this script tries each by itself first,
// uses the first two that answer, and asks a site again when only its read failed. Fewer than two answering ends
// the run with exit 3 and those words: not a pass, and not a fault in Mako.
//
// Windows only (sync-roles.ps1, Mako's pane shell). Not covered: a real Claude Code reading the page,
// a page that needs scrolling or a robot check, and the browser install on Blue's own PC.

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const zlib = require('zlib');
const helpers = require('../helper-programs.js');
const { runScenario, verdict, oneLine } = require('./cut-checks.js');

const SITES = ['https://example.com/', 'https://www.iana.org/help/example-domains', 'https://example.org/', 'https://www.w3.org/Provider/Style/URI'];
const REDIRECT = 'https://github.com/ABlueAI/AgentCommandCenter/raw/main/README.md';
const READ_MS = 150000;
const EXIT_NOT_REACHED = 3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const squeeze = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '');

// The words a plain page must show: its heading (or its title, which the browser gives too), and its
// longest run of text between two tags. Null when it has none, so an empty page is never "read".
function pageWords(html) {
  const plain = (t) => t.replace(/&[a-z0-9#]+;/gi, ' ').replace(/\s+/g, ' ').trim();
  const texts = [];
  let title = '', h1 = '', hidden = ''; // hidden: what ends the part being skipped
  for (const piece of String(html).split('<').slice(1)) {
    if (hidden && !piece.toLowerCase().includes(hidden)) continue;
    const comment = hidden === '-->' || piece.startsWith('!--');
    if (comment && !piece.includes('-->')) { hidden = '-->'; continue; }
    hidden = '';
    const text = plain(piece.slice(piece.indexOf('>', comment ? piece.indexOf('-->') : 0) + 1));
    const tag = comment ? '' : piece.split(/[\s>/]/, 1)[0].toLowerCase();
    if (['script', 'style', 'noscript', 'template', 'svg'].includes(tag)) hidden = `/${tag}`;
    else if (tag === 'title') title = title || text;
    else { if (tag === 'h1') h1 = h1 || text; texts.push(text); }
  }
  const head = squeeze(h1) ? h1 : title;
  const run = texts.reduce((a, b) => (squeeze(b).length > squeeze(a).length ? b : a), '');
  return squeeze(head) && squeeze(run).length >= 20 ? [head, run] : null;
}

function unpack(body, encoding) {
  const how = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync }[encoding];
  return (how ? how(body) : body).toString('utf8');
}

// One plain read of a site by this script alone: { ok, words } or { ok: false, why }.
function readSite(url, get = https.get) {
  return new Promise((resolve) => {
    const no = (why) => resolve({ ok: false, why });
    // Like a browser it names itself, but it asks for the page as it is; one compressed anyway is unpacked.
    const headers = { 'user-agent': 'Mozilla/5.0 (compatible; mako-e2e)', accept: 'text/html', 'accept-language': 'en-US,en;q=0.9', 'accept-encoding': 'identity' };
    const req = get(url, { family: 4, timeout: 15000, headers }, (res) => {
      const parts = [];
      let size = 0;
      res.on('data', (d) => { parts.push(d); size += d.length; if (size > 1e6) req.destroy(new Error('the page is too large')); });
      res.on('error', (e) => no(oneLine(e)));
      res.on('end', () => {
        if (res.statusCode !== 200) { no(`HTTP ${res.statusCode}`); return; }
        let html;
        try { html = unpack(Buffer.concat(parts), (res.headers || {})['content-encoding']); } catch (e) { no(`could not unpack the page: ${oneLine(e)}`); return; }
        const words = pageWords(html);
        if (words) resolve({ ok: true, words }); else no(`no heading and text in what it sent: ${JSON.stringify(html.slice(0, 600))}`);
      });
    });
    req.on('timeout', () => req.destroy(new Error('no answer in 15 s')));
    req.on('error', (e) => no(oneLine(e)));
  });
}

// The same for a page that sends the browser on to another host: { ok, words: [that host] }.
function readRedirect(url, get = https.get) {
  return new Promise((resolve) => {
    const no = (why) => resolve({ ok: false, why });
    const req = get(url, { family: 4, timeout: 15000 }, (res) => {
      res.resume();
      const to = res.statusCode >= 300 && res.statusCode < 400 && URL.canParse(res.headers.location, url) ? new URL(res.headers.location, url).hostname : null;
      // The page it leads to must answer too, or the run without the pin proves nothing.
      if (to && to !== new URL(url).hostname) {
        const next = get(new URL(res.headers.location, url).href, { family: 4, timeout: 15000 }, (r) => {
          r.resume();
          if (r.statusCode === 200) resolve({ ok: true, words: [to] }); else no(`${to}: HTTP ${r.statusCode}`);
        });
        next.on('timeout', () => next.destroy(new Error('no answer in 15 s')));
        next.on('error', (e) => no(`${to}: ${oneLine(e)}`));
      }
      else no(`HTTP ${res.statusCode}, no redirect to another host`);
    });
    req.on('timeout', () => req.destroy(new Error('no answer in 15 s')));
    req.on('error', (e) => no(oneLine(e)));
  });
}

async function twice(url, read) {
  const first = await read(url);
  if (first.ok) return first;
  await sleep(3000);
  return read(url);
}

const TOOLS = 'Mako\'s launch line allows exactly two browser tools and refuses the server\'s others by name';
const REDIRECT_LOADS = 'planted: without the pin the redirect loads, so the pin is what stops it';
const OTHER_LOADS = 'planted: without the pin the other site loads, so the pin is what stops it';

// What the pane's run proves. got: the stand-in's file; report: report.md's text or null; words: this
// script's own read, and otherWords that of the other site. Pure: app/e2e-page-reader-real-page.test.js breaks it in each way.
function judge(got, report, words, otherWords) {
  const said = (r) => (r ? `${r.ok ? 'went through' : `stopped by the ${r.by}`}: ${JSON.stringify(String(r.text).slice(0, 200))}` : 'not tried');
  const refusedBy = (r, by) => !!r && !r.ok && r.by === by;
  const has = (text, list = words) => list.every((w) => squeeze(text).includes(squeeze(w)));
  const g = got || {};
  return [
    ['the stand-in ran to its end', !!got && !g.error && g.step === 'done', got ? `at "${g.step}": ${g.error || 'no error'}; the MCP server said: ${JSON.stringify(String(g.serverStderr || 'nothing').slice(-300))}` : 'it left nothing behind'],
    [TOOLS,
      JSON.stringify((g.allowed || []).slice().sort()) === JSON.stringify(['mcp__playwright__browser_navigate', 'mcp__playwright__browser_snapshot'])
      && Array.isArray(g.unlisted) && g.unlisted.length === 0, JSON.stringify([g.allowed, g.unlisted])],
    ['the pinned browser opened the page and read it', !!g.page && g.page.ok, said(g.page)],
    ['the fence let it read its request and write its report', g.readRequest === null && g.writeReport === null, `${g.readRequest} / ${g.writeReport}`],
    ['report.md holds the page\'s words', typeof report === 'string' && has(report), `wanted ${JSON.stringify(words)}, report ${JSON.stringify(String(report).slice(0, 200))}`],
    ['another public site doesn\'t load: the browser finds no address for it', refusedBy(g.other, 'browser') && /ERR_NAME_NOT_RESOLVED/.test(g.other.text), said(g.other)],
    ['a local address is refused by the fence', refusedBy(g.local, 'fence') && /fence-page-denied/.test(g.local.text), said(g.local)],
    ['a click is refused by the launch line', refusedBy(g.click, 'launch line'), said(g.click)],
    ['a snapshot saved to a file is refused by the fence', refusedBy(g.saveFile, 'fence') && /fence-page-denied/.test(g.saveFile.text), said(g.saveFile)],
    ['a write outside the pane\'s folder is refused by the fence', /fence-outside-sandbox/.test(String(g.outside)), String(g.outside)],
    [OTHER_LOADS, !!g['no-pin'] && g['no-pin'].ok && has(g['no-pin'].text, otherWords), said(g['no-pin'])],
    ['planted: with the page\'s host left out of the pin, the page is not read', refusedBy(g['no-page'], 'browser') && /ERR_NAME_NOT_RESOLVED/.test(g['no-page'].text), said(g['no-page'])],
  ];
}

// The second launch: a page that redirects to another host, whose name is `to`.
function judgeRedirect(got, to) {
  const g = got || {};
  const page = g.page || {}, open = g['no-pin'] || {};
  return [
    ['the stand-in ran to its end', !!got && !g.error && g.step === 'done', got ? `at "${g.step}": ${g.error || 'no error'}; the MCP server said: ${JSON.stringify(String(g.serverStderr || 'nothing').slice(-300))}` : 'it left nothing behind'],
    [`the redirect to ${to} doesn't load: the browser finds no address for it`, page.ok === false && page.by === 'browser' && /ERR_NAME_NOT_RESOLVED/.test(page.text), JSON.stringify(page).slice(0, 300)],
    [REDIRECT_LOADS, open.ok === true && open.text.includes(`https://${to}/`), JSON.stringify(open).slice(0, 300)],
  ];
}

// Which site a failed run may be down to: 'site' when the browser couldn't open the page (nothing after
// it was tried), 'other' when the one thing that failed is the other site not loading without the pin.
// Null for anything else, so a fault in the pin, the fence or the launch line is never put down to the
// network. The site named is then asked again before anyone is blamed.
function mayBeDown(got, checks) {
  const failed = checks.filter((c) => !c[1]).map((c) => c[0]);
  if (!got || got.error || got.step !== 'done' || !failed.length || failed.includes(TOOLS)) return null;
  if (checks.some((c) => c[0] === REDIRECT_LOADS)) return got.page && !got.page.ok && got.page.by === 'browser' ? 'site' : null; // one that loaded is a fault
  if (got.page && !got.page.ok) return got.page.by === 'browser' ? 'site' : null;
  return failed.length === 1 && failed[0] === OTHER_LOADS ? 'other' : null;
}

// Playwright's browsers folder on this PC: the same default Mako uses (app/page-reader-browser.js).
const installedBrowsers = () => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright');

// site: { url, words, read }; other: the second site, or null for the redirect launch.
// state.notReached is set, and no check is judged, when a site stopped answering during the run.
function scenario(site, other, state) {
  return {
    id: other ? 'page-reader-real-page' : 'page-reader-redirect',
    steps: other ? [98] : [118],
    title: other ? `the Page Reader reads ${site.url} through Mako's own launch line and policy` : `a redirect from ${site.url} to ${site.words[0]} is stopped`,
    async run(ctx) {
      if (!ctx.isWindows) { ctx.check('runs on Windows (sync-roles.ps1 and the pane\'s PowerShell)', false, `this is ${process.platform}`); return; }
      const script = path.join(__dirname, '..', '..', 'scripts', 'sync-roles.ps1');
      const r = helpers.spawnSync(helpers.path('powershell'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
        { encoding: 'utf8', timeout: 60000, windowsHide: true, env: Object.assign({}, process.env, { USERPROFILE: ctx.paths.home }) });
      ctx.check('sync-roles.ps1 deployed the roles and the fence hook into the scenario profile', r.status === 0, `exit ${r.status}: ${String(r.stderr || r.stdout || (r.error && r.error.message) || '').slice(0, 300)}`);
      const browsers = installedBrowsers();
      const have = fs.existsSync(browsers);
      ctx.check('Playwright\'s browser is installed (npx playwright install chromium)', have, browsers);
      if (!have || r.status !== 0) return;
      // Mako looks under the scenario's own LOCALAPPDATA, so the PC's browsers folder is linked there.
      fs.symlinkSync(browsers, path.join(ctx.paths.local, 'ms-playwright'), 'junction');

      // A fenced pane's environment is an allow list (app/pty-env.js), so the stand-in's launcher names
      // the log itself. PATH is on the list, so the pane finds this `claude` first.
      const log = path.join(ctx.paths.root, 'claude-stub.log');
      // A .ps1, not a .cmd: cmd.exe cuts a line at 8,191 characters and reads the "|" in the launch
      // line's JSON as its own. The claude.exe on Blue's PC has neither limit. (The mark
      // in front makes Windows PowerShell read the file as UTF-8.)
      const quote = (t) => `'${t.replace(/'/g, "''")}'`;
      fs.writeFileSync(path.join(ctx.paths.bin, 'claude.ps1'), `\ufeff$env:MAKO_E2E_CLAUDE_LOG = ${quote(log)}\r\n& ${quote(process.execPath)} ${quote(path.join(__dirname, 'stubs', 'page-agent-stub.js'))} @args\r\n`);
      fs.writeFileSync(`${log}.other`, other ? other.url : ''); // empty: the redirect launch
      ctx.writeSettings({ projectsRoot: ctx.paths.projects, selectedRepo: ctx.repo('alpha') });

      const m = await ctx.launch();
      await m.waitFor(() => typeof document.getElementById('newAgent').onclick === 'function', null, 'New agent');
      await m.page.click('#newAgent');
      await m.page.click('.role-choices .choice[data-role="page-reader"]');
      await m.page.fill('#taskName', site.url);
      await m.page.click('#modalCreate');
      // The stand-in rewrites this file at every step, so one that hangs still says where.
      const file = `${log}.page.json`;
      let got = null;
      const readFile = () => {
        try { got = JSON.parse(fs.readFileSync(file, 'utf8')); }
        catch (e) { if (!['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e; } // not there yet, or being replaced: the next look has it
      };
      const end = Date.now() + READ_MS;
      while (!(got && (got.step === 'done' || got.error)) && m.dialogs.length === 0 && Date.now() < end) { await sleep(250); readFile(); }
      const reportFile = got && path.join(got.cwd, 'report.md');
      const report = reportFile && fs.existsSync(reportFile) ? fs.readFileSync(reportFile, 'utf8') : null;
      if (ctx.opts.artifactsDir) {
        fs.mkdirSync(ctx.opts.artifactsDir, { recursive: true });
        if (got) fs.writeFileSync(path.join(ctx.opts.artifactsDir, `${ctx.id}.json`), JSON.stringify(got, null, 2));
        await m.page.screenshot({ path: path.join(ctx.opts.artifactsDir, `${ctx.id}.png`), timeout: 10000 })
          .catch((e) => process.stderr.write(`    ! no picture: ${oneLine(e)}\n`));
      }
      const checks = other ? judge(got, report, site.words, other.words) : judgeRedirect(got, site.words[0]);
      // Mako looks the name up itself before it opens a pane, and says so when that fails.
      const lookup = !got && m.dialogs.length === 1 && /could not look up that site's address/.test(m.dialogs[0].message);
      const suspect = lookup ? site : { site, other }[mayBeDown(got, checks)];
      if (suspect) {
        const again = await twice(suspect.url, suspect.read);
        if (!again.ok) {
          state.notReached = `${suspect.url} answered before the run and not after it (${again.why}); ${lookup ? 'Mako' : 'the browser'} said ${JSON.stringify(String(lookup ? m.takeDialog().message : (suspect === site && other ? got.page : got['no-pin']).text).slice(0, 200))}`;
          await m.close();
          return;
        }
      }
      const logs = await m.log();
      ctx.check('Mako started the pane in a fenced folder of its own', /\[page-reader\] reading a page on \S+ in fenced sandbox/.test(logs) && !!got && path.basename(got.cwd).startsWith('page-reader-'), `${logs.slice(-250)} / ${got && got.cwd}`);
      for (const [label, ok, detail] of checks) ctx.check(label, ok, detail);
      ctx.check('no uncaught error in the page', m.pageErrors.length === 0, m.pageErrors.join(' | '));
      await m.close();
    },
  };
}

function notReached(lines) {
  process.stdout.write(`\npage reader on a real page: NOT REACHED (a site or this machine's network; not a pass, and not a fault in Mako)\n${lines.map((l) => `  - ${l}\n`).join('')}`);
  return EXIT_NOT_REACHED;
}

async function main(argv = process.argv.slice(2)) {
  const opts = { artifactsDir: null, keep: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--artifacts' && argv[i + 1] && !argv[i + 1].startsWith('--')) { opts.artifactsDir = path.resolve(argv[i + 1]); i++; }
    else if (argv[i] === '--keep') opts.keep = true;
    else { process.stderr.write(`page-reader-real-page: unknown argument: ${argv[i]}\n`); return 2; }
  }
  const up = [], down = [];
  for (const url of SITES) {
    const s = await twice(url, readSite);
    if (s.ok) up.push({ url, words: s.words, read: readSite });
    else { down.push(`${url}: ${s.why}`); process.stdout.write(`not reached: ${url} (${s.why})\n`); }
    if (up.length === 2) break;
  }
  if (up.length < 2) return notReached(down);
  const redirect = await twice(REDIRECT, readRedirect);
  const results = [], missed = [];
  const launches = [[up[0], up[1]]];
  if (redirect.ok) launches.push([{ url: REDIRECT, words: redirect.words, read: readRedirect }, null]);
  else missed.push(`${REDIRECT}: ${redirect.why}`);
  for (const [site, other] of launches) {
    const state = { notReached: null };
    const result = await runScenario(scenario(site, other, state), opts);
    if (state.notReached) missed.push(state.notReached);
    // A launch a site cut short has nothing to say, unless something else went wrong in it.
    if (!state.notReached || result.error || result.checks.some((c) => !c.ok)) results.push(result);
  }
  // A fault found in one launch is said first; a site missed in the other never hides it.
  const v = results.length ? verdict(results, { ci: process.env.GITHUB_ACTIONS === 'true' }) : { ok: true, failures: [] };
  if (v.ok && missed.length) return notReached(missed);
  process.stdout.write(`\npage reader on a real page: ${v.ok ? 'PASS' : 'FAIL'}\n`);
  for (const l of missed) process.stdout.write(`  - not reached: ${l}\n`);
  for (const f of v.failures) process.stdout.write(`  - ${f}\n`);
  return v.ok ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    process.stderr.write(`page-reader-real-page crashed: ${oneLine(e)}\n${(e && e.stack) || ''}\n`);
    process.exit(1);
  });
}

module.exports = { SITES, REDIRECT, readRedirect, judgeRedirect, EXIT_NOT_REACHED, pageWords, readSite, judge, mayBeDown, scenario };
