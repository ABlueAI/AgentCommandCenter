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

- On GitHub's Windows machine (2026-12-29) a Codex pane started by Mako goes straight to its input box and
  answers; Codex starts no background server there.
- On Linux the same version shares one background server between every Codex on the machine and starts it
  with apps on. A Codex started with `features.apps=false` then stops at "Background server has
  incompatible feature settings", and the choice it recommends turns apps off for every other Codex.
  `--no-daemon` avoids that; `features.daemon_auto_start=false` does only while no server runs. 0.142.3 has
  no such server and exits on `--no-daemon`. `codex exec` doesn't use it. Mako runs on Windows, so its
  launch is unchanged; a launch line that adds `--no-daemon` when Codex knows it, tested in PowerShell, is
  in PR #1216's history (4d5c39ac), should a Codex version for Windows start the server too.

## When it is out of date

The pin doesn't follow Blue's PCs. To move it: change the version in `app/e2e/real-codex/package.json`,
run `npm install --package-lock-only --ignore-scripts` there, name the version here, and let the check
run. If its step 3 then shows the background server's question, see above.
