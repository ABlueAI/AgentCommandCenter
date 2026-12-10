# OSS record: LLM Guard's detector and secret masking (S93)

Written 2026-12-10 by Lane N, a Claude cloud session on the agent account, for plan row S93
("LLM Guard", issue #452). It builds on [OSS-injection-defense.md](OSS-injection-defense.md), the
scout's record, which found LLM Guard archived (2026-07-09) and failing the China-origin check on
its defaults (the Relevance scanner's BAAI model), and kept the two parts Blue asked for: the
detector ("LLM Guard's own `protectai/deberta-v3-base-prompt-injection-v2` model run on its own")
and the secret masking ("taken from Yelp's `detect-secrets`"). Certainty labels are AGENTS.md's.

## Verdict: FORK (a port of named parts, D-126)

S93 is a sanitizer and a validator, a security path, so each borrowed part is ported with its
upstream tests and pinned (D-126 (2)); nothing is mined. The Python package is never installed or
run: Mako runs the ported JavaScript, and the detector's model runs through
`@huggingface/transformers` 3.8.1, already a Mako dependency (`app/package.json`).

| Part | Source, pinned | Licence (verified: its `LICENSE` at the pin) | What Mako takes |
|---|---|---|---|
| **Main source:** the Secrets scanner | protectai/llm-guard `llm_guard/input_scanners/secrets.py` at `168c1034ffdb33837e7ae6fd6a16b80567c1be03` | MIT, Protect AI | The plugin list it enables, the redact modes (`all`, `partial`, `hash`) and the scan-then-replace logic; its test cases (`tests/input_scanners/test_secrets.py`). |
| The scanner's own plugins | the same commit, `llm_guard/input_scanners/secrets_plugins/*.py` (all 94 files, each enabled by `secrets.py`) | MIT, Protect AI | Each plugin's secret type and regular expressions, converted to JavaScript by a checked script, not by hand. |
| The detect-secrets plugins it enables | Yelp/detect-secrets `detect_secrets/plugins/*.py` at `5e141933554a0b74e7341841f318be21e895339c` (16 regex plugins and the two high-entropy plugins, with the limits `secrets.py` sets: 4.5 and 3.0) | Apache-2.0, Yelp | The same, plus the JWT validity check and the Shannon entropy check. |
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
- detect-secrets' heuristic filters (UUIDs, sequential strings, templates) are not ported: for
  masking, a false positive costs a readable word, a false negative leaks a key.
- A detector that can't load, errors or answers out of shape refuses the text with the reason
  (S51 details, S93), where LLM Guard raises; nothing passes unchecked.

## Not adopted

The rest of LLM Guard (archived; its other scanners need models that fail the China-origin check
or add nothing for S93), Prompt Guard 2 (needs a Hugging Face account and the Llama 4 licence, both
Blue's: the scout's D4), and detect-secrets' keyword plugin (LLM Guard doesn't enable it).
