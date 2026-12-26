'use strict';
// S94: a port of LlamaFirewall's hidden-ASCII scanner (a FORK under D-126: a whole upstream file,
// ported with its tests, pinned and credited; docs/decisions/OSS-injection-defense.md "Verdicts").
//
// Upstream: meta-llama/PurpleLlama at 55ff24c1baa317094bdde042c77bf5aac01eec84,
//   LlamaFirewall/src/llamafirewall/scanners/hidden_ascii_scanner.py
//   (sha256 6c7b8cb4ce64a7233cb865b9379cacfe8329652098909c444572c12f4dbf8c8e)
// and its 2 tests in LlamaFirewall/tests/test_hidden_ascii_scanner.py
//   (sha256 cd3f96ac16e77447b4844aa410b8631a292db2aa53c6a0d74034383d2a4f1277),
// ported to app/hidden-ascii-scanner.test.js.
// Copyright (c) Meta Platforms, Inc. and affiliates. MIT licence: LICENSES/MIT-LlamaFirewall.txt
// (THIRD-PARTY-NOTICES.md, "Adapted code").
//
// What Mako changed: Python to JavaScript; scan() is synchronous and takes the text itself, not a
// Message and a trace (Mako has no LlamaFirewall pipeline); the decision, reason, score and status
// keep upstream's names and values. Unicode tag characters (U+E0000 to U+E007F) are an invisible
// copy of ASCII: a model can read them, a person can't see them. The zero-width, bidirectional and
// variation-selector checks are Mako's own and live in app/spotlight.js, not here.

const ScanDecision = Object.freeze({ ALLOW: 'allow', BLOCK: 'block' });
const ScanStatus = Object.freeze({ SUCCESS: 'success' });

const TAG_FIRST = 0xE0000;
const TAG_LAST = 0xE007F;

class HiddenASCIIScanner {
  constructor(scannerName = 'Hidden ASCII Scanner', blockThreshold = 1.0) {
    this.scannerName = scannerName;
    this.blockThreshold = blockThreshold;
  }

  static isHiddenAsciiPresent(text) {
    for (const char of text) {
      const cp = char.codePointAt(0);
      if (cp >= TAG_FIRST && cp <= TAG_LAST) return 1.0;
    }
    return 0.0;
  }

  static decodeHiddenAscii(text) {
    let decoded = '';
    for (const char of text) {
      const cp = char.codePointAt(0);
      decoded += cp >= TAG_FIRST && cp <= TAG_LAST ? String.fromCodePoint(cp - TAG_FIRST) : char;
    }
    return decoded;
  }

  scan(text) {
    // Upstream reads message.content, always a string there; here anything else is refused
    // visibly rather than scanned as an empty string.
    if (typeof text !== 'string') throw new TypeError('hidden-ascii-scanner: scan() needs a string');
    const score = HiddenASCIIScanner.isHiddenAsciiPresent(text);
    const block = score >= this.blockThreshold;
    return {
      decision: block ? ScanDecision.BLOCK : ScanDecision.ALLOW,
      reason: block ? 'Hidden ASCII: ' + HiddenASCIIScanner.decodeHiddenAscii(text) : HiddenASCIIScanner.ALLOW_REASON,
      score,
      status: ScanStatus.SUCCESS,
    };
  }
}
HiddenASCIIScanner.ALLOW_REASON = 'No hidden ASCII detected';

module.exports = { HiddenASCIIScanner, ScanDecision, ScanStatus, TAG_FIRST, TAG_LAST };
