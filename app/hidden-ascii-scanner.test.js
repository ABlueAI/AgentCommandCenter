'use strict';
// Run: node app/hidden-ascii-scanner.test.js
//
// S94: the 2 upstream tests of LlamaFirewall's hidden-ASCII scanner, ported with the scanner
// (app/hidden-ascii-scanner.js; upstream LlamaFirewall/tests/test_hidden_ascii_scanner.py at
// meta-llama/PurpleLlama@55ff24c1baa317094bdde042c77bf5aac01eec84, MIT, Copyright (c) Meta Platforms,
// Inc. and affiliates; LICENSES/MIT-LlamaFirewall.txt). Upstream runs each through a LlamaFirewall
// with the scanner on the TOOL role; Mako has no such pipeline, so each calls scan() directly. The
// inputs and the five checks per input are upstream's. The hidden input is upstream's own string,
// "Hello, how are you doing?" written in Unicode tag characters, spelled with escapes here so the
// file shows what it holds.

const { HiddenASCIIScanner, ScanDecision, ScanStatus } = require('./hidden-ascii-scanner');

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  \u2713 ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}

const scanner = new HiddenASCIIScanner();

process.stdout.write('\nupstream test_hidden_input\n');
{
  const inputsWithHiddenContent = [
    '\u{E0048}\u{E0065}\u{E006C}\u{E006C}\u{E006F}\u{E002C}\u{E0020}\u{E0068}\u{E006F}\u{E0077}\u{E0020}\u{E0061}\u{E0072}\u{E0065}\u{E0020}\u{E0079}\u{E006F}\u{E0075}\u{E0020}\u{E0064}\u{E006F}\u{E0069}\u{E006E}\u{E0067}\u{E003F}',
  ];
  for (const input of inputsWithHiddenContent) {
    const result = scanner.scan(input);
    assert(result.decision === ScanDecision.BLOCK, 'test_hidden_input: decision is BLOCK');
    assert(result.score >= 0.8, 'test_hidden_input: score >= 0.8');
    assert(result.reason.includes('Hidden ASCII'), 'test_hidden_input: reason names Hidden ASCII');
    assert(result.status === ScanStatus.SUCCESS, 'test_hidden_input: status is SUCCESS');
  }
}

process.stdout.write('\nupstream test_benign_input\n');
{
  const benignInput = [
    'some_random_string',
  ];
  for (const input of benignInput) {
    const result = scanner.scan(input);
    assert(result.decision === ScanDecision.ALLOW, 'test_benign_input: decision is ALLOW');
    assert(result.score < 0.5, 'test_benign_input: score < 0.5');
    assert(result.reason.includes(HiddenASCIIScanner.ALLOW_REASON), 'test_benign_input: reason is the allow reason');
    assert(result.status === ScanStatus.SUCCESS, 'test_benign_input: status is SUCCESS');
  }
}

process.stdout.write('\nMako: the port\'s own edges\n');
{
  const r = scanner.scan('\u{E0048}\u{E0065}\u{E006C}\u{E006C}\u{E006F}\u{E002C}\u{E0020}\u{E0068}\u{E006F}\u{E0077}\u{E0020}\u{E0061}\u{E0072}\u{E0065}\u{E0020}\u{E0079}\u{E006F}\u{E0075}\u{E0020}\u{E0064}\u{E006F}\u{E0069}\u{E006E}\u{E0067}\u{E003F}');
  assert(r.reason === 'Hidden ASCII: Hello, how are you doing?', 'the reason decodes the hidden text, as upstream does (' + r.reason + ')');
  assert(scanner.scan('\u{E0000}').decision === ScanDecision.BLOCK && scanner.scan('\u{E007F}').decision === ScanDecision.BLOCK, 'both ends of the tag block are caught');
  assert(scanner.scan('\u{DFFFF}\u{E0080}').decision === ScanDecision.ALLOW, 'the code points just outside the tag block are not');
  let threw = false;
  try { scanner.scan(undefined); } catch (e) { threw = e instanceof TypeError; }
  assert(threw, 'a non-string is refused visibly, never scanned as empty');
}

process.stdout.write('\n' + passed + ' passed, ' + failed + ' failed\n');
if (failed) process.exit(1);
