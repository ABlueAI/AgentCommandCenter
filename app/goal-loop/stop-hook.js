'use strict';
// S47 piece 2, goal-stopping loops: the Claude Code Stop hook, in Node so it runs on Windows.
//
// FORK (D-125, D-126; docs/decisions/OSS-symvibe.md). A one-for-one port of Anthropic's ralph-loop
// plugin `plugins/ralph-loop/hooks/stop-hook.sh`, from anthropics/claude-plugins-official at
// 30202c767cfaf325212b3921ab484f83adaec850 (Apache-2.0; author Anthropic; no NOTICE file upstream;
// THIRD-PARTY-NOTICES.md, "Adapted code"). Every branch of the bash script is kept,
// in the same order, with the same messages, the same state-file path and the same output. The bash
// tools it leaned on are replaced by code that does what they did:
//   - `sed -n '/^---$/,/^---$/{ /^---$/d; p; }'` -> frontmatterLines (every ----to---- range, as sed);
//   - `grep '^key:' | sed 's/key: *//'` -> fieldValue (a missing key fails the script, as `set -e`
//     with `pipefail` did: exit 1, nothing written, the state file kept);
//   - `jq -r '.session_id // ""'` and `.transcript_path` -> JSON.parse (bad hook input exits 5, as
//     jq's failure did under `set -e`; the error text is Node's, not jq's);
//   - the transcript's `grep '"role":"assistant"' | tail -n 100 | jq -rs ...` -> lastAssistantText;
//   - perl's `s/.*?<promise>(.*?)<\/promise>.*/$1/s; s/^\s+|\s+$//g; s/\s+/ /g` -> promiseText,
//     with Perl's ASCII `\s` (JavaScript's `\s` also matches Unicode spaces), and with Perl's quirk
//     kept: with no tag, the whole last message (trimmed) is compared with the promise;
//   - `awk '/^---$/{i++; next} i>=2'` -> promptText (every line after the second `---`, `---` lines
//     dropped, trailing newlines trimmed as `$(...)` did);
//   - `sed "s/^iteration: .*/iteration: N/"` into a temp file, then `mv` -> bumpIteration and a
//     write to `<file>.tmp.<pid>` renamed over the state file.
//
// MAKO'S CHANGES. (1) The iteration cap is required and bounded. Upstream treats
// `max_iterations: 0` as "unlimited"; here 0, or a cap over MAX_CAP, is a corrupted state file (the
// loop stops and the file is removed), because a goal loop never runs without a cap
// (docs/decisions/OSS-symvibe.md, piece 2: "the cap is never unlimited"), whoever wrote the file.
// (2) A state file missing `iteration`, `max_iterations` or `completion_promise` still exits 1 and
// keeps the file, as upstream, but says why on stderr (upstream's `set -e` exit is silent; AGENTS.md:
// "Failures refuse visibly"). Nothing else differs on input Claude Code or Mako produce. Known
// differences on input they don't: a `.message` or content item that isn't an object is skipped
// (jq would fail and stop the loop); leading zeros read as decimal (bash reads octal); empty stdin
// exits 5 (jq accepts it); a repeated field line with an empty value reads as corrupted.
//
// Not wired yet: PR #751 added the hook and its state file (goal-state.js). Putting it into a pane's
// launch settings and the New Agent dialog is the next S47 PR (docs/GOAL-LOOP.md).

const fs = require('fs');
const path = require('path');

const STATE_FILE = path.join('.claude', 'ralph-loop.local.md');
const TRANSCRIPT_TAIL = 100;
// The cap's ceiling, a guard against a typo (5000 for 50), not a measured number: Low: guess.
const MAX_CAP = 200;

// Perl's `\s` without /u: space, \t, \n, \r, \f, \v (Perl 5.18+ counts \v).
const PERL_SPACE = '[ \\t\\n\\r\\f\\v]';

function lines(text) {
  // sed, grep and awk read lines split on "\n"; a final newline ends the last line, not a new one.
  const out = text.split('\n');
  if (out.length && out[out.length - 1] === '') out.pop();
  return out;
}

function frontmatterLines(text) {
  const out = [];
  let inRange = false;
  for (const line of lines(text)) {
    if (!inRange) {
      if (line === '---') inRange = true; // the range's first line; `/^---$/d` drops it
      continue;
    }
    if (line === '---') { inRange = false; continue; } // the range's last line, dropped too
    out.push(line);
  }
  return out;
}

// `echo "$FRONTMATTER" | grep '^key:' | sed 's/key: *//'`. Returns null when grep finds nothing
// (the pipeline fails); several matches come back joined by "\n", as the command substitution did.
function fieldValue(front, key) {
  const hits = front.filter((l) => l.startsWith(key + ':'));
  if (!hits.length) return null;
  const strip = new RegExp('^(.*?)' + key + ': *');
  return hits.map((l) => l.replace(strip, '$1')).join('\n');
}

function stripQuotes(value) {
  // `sed 's/^"\(.*\)"$/\1/'`, line by line.
  // [\s\S], not `.`: sed's `.` also matches U+2028 and U+2029, JavaScript's does not.
  return value.split('\n').map((l) => { const m = /^"([\s\S]*)"$/.exec(l); return m ? m[1] : l; }).join('\n');
}

function lastAssistantText(transcript) {
  const assistant = lines(transcript).filter((l) => l.includes('"role":"assistant"'));
  const recent = assistant.slice(-TRANSCRIPT_TAIL);
  if (!recent.length) return { ok: false, empty: true };
  const texts = [];
  for (const line of recent) {
    let entry;
    try { entry = JSON.parse(line); } catch (e) { return { ok: false, error: e.message }; }
    const content = entry && typeof entry === 'object' && entry.message && typeof entry.message === 'object'
      ? entry.message.content : undefined;
    // A missing or string content yields nothing, as jq's `.content[]?` does. (jq would iterate an
    // object's values; Claude Code writes an array, so that case is not ported.)
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block && typeof block === 'object' && block.type === 'text') texts.push(block.text);
    }
  }
  const last = texts.length ? texts[texts.length - 1] : null;
  // `last // ""`, then jq -r prints it; `$(...)` drops trailing newlines.
  const text = last === null || last === undefined || last === false ? '' : String(last);
  return { ok: true, text: text.replace(/\n+$/, '') };
}

function promiseText(lastOutput) {
  let s = lastOutput + '\n'; // `echo` adds one
  const m = /^[\s\S]*?<promise>([\s\S]*?)<\/promise>[\s\S]*$/.exec(s);
  if (m) s = m[1];
  s = s.replace(new RegExp('^' + PERL_SPACE + '+|' + PERL_SPACE + '+$', 'g'), '');
  return s.replace(new RegExp(PERL_SPACE + '+', 'g'), ' ');
}

function promptText(text) {
  let seen = 0;
  const out = [];
  for (const line of lines(text)) {
    if (line === '---') { seen++; continue; }
    if (seen >= 2) out.push(line);
  }
  return out.join('\n').replace(/\n+$/, '');
}

function bumpIteration(text, next) {
  return text.split('\n').map((l) => (/^iteration: /.test(l) ? 'iteration: ' + next : l)).join('\n');
}

function corrupted(problem) {
  return [
    '⚠️  Ralph loop: State file corrupted',
    '   File: ' + STATE_FILE.split(path.sep).join('/'),
    '   Problem: ' + problem,
    '',
    '   This usually means the state file was manually edited or corrupted.',
    '   Ralph loop is stopping. Run /ralph-loop again to start fresh.',
  ].join('\n') + '\n';
}

/**
 * Run the Stop hook once. `hookInput` is the JSON Claude Code writes to the hook's stdin; `cwd` is
 * the hook's working directory (the project the state file lives in). Returns what the process
 * would print and its exit code; nothing is printed here. `fsImpl` and `pid` are for the tests.
 */
function runStopHook({ hookInput, cwd, fsImpl = fs, pid = process.pid }) {
  const stateFile = path.join(cwd, STATE_FILE);
  const done = (exitCode, stdout = '', stderr = '') => ({ exitCode, stdout, stderr });
  const stop = (stdout, stderr) => { fsImpl.rmSync(stateFile); return done(0, stdout, stderr); };

  if (!fsImpl.existsSync(stateFile) || !fsImpl.statSync(stateFile).isFile()) return done(0);

  const state = fsImpl.readFileSync(stateFile, 'utf8');
  const front = frontmatterLines(state);
  const iteration = fieldValue(front, 'iteration');
  const maxIterations = fieldValue(front, 'max_iterations');
  const promiseRaw = fieldValue(front, 'completion_promise');
  // set -e with pipefail: a field grep can't find ends the script with grep's status, writing nothing.
  const missing = ['iteration', 'max_iterations', 'completion_promise']
    .filter((k, i) => [iteration, maxIterations, promiseRaw][i] === null);
  if (missing.length) {
    // Mako's change (2): upstream exits 1 here with nothing on stderr.
    return done(1, '', 'Ralph loop: the state file ' + STATE_FILE.split(path.sep).join('/') + " has no '" +
      missing[0] + "' line, so no loop is running. Remove the file to start a new one.\n");
  }
  const completionPromise = stripQuotes(promiseRaw);

  const stateSession = fieldValue(front, 'session_id') || ''; // `|| true` upstream
  let input;
  // jq exits 5 on input it can't parse or index; under `set -e` that was the script's status too.
  try { input = JSON.parse(hookInput); } catch (e) { return done(5, '', 'jq: error: ' + e.message + '\n'); }
  // jq's `.session_id` errors on an array, a string, a number or a boolean; only null and objects pass.
  if (input !== null && (typeof input !== 'object' || Array.isArray(input))) {
    return done(5, '', 'jq: error: Cannot index ' + (Array.isArray(input) ? 'array' : typeof input) + ' with "session_id"\n');
  }
  const sessionId = input ? input.session_id : undefined;
  const hookSession = sessionId === null || sessionId === undefined || sessionId === false ? '' : String(sessionId);
  if (stateSession !== '' && stateSession !== hookSession) return done(0);

  if (!/^[0-9]+$/.test(iteration)) {
    return stop('', corrupted("'iteration' field is not a valid number (got: '" + iteration + "')"));
  }
  if (!/^[0-9]+$/.test(maxIterations)) {
    return stop('', corrupted("'max_iterations' field is not a valid number (got: '" + maxIterations + "')"));
  }
  const iter = Number(iteration);
  const max = Number(maxIterations);
  // Mako's change: no cap is no loop.
  if (max === 0 || max > MAX_CAP) {
    return stop('', corrupted("'max_iterations' is " + maxIterations + "; Mako's goal loops have a cap from 1 to " + MAX_CAP + ' (S47)'));
  }

  if (iter >= max) {
    return stop('🛑 Ralph loop: Max iterations (' + maxIterations + ') reached.\n');
  }

  const tp = input ? input.transcript_path : undefined;
  const transcriptPath = tp === null || tp === undefined ? 'null' : String(tp);
  let isFile = false;
  // As bash `-f`: any stat failure is "not a file".
  try { isFile = fsImpl.statSync(transcriptPath).isFile(); } catch { isFile = false; }
  if (!isFile) {
    return stop('', [
      '⚠️  Ralph loop: Transcript file not found',
      '   Expected: ' + transcriptPath,
      '   This is unusual and may indicate a Claude Code internal issue.',
      '   Ralph loop is stopping.',
    ].join('\n') + '\n');
  }

  const transcript = fsImpl.readFileSync(transcriptPath, 'utf8');
  if (!transcript.includes('"role":"assistant"')) {
    return stop('', [
      '⚠️  Ralph loop: No assistant messages found in transcript',
      '   Transcript: ' + transcriptPath,
      '   This is unusual and may indicate a transcript format issue',
      '   Ralph loop is stopping.',
    ].join('\n') + '\n');
  }

  const last = lastAssistantText(transcript);
  if (!last.ok && last.empty) {
    return stop('', '⚠️  Ralph loop: Failed to extract assistant messages\n   Ralph loop is stopping.\n');
  }
  if (!last.ok) {
    return stop('', [
      '⚠️  Ralph loop: Failed to parse assistant message JSON',
      '   Error: ' + last.error,
      '   This may indicate a transcript format issue.',
      '   Ralph loop is stopping.',
    ].join('\n') + '\n');
  }

  const hasPromise = completionPromise !== 'null' && completionPromise !== '';
  if (hasPromise) {
    const said = promiseText(last.text);
    if (said !== '' && said === completionPromise) {
      return stop('✅ Ralph loop: Detected <promise>' + completionPromise + '</promise>\n');
    }
  }

  const next = iter + 1;
  const prompt = promptText(state);
  if (prompt === '') {
    return stop('', [
      '⚠️  Ralph loop: State file corrupted or incomplete',
      '   File: ' + STATE_FILE.split(path.sep).join('/'),
      '   Problem: No prompt text found',
      '',
      '   This usually means:',
      '     • State file was manually edited',
      '     • File was corrupted during writing',
      '',
      '   Ralph loop is stopping. Run /ralph-loop again to start fresh.',
    ].join('\n') + '\n');
  }

  const temp = stateFile + '.tmp.' + pid;
  // `wx`: never write through a file or link already at the temp path (upstream's `>` would).
  fsImpl.writeFileSync(temp, bumpIteration(state, next), { flag: 'wx' });
  try { fsImpl.renameSync(temp, stateFile); } catch (e) {
    try { fsImpl.rmSync(temp, { force: true }); } catch { /* the rename error below is the one to report */ }
    throw e;
  }

  const systemMessage = hasPromise
    ? '🔄 Ralph iteration ' + next + ' | To stop: output <promise>' + completionPromise +
      '</promise> (ONLY when statement is TRUE - do not lie to exit!)'
    : '🔄 Ralph iteration ' + next + ' | No completion promise set - loop runs infinitely';
  const out = JSON.stringify({ decision: 'block', reason: prompt, systemMessage }, null, 2) + '\n';
  return done(0, out);
}

module.exports = {
  STATE_FILE, MAX_CAP, runStopHook,
  _internal: { frontmatterLines, fieldValue, stripQuotes, lastAssistantText, promiseText, promptText, bumpIteration },
};

if (require.main === module) {
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', () => {
    let result;
    try {
      result = runStopHook({ hookInput: Buffer.concat(chunks).toString('utf8'), cwd: process.cwd() });
    } catch (e) {
      // A failure the bash script would also have died on (an unreadable file, a failed write):
      // exit 1, which Claude Code shows as a hook error and which never blocks the stop.
      process.stderr.write('Ralph loop: stop hook failed: ' + (e && e.message ? e.message : String(e)) + '\n');
      process.exitCode = 1;
      return;
    }
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exitCode = result.exitCode;
  });
}
