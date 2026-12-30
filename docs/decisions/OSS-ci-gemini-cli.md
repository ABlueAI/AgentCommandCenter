# OSS record: the Gemini CLI that CI runs (S74)

🤖 builder's default (D-090), 2026-12-29. Merging the PR that adds this file approves it.

**Verdict: ADOPT**, as a test tool in CI only. `app/e2e/real-gemini-video-scout.js` starts the program
Video Scout already uses on Blue's PCs, so there is nothing to compare it with: a stand-in for the CLI is
what the older tests have, and it can't show what the real one does with a file.

The stand-in for Google's service is a few lines of Node in the test itself: it gives fixed answers, and
a general mock server would be one more package to pin. It listens on 127.0.0.1 only, never in Mako.

## Pin (pin-and-scan, 2026-12-29)

- **What:** `@google/gemini-cli` 0.73.0, published 2026-12-08 (verified: `npm view ... time`), so older
  than the 15-day margin. `app/e2e/real-gemini/package-lock.json` holds its SHA-512; `npm ci` refuses
  anything else. Its optional packages (a terminal and a key store) are listed there but not installed
  (`--omit=optional`): one package in all.
- **Install scripts:** not run (`--ignore-scripts`).
- **Licence:** Apache-2.0. Nothing of it is in this repository or shipped with Mako.
- **China-origin check:** the maker is Google, a US company, and no model is called: the stand-in answers
  every request.
- **Not verified:** npm's registry signatures. To check in under 2 minutes: `npm audit signatures` in
  `app/e2e/real-gemini` after `npm ci --ignore-scripts --omit=optional`.

## What the pin showed

From 0.70.0 on, the CLI leaves a sound file named with `@` out of its request without a word: it looks
for the file under its full path, then compares that with the short name (`isAssetExplicitlyRequested`).
Verified by running 0.73.0 and 0.74.1; read in the code of 0.70.0, 0.71.0 and 0.72.0. 0.49.0 and 0.68.0
send it. Pictures of a video are not affected. Mako's check (`scripts/lib/get-gemini-attachment-state.ps1`)
reads the record of all four versions run: `sent` for captions, sound and video, `left-out` for the sound
of 0.73.0 and 0.74.1 (verified 2026-12-29, its steps repeated in Node on Linux).

It also skips the settings file Mako names in `GEMINI_CLI_SYSTEM_SETTINGS_PATH` when no administrator owns
that file's folder, as in a checkout; with no sign-in type it then exits with code 41 and sends nothing.
Seen on GitHub's Windows machine with 0.73.0, and on Linux with 0.68.0, 0.73.0 and 0.74.1, not with 0.49.0.
Mako therefore puts the same settings in the run's own profile too (`scripts/feed-gemini.ps1`). The file
given with `--policy` gets no such check (read in the code of 0.73.0).

## When it is out of date

The pin doesn't follow Blue's PCs. To move it: change the version in `app/e2e/real-gemini/package.json`,
run `npm install --package-lock-only --ignore-scripts` there, name the version here, and let the check run.
If the test's `audio` run then fails because the sound arrives, the fault is fixed: change that run to
expect the bytes and a report.
