'use strict';

// S93: the generation-time check of the converted secret patterns. scripts/llm-guard/
// convert-secret-plugins.py runs it with one generated sample per pattern on stdin, after writing
// secret-patterns.js, and stamps the result into that file only if every check passes:
//
//   1. each JavaScript pattern finds in its sample exactly what Python's `re` found (upstream's
//      analyze_string: each non-empty group, or the whole match), at the same first span, with the
//      same number of capture groups;
//   2. the masker (secrets.js) masks at least every span upstream would yield.
//
// The samples are not committed: they are key-shaped by design, and GitHub's push protection
// rightly refuses key-shaped text whatever its content. secrets.test.js checks in CI that
// secret-patterns.js is still exactly what this verified (the stamp's sha256).
//
// stdin: { "samples": [{ "class", "pattern", "text", "python_found": [...], "python_span": [a, b] }] }
// stdout: { "ok": true|false, "checked": n, "detectors_sha256": "...", "failures": [...] }

const crypto = require('node:crypto');

function detectorsSha256(detectors) {
  return crypto.createHash('sha256').update(JSON.stringify(detectors)).digest('hex');
}

function pythonStyleYields(rx, text) {
  const out = [];
  for (const m of text.matchAll(rx)) {
    if (m.length === 1) out.push(m[0]);
    else for (let g = 1; g < m.length; g++) if (m[g]) out.push(m[g]);
  }
  return out;
}

function verify(samples, detectors, createSecretMasker) {
  const byClass = new Map(detectors.map((d) => [d.class, d]));
  const failures = [];
  for (const s of samples) {
    const where = `${s.class} pattern ${s.pattern}`;
    const det = byClass.get(s.class);
    const p = det && det.patterns[s.pattern];
    if (!p) { failures.push(`${where}: not in secret-patterns.js`); continue; }
    const yields = pythonStyleYields(new RegExp(p.source, `${p.flags}g`), s.text);
    if (JSON.stringify(yields) !== JSON.stringify(s.python_found)) failures.push(`${where}: finds ${JSON.stringify(yields)}, Python found ${JSON.stringify(s.python_found)}`);
    const first = new RegExp(p.source, p.flags).exec(s.text);
    const span = first ? [first.index, first.index + first[0].length] : null;
    if (JSON.stringify(span) !== JSON.stringify(s.python_span)) failures.push(`${where}: first span ${JSON.stringify(span)}, Python's ${JSON.stringify(s.python_span)}`);
    const groups = new RegExp(`${p.source}|`, p.flags).exec('').length - 1;
    if (groups !== p.groups) failures.push(`${where}: ${groups} groups, Python counts ${p.groups}`);
    if (s.class === 'JwtTokenDetector' || !first) continue; // generated JWTs aren't formally valid
    const masker = createSecretMasker({ detectors: [{ ...det, patterns: [p] }], entropy: false });
    const spans = masker.find(s.text);
    const m = new RegExp(p.source, `${p.flags}d`).exec(s.text);
    const want = m.length === 1 ? [m.indices[0]] : m.indices.slice(1).filter((x, i) => x && m[i + 1]);
    for (const [a, b] of want) {
      if (!spans.some((sp) => sp.start <= a && sp.end >= b)) failures.push(`${where}: characters ${a} to ${b} not masked`);
    }
  }
  return { ok: failures.length === 0, checked: samples.length, detectors_sha256: detectorsSha256(detectors), failures };
}

module.exports = { verify, detectorsSha256 };

if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { input += c; });
  process.stdin.on('end', () => {
    const { DETECTORS } = require('./secret-patterns');
    const { createSecretMasker } = require('./secrets');
    const r = verify(JSON.parse(input).samples, DETECTORS, createSecretMasker);
    process.stdout.write(`${JSON.stringify(r)}\n`);
    process.exitCode = r.ok ? 0 : 1;
  });
}
