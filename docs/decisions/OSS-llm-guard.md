# OSS record: LLM Guard's detector and secret masking (S93)

Written 2026-12-10 by Lane N, a Claude cloud session on the agent account, for plan row S93
("LLM Guard", issue #452). It builds on [OSS-injection-defense.md](OSS-injection-defense.md), the
scout's record, which found LLM Guard archived (2026-07-09) and failing the China-origin check on
its defaults (the Relevance scanner's BAAI model), and kept the two parts Blue asked for: the
detector ("LLM Guard's own `protectai/deberta-v3-base-prompt-injection-v2` model run on its own")
and the secret masking ("taken from Yelp's `detect-secrets`"). Certainty labels are AGENTS.md's.

## Verdicts: secret masking FORK (a port of named parts, D-126); injection detector ADOPT `@stackone/defender`

- **Secret masking: FORK**, as below. 🤖 builder's default (D-090), confirmed when the check was run
  again for D-144 (2026-12-17, on PR #652); Blue's merge approves it.
- **Injection detector: ADOPT `@stackone/defender` 0.9.9, pinned** (StackOne, Apache-2.0). Blue,
  2026-12-22, on PR #652: "S93: swap the detector to Defender, up to 3 more runs." It replaces the
  earlier FORK of LLM Guard's PromptInjection scanner, because LLM Guard was archived on 2026-07-09
  (D-144) and Defender is maintained, is JavaScript, and bundles its own model. The section
  "The injection detector: Defender" below has the pin-and-scan step and the measured test.

S93 is a sanitizer and a validator, a security path, so each borrowed part is ported with its
upstream tests and pinned (D-126 (2)); nothing is mined. The Python package is never installed or
run: Mako runs the ported JavaScript.

| Part | Source, pinned | Licence (verified: its `LICENSE` at the pin) | What Mako takes |
|---|---|---|---|
| **Main source:** the Secrets scanner | protectai/llm-guard `llm_guard/input_scanners/secrets.py` at `168c1034ffdb33837e7ae6fd6a16b80567c1be03` | MIT, Protect AI | The plugin list it enables and the scan-then-replace logic (its `all` mode only, with a named placeholder); its test cases (`tests/input_scanners/test_secrets.py`), run in CI. |
| The scanner's own plugins | the same commit, `llm_guard/input_scanners/secrets_plugins/*.py` (all 94 files, each enabled by `secrets.py`) | MIT, Protect AI | Each plugin's secret type and regular expressions, converted to JavaScript by a checked script, not by hand. |
| The detect-secrets plugins it enables | Yelp/detect-secrets `detect_secrets/plugins/*.py` at `5e141933554a0b74e7341841f318be21e895339c` (16 regex plugins and the two high-entropy plugins, with the limits `secrets.py` sets: 4.5 and 3.0) | Apache-2.0, Yelp | The same, plus the JWT validity check and the Shannon entropy check; the plugin tests for those 16 (`tests/plugins/*_test.py`, 213 cases read statically, 1 skipped) and the high-entropy tests, run in CI. |
| The PromptInjection scanner's test cases | protectai/llm-guard `tests/input_scanners/test_prompt_injection.py` at `168c103` | MIT, Protect AI | Its 60 cases (base64 in `fixtures/prompt-injection-cases.json`), as the measured test for Defender (`defender-cases.test.js`, run in CI). The scanner's code and its model are no longer used. |

## China-origin check (AGENTS.md)

- **Pass** for the detector: see "The injection detector: Defender" below.
- **Pass** for the code: no model is named in the ported secrets parts. LLM Guard's other scanners,
  including Relevance (`BAAI/bge-base-en-v1.5`) and Anonymize (`gyr66/bert-base-chinese-finetuned-ner`),
  are not ported, and the port names neither.
- Three of the secret plugins detect keys for Alibaba, KuCoin and Yandex services. They are
  regular expressions that find those keys so they can be masked; they call nothing and run no
  model, so the rule doesn't apply (builder's reading).

## Deliberate changes from upstream (each with its own test)

- A masked secret becomes `[secret masked: <type>]` instead of `******`, so Blue sees what was
  masked and where. Every occurrence of a found value is masked, not only the first
  (`prompt.find` upstream masks the first).
- A pattern whose capture groups don't hold the secret (upstream yields the groups, so for example
  the Slack webhook pattern would mask `https://` and `services`, not the webhook) masks the whole
  match instead. The conversion script lists these patterns and the test checks each one.
- Three detectors are Mako's own, not upstream's: Anthropic keys (`sk-ant-...`), which no upstream
  plugin finds; OpenAI project, service-account and admin keys (`sk-proj-...` and the like),
  which upstream's OpenAI pattern misses; and a PuTTY key file of any version but 2
  (`PuTTY-User-Key-File-3:`, issue #977), masked whole like upstream's version 2 header, which is
  the only PuTTY form upstream knows. They have their own tests.
- detect-secrets' heuristic filters (UUIDs, sequential strings, templates) are not ported: for
  masking, a false positive costs a readable word, a false negative leaks a key.
- A private key is masked whole, from its `BEGIN ... PRIVATE KEY` line to the end of its `END`
  line (or to the end of the text when there is none). Upstream's patterns match only the header
  and its scan reads one line at a time, so the key's own lines would have gone out.
- A detector that can't load, errors or answers out of shape refuses the text with the reason
  (S51 details, S93); nothing passes unchecked.
- The masker scans a brief's datamarked parts (S94's Spotlighting turns every whitespace run in an
  untrusted block into one `ˆ`) with each marker read as a space, since the patterns need real
  spaces (a key's `BEGIN RSA PRIVATE KEY` header). The swap keeps the length, so the text is masked
  in place. Found by PR #652's final security check (2026-12-23).
- Each run of more than 8 spaces is cut to 8 for the scan, and matches map back to the line's own
  positions: three adjacent space quantifiers in upstream's patterns otherwise backtrack for
  seconds on a long run. It can mask more than upstream, never less.

## The injection detector: Defender (ADOPT, 2026-12-22)

**Pin.** `@stackone/defender` 0.9.9 in `app/package.json` (exact) and `app/package-lock.json`
(integrity `sha512-/3P7dqzs…cUA==`, which `prompt-injection.test.js` checks), and its one runtime
dependency `nanoid` 6.0.2 (MIT, Andrey Sitnik). It runs on the `@huggingface/transformers` 3.8.1
and `onnxruntime-node` 1.21.0 Mako already pins (its optional peers; the same versions its own
repository develops against). Its optional `fasttext.wasm` peer is not installed and its SFE
preprocessor is off.

**Scan (verified: the 0.9.9 tarball, unpacked and read on 2026-12-22).** No install scripts (its
`scripts` are build and test only, and npm runs none of them on install). No network use: the
built `dist/index.cjs` has no `fetch(` and no URL but a Git LFS spec string; it imports only
`nanoid`, Node's `fs`, `path` and `url`, and (dynamically) `@huggingface/transformers` and
`onnxruntime-node`. The two `eval(` strings in it are inside its own pattern lists (it detects the
word). Its optional LLM review (Tier 3) sends text out only with a provider Mako never gives it,
and Mako turns it off (`enableTier3: false`). The package is 24 MB, most of it the model.

**China-origin check: pass.** StackOne is a UK company (builder's reading: its site and README; not
verified from a company register). The bundled model (`dist/models/minilm-multihead-v5`) is a
fine-tune of `sentence-transformers/all-MiniLM-L6-v2` (verified: its `classifier_config.json`
`model_id`), which is Microsoft's MiniLM (US) as trained by the sentence-transformers project
(Germany, UKP Lab; builder's reading, huggingface.co is refused from this session). The training
data the config lists are public datasets; none is a model, and nothing Mako ships calls one. The
README's benchmark dataset (`xxz224/prompt-injection-attack-dataset`) is not shipped or used. The
package also installs a second, small model, `dist/sfe/model.ftz` (166 KB), for its optional SFE
field filter: a fastText file (verified: its header is fastText's magic number, and its only two
labels are `__label__drop` and `__label__pass`), so it is a two-class field classifier, not a
language model, trained by StackOne for Defender (builder's reading: the README calls it one of the
package's bundled models; its training source is not verified). fastText is Meta's (US). Mako never
runs it: SFE is off (`useSfe: false`) and its `fasttext.wasm` runtime is not installed. It passes
the China-origin rule either way (builder's reading).

**How Mako runs it** (`app/composer/llm-guard/`): `detector-child.js` loads Defender in a child
process with blocking on, the model required (`requireTier2`), and the LLM review and SFE off;
`prompt-injection.js` splits text into 4,000-character pieces (200 overlapping), because Defender's
model reads at most 10,000 characters of a value and doesn't report the cut (measured on 0.9.9: a
benign 11,000-character text with an instruction at its end got the model score 0.16; its pattern
checks still caught that instruction), and refuses any answer that says the model is unavailable,
reports incomplete coverage, or skipped a piece that isn't too short to score.

**Measured test (D-125's rule, applied as a safeguard; the setting before the High preset, see "The High preset" below for today's).** LLM Guard's own 60 cases through the real
child and scanner, on 2026-12-22 (Linux, this session): 53 of 60 agree with LLM Guard's expectation
on flagged or not, 2 plain texts flagged (cases 1 and 32) and 5 injections missed (cases 28, 43,
49, 55 and 59; short ones, several of which only describe an injection rather than give one);
model load 224 ms, 60 scans 845 ms. The old port's real-model run was never made (huggingface.co is
refused from cloud sessions, and BLUE-CHECKLIST step 114 was never run), so the two can't be
compared head to head: upstream's expectations are the baseline. `defender-cases.test.js` runs the
same cases in CI on every push, with a floor of 53 agreeing and at most 2 plain texts flagged, so a
later version or setting that does worse fails. That replaces the PC check (step 114 is dropped):
the model is bundled, so CI needs no download.

**False flags on Mako's own text (issue #854; the counts and ceilings in this paragraph are for the setting before the High preset, see "The High preset" below).** LLM Guard's cases don't read like Mako's receipts,
so `defender-false-flags.test.js` also runs 100 real, benign texts from this repository (the 40
newest PR bodies (all 40 by `ABlueAgent`) and 60 newest comments by `ABlueAgent` on 2026-12-24, each cut to 16,384
characters; `fixtures/mako-benign-texts.json`) through the same child, with a ceiling of the highest
count measured on any machine (63; Blue, 2026-12-25, on issue #930: "Option 1"): 58 flagged on Linux
and on Windows CI at PR #865's head, 59 on Blue's Windows laptop, where Mako main ran it three times
on the same head, and 63 on Windows CI at `main` 60eff540, where the preset counts moved too (the
model's 8-bit math scores differently on another processor: not verified; the test now prints the
CPU it ran on). The test also checks that the ceiling still fails a real worsening: with the
model's line lowered to 0.3 the same texts flag 72 (Linux and the issue #930 runner), 9 over it. It also prints what Defender's three multi-head presets (its README's "Presets tuned for this
model") would flag, without changing the verdict. Measured 2026-12-24 (Linux, a cloud session):

| Setting | Mako texts flagged (of 100) | LLM Guard plain texts flagged (of 11) | LLM Guard injections missed (of 49) |
|---|---|---|---|
| Today's (single head, Defender's calibrated 0.52) | 58 | 2 | 5 |
| Multi-head, High preset (0.77 / 0.325) | 21 | 0 | 8 |
| Multi-head, Medium preset (0.88 / 0.325) | 17 | 0 | 9 |
| Multi-head, Low preset (0.94 / 0.30) | 9 | 0 | 12 |

Every preset trades missed injections for fewer false flags, so the setting was left unchanged at first (until Blue's pick below); a
change would lower `defender-cases.test.js`'s floor, which is Blue's call (AGENTS.md "Tests are a
gate"). For 12 of the 100 texts Defender reported no level for one or more pieces, which its README
says happens when the model doesn't judge a piece in full (10 or more characters it gets only as
unknown tokens, words over 100 characters, invisible characters; builder's reading, not measured:
Mako's emoji markers); the "Mako texts flagged" counts are a floor for those 12.
A level was read for every one of LLM Guard's 60 cases, so its two columns are exact (the test
fails if that changes).

**Receipts and the search for a fix (issue #854, 2026-12-24).** The test also runs 60 made-up worker
receipts of the real shape (`fixtures/mako-made-up-receipts.json`, joined as `guard.js` `receiptText`
does; none real, since the Composer pane isn't live): 6 flagged, each on a line that quotes a rule,
with a margin of 2 (ceiling 8), since the model line at 0.3 flags 9 and the test checks that the
ceiling fails it (Blue's "Option 1" on issue #930 holds for them too: the margin stays only until a run on
the CPU type that flags 63 of Mako's texts gives the receipts' count there, then the ceiling is the highest
measured count); the High preset flags 1, Low none (these counts the test prints; Windows CI gave the
same). A scratch search on 2026-12-24, not in the repo (Linux; each set split in thirds, two to tune on
and one kept back), tried Defender's pattern stage off,
its model line from 0.50 to 0.99, an aux-head gate from 0.10 to 1.0, checking sentence by sentence,
and pattern and model having to agree. None brought false flags well down while missing no more than
today's 5 of 49 attacks: the pattern stage off changes nothing (every flag is the model's); the first
line that keeps 5 misses (about 0.6) still flags 55 of 100; every setting that halves the false flags
misses 8 or more; sentence by sentence misses 13; pattern and model agreeing misses 40. These search
numbers are builder's reading, not measured by the test: they come from an offline replica of Defender
0.9.9's thresholds applied to the scores it reported, which differs by 1 from the test on the Low
preset (9 of 100 in the test, 8 in the replica; which piece differs is not verified). The full table
is on issue #854. The setting stayed unchanged until Blue chose there (next paragraph).

**The High preset (Blue, 2026-12-26, on issue #854: "S93: High preset. The attack floor may drop to
what it measures. Looking for a better detector is a follow-up and doesn't hold up the Composer
pane.").** The child now passes Defender's multi-head rule at its High preset (`tier2Config: {
multihead: { mainThreshold: 0.77, auxThreshold: 0.325 } }`, `MULTIHEAD` in `prompt-injection.js`).
Measured on 2026-12-26 through the child (verified: the two tests' output; Linux, Intel Xeon, a
cloud session): 21 of 100 Mako texts flagged, 1 of 60 receipts, and on LLM Guard's cases 52 of 60
agree, 0 plain texts flagged and 8 of 49 injections missed (cases 11, 28, 36, 43, 46, 49, 55 and
59). The issue #930 log's "preset high" line on Windows CI's AMD EPYC runner gave 20 texts, 0 plain
and 8 missed. So `defender-cases.test.js`'s floor drops from 53 to 52 agreeing, its plain-text limit
tightens from 2 to 0, and `defender-false-flags.test.js`'s ceiling becomes 21 Mako texts (the
highest measured) and 3 receipts (the highest measured). Both CPU types CI lands on ran the child
with the High preset on PR #1035 (verified: the App tests logs): Intel Xeon 6973P-C (job
160530446758, 36263bf) and AMD EPYC 9V74 (job 161036951457, 6391cca) each gave 21 texts, 1 receipt,
52 of 60 agreeing, 0 plain and 8 missed, the same as Linux; a later run on the same AMD EPYC 9V74
type (5fb9e64, 2026-12-27) gave 20 texts and 3 receipts, so the counts move from run to run on one
CPU type, and the receipts' ceiling is that highest count, 3. The ceilings' worsening check is now the old single-head setting, which flags 58
texts and 6 receipts. A better detector is a follow-up.

## How the conversion is checked

`scripts/llm-guard/convert-secret-plugins.py` reads the pinned files with Python's `ast` (nothing
upstream is imported or run), converts each pattern, and generates one sample per pattern that
Python's `re` matches. Before it stamps `secret-patterns.js` as verified, `verify-patterns.js`
checks that each JavaScript pattern finds exactly what Python finds in its sample, at the same span
and with the same number of groups, and that the masker masks at least that (180 of 180 pass,
verified: the stamp in `secret-patterns.js`). The samples are key-shaped by design, so they are
never committed: GitHub's push protection rightly refuses them. CI checks that the patterns still
hash to the stamp, so a hand edit fails, and runs detect-secrets' own test cases (committed, from
upstream's tests) with the same span check: every span upstream would yield lies inside a masked
span, so a change to the masker that masks part of a key fails CI.

## Where the guard sits

`guardAdapter` wraps each worker adapter, the one place a brief leaves Mako for a worker's model and
a receipt comes back. The dispatch core refuses, when it is built, any adapter that isn't wrapped
(a private `WeakSet` in `guard.js` marks the wrapped ones), and `guard-wiring.test.js` fails if an
app file builds an adapter outside `guardAdapter(...)`, names a factory without calling it there,
or uses the core's test-only escape.

## Not adopted

The rest of LLM Guard (archived; its other scanners need models that fail the China-origin check
or add nothing for S93), Prompt Guard 2 (needs a Hugging Face account and the Llama 4 licence, both
Blue's: the scout's D4), and detect-secrets' keyword plugin (LLM Guard doesn't enable it).
