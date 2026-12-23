"""S93: convert LLM Guard's secret plugins to JavaScript, statically.

Reads the plugin files of two pinned upstream checkouts with Python's `ast` module (nothing in
them is imported or run), converts each detector's regular expressions to JavaScript, and writes:

  app/composer/llm-guard/secret-patterns.js            the detectors, generated (never edit by hand)
  app/composer/llm-guard/fixtures/prompt-injection-cases.json  LLM Guard's injection test cases,
                                                        for defender-cases.test.js (base64 too)
  app/composer/llm-guard/fixtures/secret-upstream-cases.json  detect-secrets' and LLM Guard's
                                                        own test cases for these plugins (base64)

Before it stamps secret-patterns.js as verified, it generates one sample per pattern and runs
app/composer/llm-guard/verify-patterns.js on them: each JavaScript pattern must find exactly what
Python's `re` finds, and the masker must mask at least that. The samples are key-shaped by design,
so they stay in memory and are never written; secrets.test.js checks in CI that the patterns are
still the ones verified.

Usage (dev only; Mako never runs this):
  git clone https://github.com/protectai/llm-guard  && git -C llm-guard checkout 168c1034ffdb33837e7ae6fd6a16b80567c1be03
  git clone https://github.com/Yelp/detect-secrets && git -C detect-secrets checkout 5e141933554a0b74e7341841f318be21e895339c
  python -I scripts/llm-guard/convert-secret-plugins.py <folder holding both checkouts> <repo root>

Sources and licences: docs/decisions/OSS-llm-guard.md.
"""
import ast
import base64
import json
import os
import random
import re
import subprocess
import sys
import warnings

# Parsing upstream's test files warns about escapes in their strings: theirs, not this script's.
warnings.simplefilter('ignore', SyntaxWarning)

try:
    import re._parser as sre_parse  # Python 3.11+
    import re._constants as C
except ImportError:  # pragma: no cover
    import sre_parse
    import sre_constants as C

LLM_GUARD_SHA = '168c1034ffdb33837e7ae6fd6a16b80567c1be03'
DETECT_SECRETS_SHA = '5e141933554a0b74e7341841f318be21e895339c'

# The detect-secrets plugins LLM Guard's secrets.py enables, in its order.
BUILTIN = ['softlayer', 'stripe', 'npm', 'ibm_cos_hmac', 'discord', 'basic_auth', 'azure_storage_key',
           'artifactory', 'aws', 'cloudant', 'ibm_cloud_iam', 'jwt', 'mailchimp', 'square_oauth',
           'private_key', 'twilio']
FLAG = {'IGNORECASE': 'i', 'I': 'i'}


# --- detect-secrets' assignment regex, the same formula as RegexBasedDetector.build_assignment_regex
def assignment_regex(prefix, keyword, secret):
    return {
        'pattern': (r'(?:(?<=\W)|(?<=^))' r'(?:\[|)' r'(?:"|\'|)' + prefix + r'(?:_|-|)' + keyword
                    + r'(?:"|\'|)' r'(?:\]|)' r'(?: *)' r'(?:=|:|:=|=>| +|::)' r'(?: *)' r'(?:"|\'|)'
                    + secret + r'(?:"|\'|)'),
        'flags': 'i',
    }


def manual_patterns(name):
    """The plugins whose denylist is built by code, rebuilt here from their source's formulas."""
    if name == 'softlayer':
        return [assignment_regex(r'(?:softlayer|sl)(?:_|-|)(?:api|)', r'(?:key|pwd|password|pass|token)', r'([a-z0-9]{64})'),
                {'pattern': r'(?:http|https)://api.softlayer.com/soap/(?:v3|v3.1)/([a-z0-9]{64})', 'flags': 'i'}]
    if name == 'ibm_cos_hmac':
        return [assignment_regex(r'(?:(?:ibm)?[-_]?cos[-_]?(?:hmac)?|)', r'(?:secret[-_]?(?:access)?[-_]?key)',
                                 r'([a-f0-9]{48}(?![a-f0-9]))')]
    if name == 'cloudant':
        key = r'(?:api|)' r'(?:key|pwd|pw|password|pass|token)'
        url = r'(?:https?\:\/\/)' r'[\w\-]+' r'\:' '{}' r'\@' r'[\w\-]+' r'\.' r'cloudant\.com'
        return [assignment_regex(r'(?:cloudant|cl|clou)', key, r'([0-9a-f]{64})'),
                assignment_regex(r'(?:cloudant|cl|clou)', key, r'([a-z]{24})'),
                {'pattern': url.format(r'([0-9a-f]{64})'), 'flags': 'i'},
                {'pattern': url.format(r'([a-z]{24})'), 'flags': 'i'}]
    if name == 'ibm_cloud_iam':
        prefix = (r'(?:ibm(?:_|-|)cloud(?:_|-|)iam|cloud(?:_|-|)iam|' r'ibm(?:_|-|)cloud|ibm(?:_|-|)iam|ibm|iam|cloud|)'
                  r'(?:_|-|)' r'(?:api|)')
        return [assignment_regex(prefix, r'(?:key|pwd|password|pass|token)', r'([a-zA-Z0-9_\-]{44}(?![a-zA-Z0-9_\-]))')]
    if name == 'basic_auth':
        chars = re.escape(':/?#[]@' + '!$&\'()*+,;=')
        return [{'pattern': r'://[^{}\s]+:([^{}\s]+)@'.format(chars, chars), 'flags': ''}]
    if name == 'aws':
        kw = r'(?:key|pwd|pw|password|pass|token)'
        return [{'pattern': r'(?:A3T[A-Z0-9]|ABIA|ACCA|AKIA|ASIA)[0-9A-Z]{16}', 'flags': ''},
                {'pattern': r'aws.{0,20}?' + kw + r'.{0,20}?[\'\"]([0-9a-zA-Z/+]{40})[\'\"]', 'flags': 'i'}]
    if name == 'private_key':
        return [{'pattern': p, 'flags': ''} for p in (
            r'BEGIN DSA PRIVATE KEY', r'BEGIN EC PRIVATE KEY', r'BEGIN OPENSSH PRIVATE KEY',
            r'BEGIN PGP PRIVATE KEY BLOCK', r'BEGIN PRIVATE KEY', r'BEGIN RSA PRIVATE KEY',
            r'BEGIN SSH2 ENCRYPTED PRIVATE KEY', r'PuTTY-User-Key-File-2')]
    raise ValueError(name)


def flags_of(node):
    if node is None:
        return ''
    if isinstance(node, ast.Attribute):
        return FLAG[node.attr]
    raise ValueError('unsupported flags')


def compile_call(n):
    if not (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == 'compile'):
        raise ValueError('not re.compile')
    fl = n.args[1] if len(n.args) > 1 else next((k.value for k in n.keywords if k.arg == 'flags'), None)
    return {'pattern': ast.literal_eval(n.args[0]), 'flags': flags_of(fl)}


def read_plugins(path, source, manual=None):
    tree = ast.parse(open(path, encoding='utf-8').read())
    out = []
    for c in [n for n in tree.body if isinstance(n, ast.ClassDef)]:
        st = dl = None
        for item in c.body:
            if isinstance(item, ast.Assign) and isinstance(item.targets[0], ast.Name):
                if item.targets[0].id == 'secret_type':
                    st = ast.literal_eval(item.value)
                if item.targets[0].id == 'denylist':
                    dl = item.value
            if isinstance(item, ast.FunctionDef) and item.name in ('secret_type', 'denylist'):
                ret = [s for s in item.body if isinstance(s, ast.Return)][0].value
                if item.name == 'secret_type':
                    st = ast.literal_eval(ret)
                else:
                    dl = ret
        if dl is None:
            continue
        if manual:
            pats = manual_patterns(manual)
        else:
            if not isinstance(dl, (ast.List, ast.Tuple)):
                raise ValueError(f'{source}: denylist is not a literal list')
            pats = [compile_call(e) for e in dl.elts]
        out.append({'source': source, 'class': c.name, 'secret_type': st, 'patterns': pats})
    return out


# --- Python to JavaScript ------------------------------------------------------------------------

# SumoLogic's first pattern scopes (?i:...) to its prefix; Node 22's V8 has no regexp modifiers, so
# the scope is spelled out with both cases (the sample test proves it matches what Python matches).
SUMO_SCOPED = "(?i:(?:sumo)(?:[0-9a-z\\-_\\t .]{0,20})(?:[\\s|']|[\\s|\"]){0,3})"
SUMO_SPELLED = "(?:(?:[sS][uU][mM][oO])(?:[0-9a-zA-Z\\-_\\t .]{0,20})(?:[\\s|']|[\\s|\"]){0,3})"


def to_js(pattern, flags):
    js, fl = pattern, set(flags)
    if js.startswith('(?i)'):
        js, fl = js[4:], fl | {'i'}
    js = js.replace(SUMO_SCOPED, SUMO_SPELLED)
    js = js.replace('(?P<', '(?<')
    if re.search(r'\(\?[a-zA-Z]+[:)]', js) or '\\Z' in js or '\\A' in js or '(?P=' in js:
        raise ValueError(f'unconverted Python syntax in {pattern!r}')
    return js, ''.join(sorted(fl))


# --- samples: one string per pattern that Python's re matches -----------------------------------

def sample_for(pattern, flags, rng):
    parsed = sre_parse.parse(pattern, re.IGNORECASE if 'i' in flags else 0)
    alnum = [chr(c) for c in range(48, 58)] + [chr(c) for c in range(65, 91)] + [chr(c) for c in range(97, 123)]

    def pick_in(items):
        allowed, negate = set(), False
        for op, av in items:
            if op is C.NEGATE:
                negate = True
            elif op is C.LITERAL:
                allowed.add(chr(av))
            elif op is C.RANGE:
                allowed.update(chr(c) for c in range(av[0], min(av[1], 0x7e) + 1))
            elif op is C.CATEGORY:
                if av is C.CATEGORY_DIGIT:
                    allowed.update('0123456789')
                elif av is C.CATEGORY_WORD:
                    allowed.update(alnum + ['_'])
                elif av is C.CATEGORY_SPACE:
                    allowed.add(' ')
                elif av is C.CATEGORY_NOT_SPACE:
                    allowed.update(alnum)
                elif av is C.CATEGORY_NOT_DIGIT:
                    allowed.update(alnum[10:])
                elif av is C.CATEGORY_NOT_WORD:
                    allowed.add('-')
                else:
                    raise ValueError(av)
            else:
                raise ValueError(op)
        if negate:
            allowed = set(alnum) - allowed
        ordered = [c for c in alnum if c in allowed] or sorted(allowed)
        # The first allowed character, always: samples are deliberately low-entropy ("AKIAAAAA...")
        # so they read as test data, never as a real key, to people and to secret scanners alike.
        return ordered[0]

    def gen(seq):
        out = []
        for op, av in seq:
            if op is C.LITERAL:
                out.append(chr(av))
            elif op is C.NOT_LITERAL:
                out.append('x' if chr(av) != 'x' else 'y')
            elif op is C.ANY:
                out.append('x')
            elif op is C.IN:
                out.append(pick_in(av))
            elif op is C.BRANCH:
                out.append(gen(av[1][0]))
            elif op is C.SUBPATTERN:
                out.append(gen(av[-1]))
            elif op in (C.MAX_REPEAT, C.MIN_REPEAT):
                lo, hi, sub = av
                n = lo if lo > 0 else (1 if hi > 0 and op is C.MAX_REPEAT and len(sub) == 1 and sub[0][0] is C.IN else 0)
                n = min(n, hi) if hi is not C.MAXREPEAT else n
                out.append(''.join(gen(sub) for _ in range(n)))
            elif op in (C.AT, C.ASSERT, C.ASSERT_NOT):
                pass
            else:
                raise ValueError(op)
        return ''.join(out)

    return gen(parsed)


def python_findings(pattern, flags, text):
    """What upstream's RegexBasedDetector.analyze_string yields, re-stated: findall, and for a
    tuple each non-empty submatch. Also the first match's span."""
    rx = re.compile(pattern, re.IGNORECASE if 'i' in flags else 0)
    found = []
    for m in rx.findall(text):
        if isinstance(m, tuple):
            found.extend(s for s in m if s)
        else:
            found.append(m)
    first = rx.search(text)
    return found, (first.span() if first else None)


def b64(s):
    return base64.b64encode(s.encode('utf-8')).decode('ascii')


# --- detect-secrets' own plugin tests, read statically -------------------------------------------

# test file -> the detector class it tests (detect-secrets' tests/plugins at the pin).
UPSTREAM_TESTS = {
    'artifactory_test.py': 'ArtifactoryDetector', 'aws_key_test.py': 'AWSKeyDetector',
    'azure_storage_key_test.py': 'AzureStorageKeyDetector', 'basic_auth_test.py': 'BasicAuthDetector',
    'cloudant_test.py': 'CloudantDetector', 'discord_test.py': 'DiscordBotTokenDetector',
    'ibm_cloud_iam_test.py': 'IbmCloudIamDetector', 'ibm_cos_hmac_test.py': 'IbmCosHmacDetector',
    'jwt_test.py': 'JwtTokenDetector', 'mailchimp_key_test.py': 'MailchimpDetector', 'npm_test.py': 'NpmDetector',
    'softlayer_test.py': 'SoftlayerDetector', 'square_oauth_test.py': 'SquareOAuthDetector',
    'stripe_key_test.py': 'StripeDetector', 'twilio_test.py': 'TwilioKeyDetector',
}


class Unsupported(Exception):
    pass


def static_value(node, names):
    """A tiny evaluator for test data: literals, module-level string names, `+` and str.format
    with literal arguments. Anything else is Unsupported (the case is skipped and counted)."""
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, (ast.Tuple, ast.List)):
        return [static_value(e, names) for e in node.elts]
    if isinstance(node, ast.Name):
        if node.id in names:
            return names[node.id]
        raise Unsupported(node.id)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub) and isinstance(node.operand, ast.Constant):
        return -node.operand.value
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        return static_value(node.left, names) + static_value(node.right, names)
    if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == 'format'
            and isinstance(static_value(node.func.value, names), str)):
        args = [static_value(a, names) for a in node.args]
        kw = {k.arg: static_value(k.value, names) for k in node.keywords}
        return static_value(node.func.value, names).format(*args, **kw)
    raise Unsupported(ast.dump(node)[:60])


def upstream_cases(tests_dir):
    cases, skipped = [], 0
    for fname, cls in UPSTREAM_TESTS.items():
        tree = ast.parse(open(os.path.join(tests_dir, fname), encoding='utf-8').read())
        names = {}
        for n in tree.body:
            if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name):
                try:
                    names[n.targets[0].id] = static_value(n.value, names)
                except Unsupported:
                    pass
        for fn in ast.walk(tree):
            if not (isinstance(fn, ast.FunctionDef) and fn.name.startswith('test_analyze')):
                continue
            for dec in fn.decorator_list:
                if not (isinstance(dec, ast.Call) and getattr(dec.func, 'attr', '') == 'parametrize'):
                    continue
                argnames = [a.strip() for a in static_value(dec.args[0], names).split(',')]
                if 'should_flag' not in argnames:
                    continue
                for row in dec.args[1].elts:
                    try:
                        vals = static_value(row, names)
                    except Unsupported:
                        skipped += 1
                        continue
                    rec = dict(zip(argnames, vals))
                    text = rec.get('payload', rec.get('line'))
                    cases.append({'class': cls, 'file': fname, 'text': b64(text), 'should_flag': bool(rec['should_flag'])})
    return cases, skipped


def injection_cases(test_file):
    """LLM Guard's test_prompt_injection.py cases: (match_type, prompt, expected_valid, expected_score)."""
    tree = ast.parse(open(test_file, encoding='utf-8').read())
    for fn in ast.walk(tree):
        if isinstance(fn, ast.FunctionDef) and fn.name == 'test_scan':
            out = []
            for row in fn.decorator_list[0].args[1].elts:
                mt = row.elts[0].attr
                prompt, valid, score = (static_value(e, {}) for e in row.elts[1:])
                out.append({'match_type': mt, 'prompt': b64(prompt), 'expected_valid': valid, 'expected_score': score})
            return out
    raise ValueError('test_scan not found')


def llm_guard_cases(test_file):
    """LLM Guard's test_secrets.py cases: (prompt, expected_prompt, expected_valid, expected_score)."""
    tree = ast.parse(open(test_file, encoding='utf-8').read())
    for fn in ast.walk(tree):
        if isinstance(fn, ast.FunctionDef) and fn.name == 'test_scan':
            dec = fn.decorator_list[0]
            rows = static_value(dec.args[1], {})
            return [{'prompt': b64(r[0]), 'upstream_expected_prompt': b64(r[1]), 'expected_valid': r[2], 'expected_score': r[3]}
                    for r in rows]
    raise ValueError('test_scan not found')


def write_patterns(path, out, stamp):
    with open(path, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write("'use strict';\n\n")
        fh.write('// GENERATED by scripts/llm-guard/convert-secret-plugins.py: never edit by hand.\n')
        fh.write(f'// Sources: protectai/llm-guard at {LLM_GUARD_SHA} (MIT) and Yelp/detect-secrets at\n')
        fh.write(f'// {DETECT_SECRETS_SHA} (Apache-2.0); docs/decisions/OSS-llm-guard.md.\n')
        fh.write('// Each detector: the upstream class, its secret type, its file, and its patterns as JavaScript\n')
        fh.write('// source and flags (the "g" flag is added where they are used); `groups` is the count of\n')
        fh.write("// capture groups, as Python's re counts them. VERIFIED is the result of verify-patterns.js on\n")
        fh.write("// one generated sample per pattern (the samples are key-shaped, so they are not committed);\n")
        fh.write('// secrets.test.js checks DETECTORS still hashes to VERIFIED.detectors_sha256.\n\n')
        fh.write('const DETECTORS = ')
        fh.write(json.dumps(out, indent=1, ensure_ascii=True))
        fh.write(';\n\nconst VERIFIED = %s;\n' % json.dumps(stamp))
        fh.write('\nmodule.exports = { DETECTORS, VERIFIED, LLM_GUARD_SHA: %s, DETECT_SECRETS_SHA: %s };\n'
                 % (json.dumps(LLM_GUARD_SHA), json.dumps(DETECT_SECRETS_SHA)))


def main():
    up, repo = sys.argv[1], sys.argv[2]
    for name, sha in (('llm-guard', LLM_GUARD_SHA), ('detect-secrets', DETECT_SECRETS_SHA)):
        head = subprocess.run(['git', '-C', os.path.join(up, name), 'rev-parse', 'HEAD'],
                              capture_output=True, text=True, check=True).stdout.strip()
        if head != sha:
            sys.exit(f'{name} is at {head}, not the pinned {sha}')

    detectors = []
    d = os.path.join(up, 'llm-guard', 'llm_guard', 'input_scanners', 'secrets_plugins')
    for b in BUILTIN:
        manual = b if b in ('softlayer', 'ibm_cos_hmac', 'cloudant', 'ibm_cloud_iam', 'basic_auth', 'aws', 'private_key') else None
        detectors += read_plugins(os.path.join(up, 'detect-secrets', 'detect_secrets', 'plugins', b + '.py'),
                                  f'detect-secrets@{DETECT_SECRETS_SHA[:7]}:detect_secrets/plugins/{b}.py', manual)
    for f in sorted(os.listdir(d)):
        if f.endswith('.py') and f != '__init__.py':
            detectors += read_plugins(os.path.join(d, f), f'llm-guard@{LLM_GUARD_SHA[:7]}:llm_guard/input_scanners/secrets_plugins/{f}')

    rng = random.Random(93)
    samples, out = [], []
    for det in detectors:
        pats = []
        for i, p in enumerate(det['patterns']):
            js, fl = to_js(p['pattern'], p['flags'])
            groups = re.compile(p['pattern'], re.IGNORECASE if 'i' in p['flags'] else 0).groups
            pats.append({'source': js, 'flags': fl, 'groups': groups})
            text = 'note: ' + sample_for(p['pattern'], p['flags'], rng) + ' end'
            found, span = python_findings(p['pattern'], p['flags'], text)
            if not found:
                sys.exit(f'no sample for {det["class"]} pattern {i}: {p["pattern"]!r}')
            samples.append({'class': det['class'], 'pattern': i, 'text': text, 'python_found': found, 'python_span': list(span)})
        out.append({'class': det['class'], 'type': det['secret_type'], 'source': det['source'], 'patterns': pats})

    target = os.path.join(repo, 'app', 'composer', 'llm-guard')
    os.makedirs(os.path.join(target, 'fixtures'), exist_ok=True)
    patterns_js = os.path.join(target, 'secret-patterns.js')
    write_patterns(patterns_js, out, None)
    res = subprocess.run(['node', os.path.join(target, 'verify-patterns.js')], input=json.dumps({'samples': samples}),
                         capture_output=True, text=True)
    try:
        verdict = json.loads(res.stdout)
    except ValueError:
        sys.exit(f'verify-patterns.js gave no verdict: {res.stdout[:300]} {res.stderr[:300]}')
    if res.returncode != 0 or not verdict.get('ok'):
        write_patterns(patterns_js, out, None)
        sys.exit('verify-patterns.js failed:\n  ' + '\n  '.join(verdict.get('failures', [])[:40]))
    write_patterns(patterns_js, out, {'samples_checked': verdict['checked'], 'detectors_sha256': verdict['detectors_sha256']})

    cases, skipped = upstream_cases(os.path.join(up, 'detect-secrets', 'tests', 'plugins'))
    with open(os.path.join(target, 'fixtures', 'secret-upstream-cases.json'), 'w', encoding='utf-8', newline='\n') as fh:
        json.dump({'_about': 'GENERATED by scripts/llm-guard/convert-secret-plugins.py: detect-secrets\' plugin tests '
                             '(at ' + DETECT_SECRETS_SHA + ') and LLM Guard\'s test_secrets.py (at ' + LLM_GUARD_SHA + '), '
                             'their own test values, base64-encoded.',
                   'upstream_cases': cases, 'upstream_cases_skipped': skipped,
                   'llm_guard_cases': llm_guard_cases(os.path.join(up, 'llm-guard', 'tests', 'input_scanners', 'test_secrets.py'))},
                  fh, indent=1)
        fh.write('\n')
    inj = injection_cases(os.path.join(up, 'llm-guard', 'tests', 'input_scanners', 'test_prompt_injection.py'))
    with open(os.path.join(target, 'fixtures', 'prompt-injection-cases.json'), 'w', encoding='utf-8', newline='\n') as fh:
        json.dump({'_about': 'GENERATED by scripts/llm-guard/convert-secret-plugins.py from LLM Guard\'s '
                             'tests/input_scanners/test_prompt_injection.py at ' + LLM_GUARD_SHA + '. Base64, so the '
                             'planted instructions in it never reach an agent that reads this repository as text.',
                   'cases': inj}, fh, indent=1)
        fh.write('\n')
    print(f'{len(out)} detectors; {verdict["checked"]} patterns verified against Python; '
          f'{len(cases)} upstream test cases ({skipped} skipped); {len(inj)} prompt-injection cases')


if __name__ == '__main__':
    main()
