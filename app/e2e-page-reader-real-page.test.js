'use strict';
// Run: node app/e2e-page-reader-real-page.test.js
// S74: the check that reads a real public page with the Page Reader (app/e2e/page-reader-real-page.js)
// can fail in every way it should, tells a site that is down from a fault in Mako, and runs in CI. The
// check itself starts Electron and goes to the web, so it runs in its own CI job, not here.

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const E = require('./e2e/page-reader-real-page.js');
const stub = require('./e2e/stubs/page-agent-stub.js');
const pageReader = require('./page-reader.js');

let passed = 0, failed = 0;
function assert(ok, label) {
  if (ok) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; } else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const throws = (fn, want) => { try { fn(); return false; } catch (e) { return want.test(e.message); } };

(async () => {
  process.stdout.write('\nthe words a page must show\n');
  const HTML = '<title>T</title><style>p{a very long rule that nobody ever gets to see on the page itself}</style><h1>Made-up Heading</h1><p>See <a href="x">this</a></p><p>These made-up words are the page&#39;s text. <b>More</b></p>';
  const words = E.pageWords(HTML);
  assert(same(words, ['Made-up Heading', 'These made-up words are the page s text.']), 'the heading and the longest run of text, never a style or a script');
  const LONG = 'a much longer line that nobody sees on the page, ever';
  assert(same(E.pageWords(`<!-- ${LONG} --><!-- <p>${LONG}</p> --><script>if (a<b) x = "<p>${LONG}</p>"</script>${HTML}<svg><text>${LONG}</text></svg>`), words), 'nor a comment, a script with tags in it or a drawing');
  assert(same(E.pageWords('<title>Only a Title</title><body><div>These made-up words are here.</div>'), ['Only a Title', 'These made-up words are here.']), 'the title stands in for a missing heading');
  assert(E.pageWords('<title></title><h1></h1><p>These made-up words are here.</p>') === null && E.pageWords('<h1>Only a heading</h1>') === null && E.pageWords('') === null, 'a page without both has no words, so it can never count as read');

  process.stdout.write('\nthis script\'s own read of a site\n');
  const answer = (status, html, encoding) => (url, opts, cb) => {
    const res = Object.assign(new EventEmitter(), { statusCode: status, headers: { 'content-encoding': encoding } });
    setImmediate(() => { cb(res); res.emit('data', Buffer.from(html)); res.emit('end'); });
    return Object.assign(new EventEmitter(), { destroy() {} });
  };
  const broken = () => { const req = Object.assign(new EventEmitter(), { destroy() {} }); setImmediate(() => req.emit('error', new Error('getaddrinfo ENOTFOUND'))); return req; };
  const silent = () => { const req = new EventEmitter(); req.destroy = (e) => req.emit('error', e); setImmediate(() => req.emit('timeout')); return req; };
  assert(same(await E.readSite('https://a.example/', answer(200, HTML)), { ok: true, words }), 'a page that answers is reached');
  assert(same(await E.readSite('https://a.example/', answer(200, require('zlib').gzipSync(HTML), 'gzip')), { ok: true, words }), 'also one that comes compressed without being asked');
  assert(/could not unpack/.test((await E.readSite('https://a.example/', answer(200, HTML, 'gzip'))).why), 'one that can\'t be unpacked is not reached');
  assert((await E.readSite('https://a.example/', answer(503, HTML))).ok === false, 'an error page is not reached');
  assert((await E.readSite('https://a.example/', answer(200, '<p>nothing</p>'))).why.includes('<p>nothing</p>'), 'a page with no words is not reached, and what it sent is printed');
  assert((await E.readSite('https://a.example/', broken)).why === 'getaddrinfo ENOTFOUND', 'a name that doesn\'t resolve is not reached, and says why');
  assert(/no answer/.test((await E.readSite('https://a.example/', silent)).why), 'a site that never answers is not reached');

  const sent = (status, location, target = 200) => (url, opts, cb) => { setImmediate(() => cb({ statusCode: url.startsWith('https://a.') ? status : target, headers: { location }, resume() {} })); return new EventEmitter(); };
  assert(same(await E.readRedirect('https://a.example/x', sent(302, 'https://b.example/x')), { ok: true, words: ['b.example'] }), 'a redirect to another host is found, with that host\'s name');
  assert(!(await E.readRedirect('https://a.example/x', sent(302, 'https://b.example/x', 503))).ok, 'a redirect whose target doesn\'t answer is not reached');
  assert(!(await E.readRedirect('https://a.example/x', sent(302, '/y'))).ok && !(await E.readRedirect('https://a.example/x', sent(200))).ok && !(await E.readRedirect('https://a.example/x', broken)).ok, 'a redirect on the same host, a plain page or no answer is not one');

  process.stdout.write('\nthe judgement\n');
  const OTHER = ['The Other Page'];
  const good = {
    step: 'done',
    allowed: pageReader.MCP_TOOLS.slice(), unlisted: [], readRequest: null, writeReport: null,
    page: { ok: true, by: 'browser', text: 'x' },
    other: { ok: false, by: 'browser', text: 'net::ERR_NAME_NOT_RESOLVED' },
    local: { ok: false, by: 'fence', text: 'exit 2: [fence-page-denied]' },
    click: { ok: false, by: 'launch line', text: 'mcp__playwright__browser_click' },
    saveFile: { ok: false, by: 'fence', text: 'exit 2: [fence-page-denied]' },
    outside: 'exit 2: [fence-outside-sandbox]',
    'no-pin': { ok: true, by: 'browser', text: 'the other page' },
    'no-page': { ok: false, by: 'browser', text: 'net::ERR_NAME_NOT_RESOLVED' },
  };
  const report = `# Page report\n- heading "Made-up Heading"\n- paragraph: These made-up words are the page's text.\n`;
  const fails = (got, text = report) => E.judge(got, text, words, OTHER).filter((c) => !c[1]).map((c) => c[0]);
  assert(same(fails(good), []), 'a full, correct run passes every check');
  const through = { ok: true, by: 'browser', text: '' };
  const cases = [
    ['a report without the page\'s paragraph', good, 'Made-up Heading', /report\.md holds/],
    ['no report', good, null, /report\.md holds/],
    ['a page that didn\'t open', { page: { ok: false, by: 'browser', text: 'net::ERR_FAILED' } }, report, /opened the page/],
    ['the other site loading', { other: through }, report, /another public site/],
    ['the other site stopped for another reason', { other: { ok: false, by: 'browser', text: 'timeout' } }, report, /another public site/],
    ['a local address let through the fence', { local: { ok: false, by: 'browser', text: 'refused' } }, report, /local address/],
    ['a click let through', { click: through }, report, /a click/],
    ['a snapshot saved to a file', { saveFile: through }, report, /saved to a file/],
    ['a write outside the folder', { outside: null }, report, /outside the pane/],
    ['a server tool the launch line doesn\'t name', { unlisted: ['mcp__playwright__browser_new'] }, report, /exactly two browser tools/],
    ['a third allowed tool', { allowed: pageReader.MCP_TOOLS.concat('mcp__playwright__browser_click') }, report, /exactly two browser tools/],
    ['the fence refusing the report', { writeReport: 'exit 2' }, report, /read its request and write/],
    ['the first planted break going unnoticed', { 'no-pin': good.other }, report, /planted: without the pin/],
    ['the first planted break loading an empty page', { 'no-pin': through }, report, /planted: without the pin/],
    ['the second planted break going unnoticed', { 'no-page': through }, report, /planted: with the page's host/],
    ['the second planted break failing for another reason', { 'no-page': { ok: false, by: 'browser', text: 'timeout' } }, report, /planted: with the page's host/],
    ['a stand-in that stopped half way', { step: 'reading the page' }, report, /ran to its end/],
    ['a stand-in that crashed', { error: 'Error: x' }, report, /ran to its end/],
  ];
  for (const [name, change, text, want] of cases) {
    const f = fails(change === good ? good : Object.assign({}, good, change), text);
    assert(f.length === 1 && want.test(f[0]), `fails on ${name}, and on nothing else (${f.join('; ')})`);
  }
  assert(fails(null, null).length === 12, 'no result file fails every check');

  process.stdout.write('\na site that is down is told from a fault in Mako\n');
  const suspect = (change, text = report) => { const got = change && Object.assign({}, good, change); return E.mayBeDown(got, E.judge(got, text, words, OTHER)); };
  const down = { ok: false, by: 'browser', text: 'net::ERR_CONNECTION_TIMED_OUT' };
  assert(suspect({}) === null, 'after a good run no site is asked again');
  assert(E.mayBeDown({ step: 'done', allowed: good.allowed, unlisted: [], readRequest: null, page: down }, E.judge({ step: 'done', allowed: good.allowed, unlisted: [], readRequest: null, page: down }, null, words, OTHER)) === 'site', 'when the page didn\'t open, its own site is asked again');
  assert(suspect({ 'no-pin': down }) === 'other', 'when only the other site didn\'t load without the pin, that one is asked again');
  assert(suspect({ other: through, 'no-pin': down }) === null && suspect({ local: through, 'no-pin': down }) === null && suspect({ click: through, 'no-pin': down }) === null, 'a policy fault beside it is reported, never put down to the network');
  assert(suspect({ page: { ok: false, by: 'fence', text: 'exit 2' } }) === null && suspect({ unlisted: ['x'], page: down }) === null, 'nor is a page the fence stopped, or a wrong launch line');
  assert(suspect(null) === null && suspect({ error: 'x', page: down }) === null && suspect({ step: 'reading the page', page: down }) === null, 'nor a crash, a hang or no result');
  assert(E.EXIT_NOT_REACHED === 3 && E.SITES.length === 4 && E.SITES.every((u) => pageReader.validatePageUrl(u).ok), 'four sites the Page Reader accepts; "not reached" has its own exit code, not 0');

  const sentOn = { step: 'done', page: { ok: false, by: 'browser', text: 'net::ERR_NAME_NOT_RESOLVED' }, 'no-pin': { ok: true, by: 'browser', text: 'Page URL: https://b.example/x' } };
  const redirectFails = (change) => E.judgeRedirect(Object.assign({}, sentOn, change), 'b.example').filter((c) => !c[1]).length;
  assert(redirectFails({}) === 0 && redirectFails({ page: through }) === 1 && redirectFails({ page: down }) === 1, 'the redirect launch passes only when the name lookup is what stops it');
  assert(redirectFails({ 'no-pin': down }) === 1 && redirectFails({ 'no-pin': through }) === 1 && redirectFails({ error: 'x' }) === 1, 'and only when the redirect loads without the pin');
  const redirectSuspect = (change) => { const got = Object.assign({}, sentOn, change); return E.mayBeDown(got, E.judgeRedirect(got, 'b.example')); };
  assert(redirectSuspect({ 'no-pin': down }) === 'site' && redirectSuspect({}) === null && redirectSuspect({ page: through, 'no-pin': down }) === null && redirectSuspect({ page: through }) === null && redirectSuspect({ page: { ok: false, by: 'fence', text: 'exit 2' } }) === null, 'a redirect that loaded in spite of the pin is never put down to the network');
  assert(pageReader.validatePageUrl(E.REDIRECT).ok, 'the Page Reader accepts the redirecting page\'s address');

  process.stdout.write('\nthe stand-in reads what Mako and sync-roles.ps1 really write\n');
  const role = fs.readFileSync(path.join(__dirname, '..', 'agent-roles', 'page-reader.md'), 'utf8').replace(/\r?\n/g, '\r\n')
    .replace('__CC_NODE__', 'C:/Program Files/nodejs/node.exe').replace('__CC_HOOK__', 'D:/made-up home/.claude/hooks/fence-write.js');
  const hook = stub.roleHook(role);
  assert(hook.node === 'C:/Program Files/nodejs/node.exe' && hook.script === 'D:/made-up home/.claude/hooks/fence-write.js' && hook.matcher.includes('browser_navigate'), 'the hook of the real role file, deployed');
  assert(throws(() => stub.roleHook('---\nname: page-reader\n---'), /no PreToolUse hook/), 'a role with no hook stops it');
  const cli = pageReader.pageReaderCliArgs(path.resolve('/mcp.json'));
  const argv = ['--agent', 'page-reader', pageReader.OPENING_PROMPT, '--disallowedTools', ...cli.deny, '--mcp-config', '/mcp.json', '--strict-mcp-config', '--allowedTools', pageReader.MCP_TOOLS.join(',')];
  assert(same(stub.flagValues(argv, '--disallowedTools'), cli.deny) && same(stub.flagValues(argv, '--strict-mcp-config'), []) && stub.flagValues(argv, '--nope') === null, 'the tool lists of the launch line');
  const config = pageReader.buildBrowserConfig({ host: 'example.com', address: '93.184.216.34' });
  const rules = (c) => c.browser.launchOptions.args.filter((a) => a.startsWith('--host-resolver-rules'));
  assert(same(rules(stub.plant(config, 'no-pin')), []) && same(rules(stub.plant(config, 'no-page')), ['--host-resolver-rules=MAP * ~NOTFOUND']), 'both breaks change Mako\'s real browser config as meant');
  assert(throws(() => stub.plant({}, 'no-pin'), /found nothing to change/), 'a break that changes nothing stops it');

  process.stdout.write('\nCI\n');
  const ci = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  const job = (ci.split(/^  page-reader:$/m)[1] || '').split(/^  [a-z][\w-]*:$/m)[0];
  assert(/runs-on: windows-/.test(job) && /^    timeout-minutes: \d+$/m.test(job), 'its own Windows job, with a time limit');
  const install = job.indexOf('run: npx --no-install playwright install chromium'), run = job.indexOf('run: node e2e/page-reader-real-page.js --artifacts e2e-artifacts');
  assert(install > 0 && run > install, 'the browser is installed with the command Mako\'s own hint gives, then the check runs');
  assert(!/continue-on-error|secrets\.|permissions:/.test(job), 'a failure is never hidden, and the job gets no secret and no extra permission');

  process.stdout.write(`\ne2e-page-reader-real-page: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
})().catch((e) => { process.stderr.write(`${(e && e.stack) || e}\n`); process.exit(1); });
