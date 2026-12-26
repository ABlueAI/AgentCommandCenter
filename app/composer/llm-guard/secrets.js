'use strict';

// S93: LLM Guard's secret masking, a port (FORK, D-126) of its Secrets scanner
// (llm_guard/input_scanners/secrets.py at 168c103, MIT) and the detect-secrets plugins it enables
// (Yelp/detect-secrets at 5e14193, Apache-2.0). Sources, licences and every deliberate change:
// docs/decisions/OSS-llm-guard.md. The patterns are generated (secret-patterns.js); this file is
// the scan-then-replace logic, the JWT validity check and the two high-entropy checks.
//
// What it does: finds secrets in text that is about to leave Mako (for a model or GitHub) and
// replaces each with "[secret masked: <type>]". Like upstream, it scans line by line (detect-secrets
// scans a file's lines), and a found secret makes the text "not valid" with risk score 1.0.
//
// Deliberate changes from upstream, each tested in secrets.test.js:
//   - the placeholder names the type, so Blue sees what was masked;
//   - masking is by position, never by value: upstream looks the value up with prompt.find, which
//     masks only its first occurrence, and, for patterns whose capture groups don't hold the secret,
//     masks a fragment (Slack's webhook pattern yields "https://" and "services"). Here a match masks
//     the span of its capture groups, or the whole match when the secret runs past them;
//   - detect-secrets' heuristic filters (UUIDs, sequential strings, templates) are not ported:
//     a false positive costs a readable word, a false negative leaks a key;
//   - the scan reads datamarked text (S94's Spotlighting, app/spotlight.js) with each marker read as
//     a space, since every whitespace run in an untrusted block of a brief is one marker and the
//     patterns need real spaces (a key's "BEGIN RSA PRIVATE KEY" header, "heroku api key: ..."). The
//     swap keeps the length, so the spans fit the text as given, and the text is masked as given;
//   - each run of more than MAX_SPACE_RUN spaces is cut to that length for the scan (see below);
//   - a pattern that fails to compile, text that isn't a string or is over MAX_MASK_CHARS, or any
//     error in the scan refuses (MaskerError); the caller never sends unmasked text on a refusal.

const { DETECTORS } = require('./secret-patterns');
const { DATAMARK } = require('../../spotlight');

// Mako's own detectors (not from upstream; docs/decisions/OSS-llm-guard.md): the keys Mako itself
// handles that upstream's patterns miss. Anthropic's keys (sk-ant-api03-..., sk-ant-admin01-...)
// have no upstream pattern, and upstream's OpenAI pattern (sk-<20>T3BlbkFJ<20>) misses the
// project, service-account and admin keys (sk-proj-..., sk-svcacct-..., sk-admin-...). Upstream's
// private-key list knows a PuTTY key file only by its version 2 header ("PuTTY-User-Key-File-2");
// PuTTY's version 3 files (the format PuTTYgen writes by default since PuTTY 0.75) start
// "PuTTY-User-Key-File-3: <algorithm>", so a header of any version but 2 (upstream's) is masked here,
// whole to the end of the text like upstream's PuTTY header (issue #977).
const MAKO_DETECTORS = [
  { class: 'MakoAnthropicKeyDetector', type: 'Anthropic API Key', source: 'Mako (S93)',
    patterns: [{ source: '(?<![A-Za-z0-9])sk-ant-[a-z]{2,10}[0-9]{2}-[A-Za-z0-9_\\-]{20,}', flags: '', groups: 0 }] },
  { class: 'MakoOpenAIProjectKeyDetector', type: 'OpenAI API Key', source: 'Mako (S93)',
    patterns: [{ source: '(?<![A-Za-z0-9])sk-(?:proj|svcacct|admin)-[A-Za-z0-9_\\-]{20,}', flags: '', groups: 0 }] },
  { class: 'MakoPuttyKeyFileDetector', type: 'Private Key', source: 'Mako (issue #977)', block: true,
    patterns: [{ source: 'PuTTY-User-Key-File-(?!2:)[0-9]+:', flags: '', groups: 0 }] },
];

const MAX_MASK_CHARS = 256 * 1024;
// A match whose capture groups end more than this many characters before the match does holds
// its secret after the groups (e.g. a webhook URL's token): the whole match is masked instead.
const GROUP_TAIL_SLACK = 2;

// detect-secrets' high-entropy plugins with the limits LLM Guard's secrets.py sets.
const BASE64_CHARSET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/\\-_=';
const HEX_CHARSET = '0123456789abcdefABCDEF';
const ENTROPY = [
  { type: 'Base64 High Entropy String', charset: BASE64_CHARSET, limit: 4.5, hex: false },
  { type: 'Hex High Entropy String', charset: HEX_CHARSET, limit: 3.0, hex: true },
];

class MaskerError extends Error {
  constructor(reason) {
    super(`secret masking refused: ${reason}`);
    this.name = 'MaskerError';
    this.code = 'secret_masker_failed';
  }
}

const escapeForClass = (s) => s.replace(/[\\\]\-^]/g, (c) => `\\${c}`);

// detect-secrets' HighEntropyStringsPlugin.calculate_shannon_entropy, over the plugin's charset.
function shannonEntropy(data, charset) {
  if (!data) return 0;
  let entropy = 0;
  for (const x of new Set(charset)) {
    let count = 0;
    for (const ch of data) if (ch === x) count++;
    const p = count / data.length;
    if (p > 0) entropy += -p * Math.log2(p);
  }
  return entropy;
}

// HexHighEntropyString's override: an all-digit string loses 1.2 / log2(length).
function hexEntropy(data) {
  let e = shannonEntropy(data, HEX_CHARSET);
  if (data.length === 1) return e;
  if (/^[0-9]+$/.test(data)) e -= 1.2 / Math.log2(data.length);
  return e;
}

// detect-secrets' JwtTokenDetector.is_formally_valid: every part decodes as url-safe base64 and the
// first two are JSON.
function isFormallyValidJwt(token) {
  const parts = token.split('.');
  for (let idx = 0; idx < parts.length; idx++) {
    let part = parts[idx];
    if (!/^[\x00-\x7f]*$/.test(part)) return false;
    const m = part.length % 4;
    if (m === 1) return false;
    if (m === 2) part += '==';
    if (m === 3) part += '===';
    // Python's urlsafe_b64decode discards characters outside the alphabet, as Buffer does; padding
    // in the middle is an error in Python, so it is here too.
    const body = part.replace(/=+$/, '');
    if (body.includes('=')) return false;
    const buf = Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (idx < 2) {
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return false; }
      try { JSON.parse(text); } catch { return false; }
    }
  }
  return true;
}

function compileDetectors(detectors, withEntropy) {
  const out = [];
  for (const det of detectors) {
    const patterns = det.patterns.map((p, i) => {
      try {
        return new RegExp(p.source, `${p.flags}gd`);
      } catch (e) {
        throw new MaskerError(`the ${det.class} pattern ${i} does not compile (${e.message})`);
      }
    });
    out.push({ class: det.class, type: det.type, patterns, jwt: det.class === 'JwtTokenDetector', block: det.class === 'PrivateKeyDetector' || det.block === true });
  }
  const entropy = (withEntropy ? ENTROPY : []).map((e) => ({ ...e, rx: new RegExp(`(['"])([${escapeForClass(e.charset)}]+)(\\1)`, 'gd') }));
  return { regex: out, entropy };
}

// The span to mask for one regex match: the union of its non-empty capture groups, or the whole
// match when it has none or the secret runs past them.
function spanOf(m) {
  const start = m.index;
  const end = m.index + m[0].length;
  let gs = Infinity;
  let ge = -Infinity;
  for (let g = 1; g < m.length; g++) {
    if (m[g] === undefined || m[g] === '') continue;
    const [a, b] = m.indices[g];
    if (a < gs) gs = a;
    if (b > ge) ge = b;
  }
  if (gs === Infinity || end - ge > GROUP_TAIL_SLACK) return [start, end];
  return [gs, ge];
}

// Upstream's private-key patterns match only the header (BEGIN RSA PRIVATE KEY and the like), and
// the scan reads one line at a time, so the key's own lines would go out untouched. Mako masks the
// whole block instead: from the header's line to the end of its END line, or, with no END line (or
// a PuTTY key file, which has none), to the end of the text. Masking too much fails safe.
function keyBlockOf(text, offset, m) {
  const start = offset;
  const header = m[0];
  if (header.startsWith('BEGIN ')) {
    const endAt = text.indexOf(`END ${header.slice(6)}`, offset + m.index + header.length);
    if (endAt >= 0) {
      const nl = text.slice(endAt).search(/\r\n|\r|\n/);
      return [start, nl < 0 ? text.length : endAt + nl];
    }
  }
  return [start, text.length];
}

// Several upstream patterns put three space quantifiers side by side (`(?: *)(?:...| +|...)(?: *)`),
// so a keyword followed by a long run of spaces backtracks with the cube of the run's length
// (measured: 2,000 spaces after "password" took 6.8 s). The patterns are stamped (VERIFIED), so the
// scan reads each line with every run of spaces cut to MAX_SPACE_RUN instead, and maps each match
// back to the line's own positions. No pattern needs more than one space in a row.
const MAX_SPACE_RUN = 8;
function squeezeSpaces(line) {
  if (!line.includes(' '.repeat(MAX_SPACE_RUN + 1))) return { text: line, map: null };
  let text = '';
  const map = [];
  let run = 0;
  for (let i = 0; i < line.length; i++) {
    run = line[i] === ' ' ? run + 1 : 0;
    if (run > MAX_SPACE_RUN) continue;
    text += line[i];
    map.push(i);
  }
  return { text, map };
}
// A [start, end) span of the squeezed line -> the same span of the line.
function unsqueeze(map, [a, b]) {
  if (!map) return [a, b];
  return [map[a], b === 0 ? map[0] : map[b - 1] + 1];
}

// Lines as detect-secrets reads them (universal newlines), with their offsets.
function linesOf(text) {
  const out = [];
  const rx = /\r\n|\r|\n/g;
  let last = 0;
  let m;
  while ((m = rx.exec(text)) !== null) {
    out.push([text.slice(last, m.index), last]);
    last = m.index + m[0].length;
  }
  out.push([text.slice(last), last]);
  return out;
}

function createSecretMasker(options) {
  const o = options || {};
  // Only an explicit entropyOnly (the entropy checks' own tests) runs without pattern detectors.
  if (o.detectors !== undefined && (!Array.isArray(o.detectors) || (o.detectors.length === 0 && o.entropyOnly !== true))) {
    throw new MaskerError('the masker was given no detectors, so it would mask almost nothing');
  }
  const compiled = compileDetectors(o.detectors || [...DETECTORS, ...MAKO_DETECTORS], o.entropy !== false);

  // find(text) -> [{ type, start, end }], unmerged, in the order found.
  function find(given) {
    // A datamark stands for a run of whitespace; scan it as one space (one character for one, so
    // every span found is a span of the text as given).
    const text = given.split(DATAMARK).join(' ');
    const found = [];
    for (const [raw, offset] of linesOf(text)) {
      if (!raw) continue;
      const { text: line, map } = squeezeSpaces(raw);
      for (const det of compiled.regex) {
        for (const rx of det.patterns) {
          rx.lastIndex = 0;
          for (const m of line.matchAll(rx)) {
            if (m[0] === '') continue;
            if (det.jwt && !isFormallyValidJwt(m[0])) continue;
            const [a, b] = det.block
              ? keyBlockOf(text, offset, { 0: m[0], index: unsqueeze(map, [m.index, m.index + m[0].length])[0] })
              : unsqueeze(map, spanOf(m)).map((x) => x + offset);
            found.push({ type: det.type, start: a, end: b });
          }
        }
      }
      for (const e of compiled.entropy) {
        for (const m of line.matchAll(e.rx)) {
          const value = m[2];
          const score = e.hex ? hexEntropy(value) : shannonEntropy(value, e.charset);
          if (score > e.limit) {
            const [a, b] = unsqueeze(map, m.indices[2]);
            found.push({ type: e.type, start: offset + a, end: offset + b });
          }
        }
      }
    }
    return found;
  }

  // mask(text) -> { text, valid, score, masked: [{ type, start, end }] }, LLM Guard's
  // (sanitized, is_valid, risk_score) with the spans that were masked (merged, in the original
  // text's positions). Throws MaskerError, never returns unmasked text on an error.
  function mask(text) {
    if (typeof text !== 'string') throw new MaskerError('the text is not a string');
    if (text.length > MAX_MASK_CHARS) throw new MaskerError(`the text is over ${MAX_MASK_CHARS} characters`);
    if (text.trim() === '') return { text, valid: true, score: -1, masked: [] };
    let spans;
    try { spans = find(text); } catch (e) { throw new MaskerError(`the scan failed (${e && e.message ? e.message : String(e)})`); }
    if (!spans.length) return { text, valid: true, score: -1, masked: [] };
    spans.sort((x, y) => x.start - y.start || y.end - x.end);
    const merged = [];
    for (const s of spans) {
      const last = merged[merged.length - 1];
      if (last && s.start < last.end) {
        if (s.end > last.end) last.end = s.end;
        if (!last.types.includes(s.type)) last.types.push(s.type);
      } else {
        merged.push({ start: s.start, end: s.end, types: [s.type] });
      }
    }
    let out = '';
    let at = 0;
    for (const s of merged) {
      out += text.slice(at, s.start) + `[secret masked: ${s.types.join(', ')}]`;
      at = s.end;
    }
    out += text.slice(at);
    return { text: out, valid: false, score: 1, masked: merged.map((s) => ({ type: s.types.join(', '), start: s.start, end: s.end })) };
  }

  return { mask, find };
}

module.exports = {
  createSecretMasker, MaskerError, MAKO_DETECTORS, MAX_MASK_CHARS, GROUP_TAIL_SLACK, MAX_SPACE_RUN,
  shannonEntropy, hexEntropy, isFormallyValidJwt, spanOf, BASE64_CHARSET, HEX_CHARSET,
};
