# OSS record: Google's elephant-goldfish-model (S71)

Written 2026-11-26 by a Claude cloud session (agent account), recording Blue's verdict of
2026-11-25 from a desktop research session that surveyed recent open-source agents. Nothing was
installed or run. Certainty labels are AGENTS.md's.

## Need

A cheap outside check of a plan document before it is built on: what it leaves unsaid, and what a
reader with no history would misread.

## Option

**elephant-goldfish-model**, from Google.

- **Licence: Apache-2.0. Version: v0.1.1.** From the hand-off; not verified here. (Superseded 2026-12-06: see "Pin and trial" below.) S71 pins the
  tag and commit and confirms both.
- **What it does** (builder's reading from its name; not verified): a document is read by a reader
  that holds all the context (the elephant) and one that holds none (the goldfish), and the gaps
  between their readings are reported. S71 reads its README and code at the pin before running it.
- **Which model it calls:** not verified. (Superseded 2026-12-06: see "Pin and trial" below.) S71 runs it only on Blue's own plans. If it needs an API
  key, credits or a paid service Blue doesn't already use for it, S71 stops and asks Blue
  (AGENTS.md "Deciding without asking"). It never calls a China-origin model.
- **Pin-and-scan:** not run yet. (Superseded 2026-12-06: see "Pin and trial" below.) S71 checks the tag, commit and licence, runs SkillSpector
  `--no-llm` on it and searches it for China-origin model names before the trial.

## Verdict

**PROTOTYPE: one trial** on one plan document, the Composer spec, which Blue chose. Blue, word for
word (2026-11-25, as the desktop session's hand-off relayed it): "Yes, as one trial: Google's
elephant-goldfish-model on one plan document". His words choosing the Composer spec were not
relayed.

## How Mako uses it

- S71 (docs/PLAN-1.1.md) runs it once on the Composer spec, once that spec is in the repo (never on
  another document), and writes a one-page result in
  `docs/research/`: what it found, what it missed, what it cost, and whether it is worth using
  again. Nothing is installed into `.claude/` or the app.
- Any further use needs a new verdict from Blue.

## Pin and trial (S71, 2026-12-06)

- **Pin** (verified: `git ls-remote` on `https://github.com/google/elephant-goldfish-model` and a
  clone at the tag): tag `v0.1.1`, commit `dea7761de06ce5b51c177ebb9bba0469f24af5a4` (annotated tag
  object `0c00c16fcae1c0985c2faeaaf4f651ac529f2ddf`). Licence Apache-2.0 (the `LICENSE` file at the
  tag). It is a set of reviewer prompts and an orchestration skill, not a program: it calls no model
  of its own and needs no key or paid service.
- **Pin-and-scan:** China-origin check passed; SkillSpector 2.13.7 `--no-llm` gives the full tree
  `DO_NOT_INSTALL` (install scripts, CI and tests) and the 27 prompt files the trial used `SAFE`.
- **Trial:** one run on docs/COMPOSER-V1.md; result, cost and the builder's recommendation in
  [docs/research/S71-elephant-goldfish-trial.md](../research/S71-elephant-goldfish-trial.md).
  Nothing was installed. Any further use still needs Blue's verdict.
