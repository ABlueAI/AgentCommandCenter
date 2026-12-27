'use strict';

const {
  SCHEMA_VERSION, MAX_CONFIG_BYTES, MAX_ENTRIES, MAX_ID_LENGTH, MAX_LABEL_LENGTH, MAX_URL_LENGTH,
  APP_LAUNCH_URLS, DEFAULT_LABELS, REASON, validateUrl, validateEntry, validateConfigObject, parseConfigText, buildDefaultConfig,
} = require('./quick-links-policy');

let passed = 0, failed = 0;
function assert(condition, label) {
  if (condition) { process.stdout.write(`  ✓ ${label}\n`); passed += 1; }
  else { process.stderr.write(`  ✗ FAIL: ${label}\n`); failed += 1; }
}
function eq(actual, expected, label) { assert(actual === expected, `${label} (got ${JSON.stringify(actual)})`); }
function refused(input, reason, label) {
  const result = validateUrl(input);
  assert(!result.ok && result.reason === reason, `${label} -> ${reason}`);
}
function entry(id = 'ql-a', label = 'Example', url = 'https://fixture.example/path') { return { id, label, url }; }
function config(entries = [entry()]) { return { schemaVersion: SCHEMA_VERSION, entries }; }

process.stdout.write('\nexact HTTP/HTTPS policy\n');
for (const input of [
  'http://fixture.example',
  'https://fixture.example/path?query=1#fragment',
  'HTTP://FIXTURE.EXAMPLE/UppercaseInput',
  'https://127.0.0.1:8443/path',
  'https://[::1]/',
]) {
  assert(validateUrl(input).ok, `accepts structured ${input.split(':')[0]} URL fixture`);
}
for (const input of [
  'file:///C:/Windows', 'javascript:alert(1)', 'data:text/plain,x', 'ftp://fixture.example',
  'mailto:test@fixture.example', 'ws://fixture.example', 'wss://fixture.example', 'vbscript:msgbox(1)',
]) {
  refused(input, REASON.URL_PROTOCOL, `rejects unsupported ${input.split(':')[0]} scheme`);
}

process.stdout.write('\nexact desktop-app launch links (S12)\n');
eq(APP_LAUNCH_URLS.join(' '), 'claude://claude.ai/new codex://threads/new obsidian://open',
  'the app-launch allowlist is exactly the three S12 links');
assert(Object.isFrozen(APP_LAUNCH_URLS), 'the app-launch allowlist is frozen');
for (const input of APP_LAUNCH_URLS) {
  const result = validateUrl(input);
  assert(result.ok && result.url === input, `accepts exact app link ${input}`);
}
for (const input of [
  'claude://claude.ai/new?q=run%20this', 'claude://claude.ai/chat/abc', 'claude://code/new?folder=C%3A%5C',
  'claude-cli://open', 'codex://threads/new?path=C%3A%5C', 'codex://settings', 'obsidian://open?vault=x',
  'obsidian://new?content=x', 'CLAUDE://claude.ai/new', 'claude://claude.ai/new/', 'claude://claude.ai/new#x',
]) {
  refused(input, REASON.URL_PROTOCOL, `rejects app link outside the exact list: ${input}`);
}
refused('claude://claude.ai/new ', REASON.URL_SURROUNDING_WHITESPACE, 'rejects exact app link with trailing space');
refused('claude://claude.ai/new\u202e', REASON.URL_BIDI_CHARACTER, 'rejects exact app link with bidi suffix');
assert(validateEntry({ id: 'ql-bundle-claude', label: 'Claude desktop', url: 'claude://claude.ai/new' }).ok,
  'an app link entry passes the stored-entry policy');

process.stdout.write('\nstructured-parser deceptive and malformed cases\n');
for (const input of [
  'https://user@fixture.example/',
  'https://user:password@fixture.example/',
  'https://%75ser@fixture.example/',
  'https://@fixture.example/',
]) refused(input, REASON.URL_USERINFO, 'rejects credential/userinfo authority');
refused(' //fixture.example/path', REASON.URL_SURROUNDING_WHITESPACE, 'rejects surrounding whitespace before relative form');
refused('//fixture.example/path', REASON.URL_MALFORMED, 'rejects protocol-relative URL');
refused('/relative/path', REASON.URL_MALFORMED, 'rejects relative path');
refused('fixture.example/path', REASON.URL_MALFORMED, 'rejects host-like relative text');
refused('http:fixture.example', REASON.URL_MALFORMED, 'rejects WHATWG shorthand without //');
refused('https:////fixture.example', REASON.URL_MALFORMED, 'rejects ambiguous extra-slash authority');
refused('https://', REASON.URL_MALFORMED, 'rejects missing host');
refused('https:// fixture.example', REASON.URL_MALFORMED, 'rejects malformed authority');
refused('https://fixture.example\\@evil.example', REASON.URL_BACKSLASH, 'rejects backslash normalization ambiguity');
refused('https://fixture.example/line\nbreak', REASON.URL_CONTROL_CHARACTER, 'rejects literal LF control');
refused('https://fixture.example/line\rbreak', REASON.URL_CONTROL_CHARACTER, 'rejects literal CR control');
refused('https://fixture.example/%0d%0aInjected', REASON.URL_ENCODED_CONTROL, 'rejects encoded CRLF ambiguity');
refused('https://fixture.example/%7f', REASON.URL_ENCODED_CONTROL, 'rejects encoded DEL');
refused('https://fixture.example/%8f', REASON.URL_ENCODED_CONTROL, 'rejects a standalone encoded C1 byte');
refused('https://fixture.example/%C2%9F', REASON.URL_ENCODED_CONTROL, 'rejects a UTF-8 encoded C1 control');
refused('https://fixture.example/%E2%80%AE', REASON.URL_BIDI_CHARACTER, 'rejects a UTF-8 encoded bidi override');
refused('https://fixture.example/%C3', REASON.URL_INVALID_PERCENT_ENCODING, 'rejects truncated percent-encoded UTF-8');
assert(validateUrl('https://fixture.example/%E2%80%93?q=%F0%9F%98%80').ok,
  'accepts UTF-8 continuation bytes in an en dash and emoji');
refused('https://fixture.example/%GG', REASON.URL_INVALID_PERCENT_ENCODING, 'rejects malformed percent escape');
refused('https://fixture.example/%E2%80%93%GG', REASON.URL_INVALID_PERCENT_ENCODING,
  'reports malformed encoding alongside valid multibyte text');
refused('https://fixture.example/%F0%9F', REASON.URL_INVALID_PERCENT_ENCODING,
  'reports a truncated multibyte character as invalid encoding');
refused('https://fixture.example/%8f/%C3', REASON.URL_INVALID_PERCENT_ENCODING,
  'reports malformed encoding alongside a standalone C1 byte');
refused('https://fixture.example/%', REASON.URL_INVALID_PERCENT_ENCODING, 'rejects truncated percent escape');
refused('https://fixture.example/\u202eevil', REASON.URL_BIDI_CHARACTER, 'rejects bidi override');
// Issue #340: every Unicode Bidi_Control character, the implicit marks included.
for (const [ch, name] of [['\u200e', 'LEFT-TO-RIGHT MARK'], ['\u200f', 'RIGHT-TO-LEFT MARK'], ['\u061c', 'ARABIC LETTER MARK'],
  ['\u202a', 'LEFT-TO-RIGHT EMBEDDING'], ['\u2066', 'LEFT-TO-RIGHT ISOLATE'], ['\u2069', 'POP DIRECTIONAL ISOLATE']]) {
  refused(`https://fixture.example/${ch}path`, REASON.URL_BIDI_CHARACTER, `rejects ${name} in a URL`);
  eq(validateConfigObject(config([entry('ql-a', `Label${ch}x`)])).reason, REASON.LABEL_BIDI_CHARACTER, `rejects ${name} in a label, with its own reason`);
}
assert(validateUrl('https://fixture.example/العربية').ok, 'accepts right-to-left letters that are not bidi controls');
assert(validateConfigObject(config([entry('ql-a', 'موقع Docs')])).ok, 'accepts a right-to-left label without bidi controls');

process.stdout.write('\nbounded URL/config input\n');
refused('https://fixture.example/' + 'x'.repeat(MAX_URL_LENGTH), REASON.URL_TOO_LONG, 'rejects URL over length bound');
eq(validateUrl(42).reason, REASON.URL_NOT_STRING, 'rejects non-string URL');
eq(validateUrl('').reason, REASON.URL_EMPTY, 'rejects empty URL');
eq(parseConfigText('x'.repeat(MAX_CONFIG_BYTES + 1)).reason, REASON.CONFIG_TOO_LARGE,
  'refuses oversized raw config before JSON parsing');
eq(parseConfigText('{broken').reason, REASON.INVALID_JSON, 'rejects malformed JSON');
eq(parseConfigText(null).reason, REASON.CONFIG_NOT_STRING, 'rejects non-string config input');

process.stdout.write('\nclosed versioned schema and bounds\n');
assert(validateConfigObject(config()).ok, 'accepts minimal valid config');
eq(validateConfigObject({ schemaVersion: SCHEMA_VERSION, entries: [], extra: true }).reason,
  REASON.CONFIG_UNKNOWN_FIELD, 'rejects unknown top-level field');
eq(validateConfigObject({ schemaVersion: 99, entries: [] }).reason, REASON.VERSION_MISMATCH,
  'rejects version mismatch');
eq(validateConfigObject({ schemaVersion: SCHEMA_VERSION, entries: {} }).reason, REASON.ENTRIES_NOT_ARRAY,
  'rejects non-array entries');
eq(validateConfigObject(config(Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => entry(`ql-${i}`)))).reason,
  REASON.TOO_MANY_ENTRIES, 'rejects entry-count overflow');
eq(validateConfigObject(config([{ ...entry(), extra: true }])).reason, REASON.ENTRY_UNKNOWN_FIELD,
  'rejects unknown entry field');
eq(validateConfigObject(config([entry('ql-a'), entry('ql-a', 'Second')])).reason, REASON.DUPLICATE_ID,
  'rejects duplicate IDs');
eq(validateConfigObject(config([entry('x'.repeat(MAX_ID_LENGTH + 1))])).reason, REASON.ID_TOO_LONG,
  'rejects ID length overflow');
eq(validateConfigObject(config([entry('../escape')])).reason, REASON.ID_INVALID,
  'rejects non-opaque ID syntax');
eq(validateConfigObject(config([entry('ql-a', 'x'.repeat(MAX_LABEL_LENGTH + 1))])).reason,
  REASON.LABEL_TOO_LONG, 'rejects label length overflow');
eq(validateConfigObject(config([entry('ql-a', ' label ')])).reason, REASON.LABEL_INVALID,
  'rejects label surrounding whitespace');
eq(validateConfigObject(config([entry('ql-a', 'bad\nlabel')])).reason, REASON.LABEL_INVALID,
  'rejects label control character');

process.stdout.write('\ndefault seed contract uses explicit fixtures only\n');
const seeded = buildDefaultConfig({
  starboardUrl: 'https://starboard.test.invalid/login',
  outlookUrl: 'https://outlook.test.invalid/mail',
});
assert(seeded.ok, 'explicit test fixture URLs build a valid seed config');
eq(seeded.config.entries.length, 2, 'seed has exactly two entries');
eq(seeded.config.entries[0].label, DEFAULT_LABELS[0], 'first exact label is Starboard Platform');
eq(seeded.config.entries[1].label, DEFAULT_LABELS[1], 'second exact label is Outlook Web');
eq(buildDefaultConfig({ starboardUrl: 'https://fixture.example' }).reason, REASON.DEFAULTS_INVALID,
  'missing second approved URL cannot build defaults');
assert(!DEFAULT_LABELS.some((label) => /CRM|Hexona|GoHighLevel/.test(label)),
  'default labels contain no forbidden historical/vendor name');

{
  const { serializeConfig } = require('./quick-links-policy');
  eq(validateConfigObject([]).reason, REASON.CONFIG_NOT_OBJECT, 'a config array is refused');
  eq(validateEntry(null).reason, REASON.ENTRY_NOT_OBJECT, 'a null entry is refused');
  eq(serializeConfig(config([null])).reason, REASON.ENTRY_NOT_OBJECT, 'serialization propagates entry validation failure');
  assert(validateConfigObject(Object.assign(Object.create(null), config())).ok,
    'closed-schema records with a null prototype are accepted');
}

{
  const { serializeConfig } = require('./quick-links-policy');
  const expanded = (n) => config(Array.from({ length: 4 }, (_, i) =>
    entry(`ql-${i}`, 'Fixture', 'https://fixture.example/' + 'é'.repeat(n))));
  eq(validateConfigObject(expanded(1500)).reason, REASON.CONFIG_TOO_LARGE,
    'canonical URL expansion is bounded even when the raw config fits');
  const nearLimit = expanded(1350);
  assert(validateConfigObject(nearLimit).ok, 'compact normalized config can fit just under the byte cap');
  eq(serializeConfig(nearLimit).reason, REASON.CONFIG_TOO_LARGE,
    'the pretty-printed file must also fit the byte cap');
}

{
  // A refused save names the failing link by its 0-based position (worker D item 3d).
  const bad = config([entry('ql-a', 'Fine', 'https://a.example/'), entry('ql-b', 'Bad', 'ftp://b.example/')]);
  const refused = validateConfigObject(bad);
  eq(refused.reason, REASON.URL_PROTOCOL, 'the second link is refused for its scheme');
  eq(refused.index, 1, 'the refusal names the second link');
  const dup = validateConfigObject(config([entry('ql-a', 'One', 'https://a.example/'), entry('ql-a', 'Two', 'https://b.example/')]));
  eq(dup.reason, REASON.DUPLICATE_ID, 'a repeated ID is refused');
  eq(dup.index, 1, 'the duplicate refusal names the repeated link');
  eq(validateConfigObject({ schemaVersion: 2, entries: [] }).index, undefined, 'a whole-file refusal names no link');
}

process.stdout.write(`\nquick-links-policy: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
