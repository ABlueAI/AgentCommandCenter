'use strict';
// Run: node app/renderer/agent-token-view.test.js
// S31 item 4: the token banner shows why a save was refused, and the renderer keeps the input then.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { saveResultMessage, createStatusCheck } = require('./agent-token-view');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write(`  ✓ ${label}\n`); passed++; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed++; }
}

{
  const m = saveResultMessage({ ok: true });
  assert(m.ok === true && m.text === 'Token stored (encrypted).', 'a stored token says so');
}
{
  const m = saveResultMessage({ ok: false, error: 'not a GitHub token: a classic token (ghp_) is 40 characters; this one is 30' });
  assert(m.ok === false && m.text === 'Not saved: not a GitHub token: a classic token (ghp_) is 40 characters; this one is 30.', 'a refusal shows main\'s reason');
}
for (const r of [null, undefined, {}, { ok: false }, { ok: false, error: '' }, { ok: 'yes' }]) {
  const m = saveResultMessage(r);
  assert(m.ok === false && m.text === 'Not saved: unknown error.', `${JSON.stringify(r)}: not saved, unknown error`);
}

const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const save = app.slice(app.indexOf("$('#agentTokenSave').onclick"), app.indexOf("$('#agentTokenInput').onkeydown"));
assert(save.length > 0, 'the Save handler is found');
assert(/status\.textContent = msg\.text;/.test(save), 'the banner shows the result text');
assert(/if \(msg\.ok\) \{ input\.value = '';/.test(save) && (save.match(/input\.value = ''/g) || []).length === 1,
  'the input is cleared only after a successful save');
assert(save.indexOf('.trim()') === -1 || /if \(!token\.trim\(\)\)/.test(save), 'the raw value goes to main (main strips invisible characters)');
assert(save.indexOf('${token') === -1 && save.indexOf('${input.value') === -1 && !/appendLog\([^)]*\+ ?(token|input\.value)/.test(save),
  'the token itself is never logged');
assert(/<span id="agentTokenStatus"[^>]*role="status"/.test(html), 'the banner has a status line');
assert(html.indexOf('<script src="agent-token-view.js"></script>') !== -1
  && html.indexOf('agent-token-view.js') < html.indexOf('<script src="app.js"></script>'), 'the view loads before app.js');

async function statusCheckTest() {
  assert(typeof createStatusCheck === 'function', 'the status check handles delayed boot replies');
  if (createStatusCheck) {
    const statuses = [];
    const logs = [];
    const check = createStatusCheck((result) => statuses.push(result), (line) => logs.push(line));
    await check.read(async () => ({ ok: false, error: 'untrusted-sender' }));
    assert(statuses[0]?.ok === false && logs[0]?.includes('untrusted-sender'), 'a refused status read shows the banner and logs its reason');
    await check.read(async () => { throw new Error('fixture'); });
    assert(statuses[1] === null && logs[1]?.includes('status check failed'), 'a rejected status read shows the banner and logs failure');
    let respond;
    const pending = check.read(() => new Promise((resolve) => { respond = resolve; }));
    const changed = { ok: true, hasToken: false };
    check.update(changed);
    respond({ ok: true, hasToken: true });
    await pending;
    assert(statuses.length === 3 && statuses[2] === changed, 'a late boot response cannot overwrite an interactive change');
    // Main queues stored-token notices for the Logs tab. The status reply should render the banner.
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    const noticeCode = main.slice(main.indexOf('const credentialNotices ='), main.indexOf('// A bounded reason'));
    const loadCode = main.slice(main.indexOf('let agentGitToken ='), main.indexOf('function loadGeminiKey('));
    for (const issue of ['invalid-shape', 'unreadable']) {
      const lines = [];
      const seen = [];
      const syntheticValue = 'fixture-invalid-token';
      const status = vm.runInNewContext(noticeCode + loadCode + `
        loadAgentGitToken({ agentGitTokenEnc: 'YQ==' });
        flushCredentialNotices(receive);
        flushCredentialNotices(receive);
        ({ ok: true, hasToken: agentGitToken !== null, loadIssue: agentGitTokenLoadIssue });
      `, {
        Buffer,
        isAgentToken: () => false,
        safeStorage: { decryptString: () => {
          if (issue === 'unreadable') throw new Error(syntheticValue);
          return syntheticValue;
        } },
        tlog() {},
        receive: (line) => lines.push(line),
      });
      const boot = createStatusCheck((result) => seen.push(result), (line) => lines.push(line));
      await boot.read(async () => status);
      const reason = issue === 'invalid-shape' ? 'invalid shape' : issue;
      assert(seen.length === 1 && seen[0].hasToken === false && seen[0].loadIssue === issue
        && lines.length === 1 && lines[0].includes(reason) && /save it again/i.test(lines[0])
        && !lines[0].includes(syntheticValue),
      `a stored token refused at start-up (${issue}) renders the banner and logs one actionable notice`);
    }
    {
      const lines = [];
      const boot = createStatusCheck(() => {}, (line) => lines.push(line));
      await boot.read(async () => ({ ok: true, hasToken: true, available: true, loadIssue: null }));
      assert(lines.length === 0, 'a healthy status logs nothing');
    }
  }
}

async function saveHandlerTest() {
  const button = { disabled: false };
  const input = { value: 'synthetic token input', focus: () => { focused = true; } };
  let focused = false;
  let flagged = false;
  const status = { textContent: '', classList: { toggle: (_name, value) => { flagged = value; } } };
  const elements = { '#agentTokenSave': button, '#agentTokenInput': input, '#agentTokenStatus': status };
  const logs = [];
  let rejectSave;
  let saved = false;
  const pending = new Promise((_resolve, reject) => { rejectSave = reject; });
  let request = pending;
  vm.runInNewContext(save, {
    $: (selector) => elements[selector],
    cc: { setAgentToken: () => request },
    window: { ccAgentTokenView: { saveResultMessage } },
    appendLog: (line) => logs.push(line),
    agentTokenStatusCheck: { update: (result) => { saved = result.hasToken; } },
  });

  const attempt = button.onclick();
  assert(button.disabled && status.textContent === 'Saving…', 'the Save button is disabled while the request is pending');
  rejectSave(new Error(`IPC disconnected (${input.value})`));
  const rejection = await attempt.then(() => null, (error) => error);
  assert(!rejection && !button.disabled, 'a rejected save is handled and the Save button is restored');
  assert(flagged && status.textContent.includes('IPC disconnected') && logs.some((line) => line.includes('save failed')),
    'a rejected save displays the failure and records it in Logs');
  assert(!status.textContent.includes(input.value) && !logs.join('').includes(input.value),
    'the failure message and Logs do not expose the submitted token');
  assert(input.value === 'synthetic token input' && focused, 'a rejected save keeps and focuses the token input for retry');
  logs.length = 0;
  request = Promise.resolve({ ok: false, error: 'could not encrypt the token (ERR_ENCRYPTION_FAILED)' });
  await button.onclick();
  assert(logs.length === 1 && logs[0].includes('ERR_ENCRYPTION_FAILED') && flagged && !button.disabled &&
    status.textContent.includes('ERR_ENCRYPTION_FAILED'), 'a main-process refusal appears once in Logs and shows its cause in the banner');
  request = Promise.resolve({ ok: true });
  await button.onclick();
  assert(!button.disabled && !flagged && !input.value && saved, 'the next save can succeed');
}

statusCheckTest().then(saveHandlerTest).then(() => {
  process.stdout.write(`\nagent-token-view: ${passed} passed, ${failed} failed\n`);
  process.exitCode = failed ? 1 : 0;
}).catch((error) => { console.error(error); process.exitCode = 1; });
