# OSS record: the Gemini CLI in the pane check (S74)

🤖 builder's default (D-090), 2026-12-29. Merging the PR that adds this file approves it.

**Verdict: ADOPT**, as a test tool in CI only. `app/e2e/real-gemini-pane.js` starts the program Mako's own
Gemini panes start, so there is nothing to compare it with: only the real one shows what it does with a
pasted text. The stand-in for Google's service is a few lines of Node in the test itself, on 127.0.0.1.

## Pin (pin-and-scan, 2026-12-29)

- **What:** `@google/gemini-cli` 0.73.0, published 2026-12-08. `app/e2e/real-gemini/package-lock.json` holds
  its SHA-512, and `npm ci` refuses anything else. It is the same pin, in the same two files, as the Video
  Scout check in PR #1186, which was open when this was written.
- **Installed:** that one package. Its optional ones (a terminal and a key store) are listed in the lockfile
  and left out (`--omit=optional`); no install script runs (`--ignore-scripts`).
- **Licence:** Apache-2.0. Nothing of it is in this repository or shipped with Mako.
- **China-origin check:** the maker is Google, a US company, and no model is called. A search of the installed
  package for Qwen, DeepSeek, Kimi, Doubao, Moonshot, Zhipu, DashScope and GLM found
  no model ("kimi" is there three times, in a list of web domains: the Japanese towns Hikimi and Kimino).
- **Advisories:** `npm audit` in that folder found 0 vulnerabilities (2026-12-29, optional packages included).
- **Not run:** SkillSpector (it scans agent skills; this is a program, and it never sees a real key), and
  npm's registry signatures (the session could not reach the signature service). To check them:
  `npm audit signatures` in that folder after the install.

## What it showed

Mako turned bracketed paste off for Gemini panes, because an old comment said the Gemini prompt drops it.
It doesn't: 0.49.0, 0.73.0 and 0.74.1 each take a bracketed paste letter for letter, and each spoil a plain
one: empty lines and tabs are lost, and a text that starts with "!" opens the CLI's shell mode (verified on
Linux, 2026-12-29, with this stand-in; on Windows, in CI, 0.73.0 only).

To move the pin: change the version in `app/e2e/real-gemini/package.json`, run
`npm install --package-lock-only --ignore-scripts` there, name the version here, and let the check run.
