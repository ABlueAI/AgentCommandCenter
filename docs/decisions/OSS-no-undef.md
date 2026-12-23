# OSS record: ESLint's no-undef rule as a test (undefined names in shipped files)

Written 2026-12-23 by Mako worker E (a scheduled cloud run), in the AGENTS.md OSS shape.

## Need

From 2026-12-09 to 2026-12-23 every agent's branch status was red on Blue's PC while CI was green:
main.js's 'worktree-branch-status' handler named `execFile`, which main.js never defines, so every
request failed with "execFile is not defined" before git started (found by Blue's main chat on
2026-12-23; fixed in #760). No test ran the handler, and nothing checked names. This adds one test
that fails when any shipped app file uses a name nothing defines.

## Option and verdict

**ADOPT: ESLint (`eslint`), its `no-undef` rule alone, through ESLint's own `Linter` API**, with
Sindre Sorhus's `globals` package for the browser and Node name lists. 🤖 builder's default
(D-090), from the worker's stored prompt (2026-12-22): "Use ESLint's no-undef rule alone (dev
dependency, pinned and scanned as AGENTS.md says, a short OSS record)". No other option was
searched for: ESLint is the maintained standard for this check, and `no-undef` is the rule that
does exactly it. Only that one rule runs, inline `eslint-disable` and `/* global */` comments are
ignored (`noInlineConfig`), and there is no `.eslintrc` or `eslint.config.js`: the whole setup,
the renderer's shared names included, is in `app/no-undef.test.js`, where a review sees it.

## Pin (pin-and-scan, 2026-12-23)

| Package | Version | Published | Integrity (lockfile = registry) | sha256 of the `npm pack` tarball | Source |
|---|---|---|---|---|---|
| `eslint` | 10.17.0 (npm `latest`) | 2026-12-11 | `sha512-R1P81bAAOJ6qFbOHejCVcrTNSYJkXGLeCbl5Uv6nCUmJwZ5VhCMp/69aFerVxFLe2hfD14vudMFsI9JeLmoMgQ==` | `a162884e80353f0a7931c38b55885104700a563b90e9d0994c00a9e7c4067248` | `github.com/eslint/eslint`, gitHead `730fb46b00b2ab6dc1b977b685972d8b6389950a` |
| `globals` | 17.15.0 | 2026-12-01 | `sha512-OyBOdPnzu9B2lFpums9/4wcyNHx4haAxY2X5PgO9LqCvXJgKYMMr/1y4TU7om/vTy4eYqRsVes1ZTJEJYKap8Q==` | `83dfd75e6d44180de7fd2db6a3695114bfbaf92d5c9c7f6ea13595f3f35df6e0` | `github.com/sindresorhus/globals`, gitHead `a6fa94e1b56fdb6b9e5cfd28f82087cbf9c107c5` |

- **Why 17.15.0, not `latest`:** `globals` 17.15.1 was two days old on 2026-12-23; 17.15.0 is three
  weeks old and has every name this test needs (builder's reading: a fresh release is the riskier
  pick for a supply-chain change, and nothing here needs the newer lists).
- **Both are devDependencies**, exact pins; nothing in the shipped app requires them. `npm ci` in
  CI installs them like `playwright-core`.
- **Dependency tree:** `eslint` brings 66 more packages (68 new lockfile entries in all), every one
  MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC or BlueOak-1.0.0; `app/licence-policy.js`
  passes all of them (`app/third-party-notices.test.js` green). Verified by command. Every one of
  the 68 entries is listed with its version, integrity and licence in `app/no-undef-pins.json`,
  and `app/quick-links-integration.test.js` (the no-dependency-delta guard) checks each against
  the lockfile, dev only and with no install script, before it sets them aside.
- **Install-time code:** none. No package in the new tree declares a `preinstall`, `install` or
  `postinstall` script. Verified by reading each `package.json` in a clean install.
- **China-origin rule:** passed. ESLint is the OpenJS Foundation's; `globals` is Sindre Sorhus's.
  Neither calls any model. A search of every file in the clean install for Qwen, DeepSeek,
  Zhipu/ChatGLM, Moonshot/Kimi, Doubao, Baichuan and MiniMax found nothing. Verified by command.
- **Not verified:** that each gitHead matches its release tag on GitHub, and the npm provenance
  attestations (this session reads only Blue's repository). To check in under 2 minutes: run
  `npm audit signatures` in `app/`.
- **SkillSpector:** not run. It scans agent skills, and these are npm libraries with no skill files
  (builder's reading, as in docs/decisions/OSS-e2e-playwright.md).

## What it checks, and what it doesn't

`app/no-undef.test.js` lints 186 shipped files (every `.js` under `app/` except tests, test
helpers, fixtures, `e2e/` tools, `*-harness.js` files and vendor bundles). Main-process files get
Node's names; renderer scripts get the browser's names plus the names preload.js exposes, the
vendor bundles set and the other renderer scripts declare or assign to `window`. On `main` at
0aba3fe it reports exactly the two `execFile` lines at main.js:2245 and :2255 and nothing else.
It does not check that a defined name holds what the caller expects (a wrong member, such as
`helpers.execFile` called with no path, still passes), and it does not lint test files.

Moving to a newer ESLint or `globals` is a reviewed pin change to this record, `app/package.json`,
the lockfile and `app/no-undef-pins.json`; `app/no-undef.test.js` fails if they differ.
