# OSS record: a pinned Claude Code in CI (plan row S74, the real-hooks check)

Written 2026-12-28 by Mako worker B (a scheduled Claude cloud run), in the AGENTS.md OSS shape, for
the program `.github/workflows/real-claude.yml` installs on GitHub's Windows machine.

## Need

S74 (b) asks for a check that real Claude Code hooks reach Mako. The other checks use a stub `claude`
or recorded messages, so none of them has Claude Code itself start Mako's hook on Windows.

## Options and verdict

**ADOPT** Claude Code itself, pinned: 🤖 builder's default (D-090), which Blue's merge approves. It is
the program under test and the one Blue's panes already run, so no other tool was compared. For the
service it talks to, a stand-in of about 60 lines in `app/e2e/real-claude-hooks.js` (**BUILD FRESH**):
it gives fixed answers to one made-up turn, and a general mock server would be one more package to
pin for that. It listens on 127.0.0.1 only, in CI and on a builder's machine, never in Mako.

## Pin (pin-and-scan, 2026-12-28)

- **What:** `@anthropic-ai/claude-code` 2.1.346, published 2026-12-11 (verified: `npm view ... time`),
  so older than the 15-day margin. `app/e2e/real-claude/package-lock.json` holds its and its platform
  programs' SHA-512; `npm ci` refuses anything else.
- **Install scripts:** not run (`--ignore-scripts`). The check starts the platform package's own
  program (`claude.exe`) directly.
- **Licence:** Anthropic's own, not open source (the package's `LICENSE.md`). It is used only as a
  test tool in CI; nothing of it is in this repository or shipped with Mako.
- **China-origin check:** the maker is Anthropic, a US company, and no model is called at all: the
  stand-in answers every request.
- **Not verified:** npm's registry signatures (`npm audit signatures` could not reach
  `tuf-repo-cdn.sigstore.dev` from this session). To check in under 2 minutes: run it in
  `app/e2e/real-claude` after `npm ci --ignore-scripts`.

## When it is out of date

The pin doesn't follow Blue's PCs, where Claude Code updates itself. To move it: change the version in
`app/e2e/real-claude/package.json`, run `npm install --package-lock-only --ignore-scripts` there, and
let the check run.
