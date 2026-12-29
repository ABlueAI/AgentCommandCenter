# OSS record: the Codex CLI that CI runs (plan row S74)

🤖 builder's default (D-090), 2026-12-29. Merging the PR that adds this file approves it.

**Verdict: ADOPT**, as a test tool in CI only. `app/e2e/real-codex-pane.js` starts the program Mako's
Codex panes already run on Blue's PCs, so there is nothing to compare it with: the older tests compare
the command Mako writes, and can't show what the real one does with it.

The stand-in for OpenAI's service is a few lines of Node in the test itself (**BUILD FRESH**): it gives
one fixed answer, and a general mock server would be one more package to pin. It listens on 127.0.0.1
only, never in Mako.

## Pin (pin-and-scan, 2026-12-29)

- **What:** `@openai/codex` 0.172.0, published 2026-11-24 (verified: `npm view ... time`), so older than
  the 15-day margin, and the version on Blue's PC on 2026-12-22 (docs/COMPOSER-CONTRACTS.md). It is not
  the Composer's pin for its review lane (0.142.3), which this record leaves alone.
  `app/e2e/real-codex/package-lock.json` holds its and its platform programs' SHA-512; `npm ci` refuses
  anything else.
- **Install scripts:** not run (`--ignore-scripts`).
- **Licence:** Apache-2.0. Nothing of it is in this repository or shipped with Mako.
- **China-origin check:** the maker is OpenAI, a US company, and no model is called: the stand-in
  answers every request.
- **Not verified:** npm's registry signatures (`npm audit signatures` could not reach
  `tuf-repo-cdn.sigstore.dev` from this session). To check in under 2 minutes: run it in
  `app/e2e/real-codex` after `npm ci --ignore-scripts`.

## What the pin showed

0.172.0 shares one background server between every Codex on the PC and starts it with apps on. A Codex
started with `features.apps=false` alone stops at "Background server has incompatible feature settings",
and the choice it recommends restarts that server with apps off for everyone. `--no-daemon` avoids it;
`features.daemon_auto_start=false` avoids it only while no server runs. 0.142.3 has no such server and
exits on `--no-daemon`. `codex exec` doesn't use the server. (Verified by running both versions on Linux,
2026-12-29.)

The server refuses to start for an administrator, and GitHub's Windows machine works as one, so an
ordinary run there never meets the question (it printed "start the Windows daemon from a non-elevated
terminal"). The workflow therefore runs the check as an ordinary Windows user
made for that run. Dropping the rights with `runas /trustlevel` was not enough: the server still
didn't start.

## When it is out of date

The pin doesn't follow Blue's PCs. To move it: change the version in `app/e2e/real-codex/package.json`,
run `npm install --package-lock-only --ignore-scripts` there, name the version here, and let the check
run. If its step 2 then fails because Codex asks nothing, the option may no longer be needed.
