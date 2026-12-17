# OSS record: LLM Guard's detector and secret masking (S93)

Written 2026-12-10 by Lane N, a Claude cloud session on the agent account, for plan row S93
("LLM Guard", issue #452). It builds on [OSS-injection-defense.md](OSS-injection-defense.md), the
scout's record, which found LLM Guard archived (2026-07-09) and failing the China-origin check on
its defaults (the Relevance scanner's BAAI model), and kept the two parts Blue asked for: the
detector ("LLM Guard's own `protectai/deberta-v3-base-prompt-injection-v2` model run on its own")
and the secret masking ("taken from Yelp's `detect-secrets`"). Certainty labels are AGENTS.md's.

## Verdict: FORK (a port of named parts, D-126)

🤖 builder's default (D-090): Blue gave no verdict of his own for S93; his merge approves this one.

S93 is a sanitizer and a validator, a security path, so each borrowed part is ported with its
upstream tests and pinned (D-126 (2)); nothing is mined. The Python package is never installed or
run: Mako runs the ported JavaScript, and the detector's model runs through
`@huggingface/transformers` 3.8.1, already a Mako dependency (`app/package.json`).

| Part | Source, pinned | Licence (verified: its `LICENSE` at the pin) | What Mako takes |
|---|---|---|---|
| **Main source:** the Secrets scanner | protectai/llm-guard `llm_guard/input_scanners/secrets.py` at `168c1034ffdb33837e7ae6fd6a16b80567c1be03` | MIT, Protect AI | The plugin list it enables and the scan-then-replace logic (its `all` mode only, with a named placeholder); its test cases (`tests/input_scanners/test_secrets.py`), run in CI. |
| The scanner's own plugins | the same commit, `llm_guard/input_scanners/secrets_plugins/*.py` (all 94 files, each enabled by `secrets.py`) | MIT, Protect AI | Each plugin's secret type and regular expressions, converted to JavaScript by a checked script, not by hand. |
| The detect-secrets plugins it enables | Yelp/detect-secrets `detect_secrets/plugins/*.py` at `5e141933554a0b74e7341841f318be21e895339c` (16 regex plugins and the two high-entropy plugins, with the limits `secrets.py` sets: 4.5 and 3.0) | Apache-2.0, Yelp | The same, plus the JWT validity check and the Shannon entropy check; the plugin tests for those 16 (`tests/plugins/*_test.py`, 213 cases read statically, 1 skipped) and the high-entropy tests, run in CI. |
| The PromptInjection scanner | protectai/llm-guard `llm_guard/input_scanners/prompt_injection.py` and `llm_guard/util.py` at `168c103` | MIT, Protect AI | The V2 model and its pinned revision, the 0.92 threshold, the INJECTION-label score, `calculate_risk_score`, and the chunk split (`split_text_to_word_chunks`, 256 characters with 25 overlapping); its test cases (`tests/input_scanners/test_prompt_injection.py`) as the real-model check. |
| The detector model | `protectai/deberta-v3-base-prompt-injection-v2` at revision `89b085cd330414d3e7d9dd787870f315957e1e9f`, file `onnx/model.onnx` (the revision and file `prompt_injection.py` pins) | Apache-2.0 (not verified (search excerpt): its model card; huggingface.co is refused from this session's network) | Downloaded once on Blue's PC into Mako's own folder, by revision, never a moving branch. |

## China-origin check (AGENTS.md)

- **Pass** for the model: Protect AI (US), fine-tuned from Microsoft's `deberta-v3-base` (US) (not
  verified (search excerpt): the model card; the scout's record says the same). It is not gated:
  `prompt_injection.py` gives the V2 model no token, unlike its gated small model (verified: the
  file at `168c103`).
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
- Two detectors are Mako's own, not upstream's: Anthropic keys (`sk-ant-...`), which no upstream
  plugin finds, and OpenAI project, service-account and admin keys (`sk-proj-...` and the like),
  which upstream's OpenAI pattern misses. They have their own tests.
- detect-secrets' heuristic filters (UUIDs, sequential strings, templates) are not ported: for
  masking, a false positive costs a readable word, a false negative leaks a key.
- A private key is masked whole, from its `BEGIN ... PRIVATE KEY` line to the end of its `END`
  line (or to the end of the text when there is none). Upstream's patterns match only the header
  and its scan reads one line at a time, so the key's own lines would have gone out.
- The detector reads text in LLM Guard's CHUNKS mode (256 characters, 25 overlapping), not its
  default FULL, which truncates to the model's 512 tokens and so would never read an instruction at
  the end of a 16 KiB receipt. Every chunk is scored, and the flagged ones are named by position.
  Most of upstream's 60 prompt-injection expectations are for FULL, so the real-model check
  (`real-model-check.js`, BLUE-CHECKLIST step 114) prints each disagreeing case's length and chunk
  count: a disagreement on a prompt of one chunk points at the model or the port; one on a prompt
  of several chunks may come from reading it in chunks, and is judged case by case (builder's
  reading).
- A detector that can't load, errors or answers out of shape refuses the text with the reason
  (S51 details, S93), where LLM Guard raises; nothing passes unchecked.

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
