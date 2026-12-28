# OSS record: the CI scanner (plan row S88)

Written 2026-12-28 by Mako worker B (a scheduled Claude cloud run), in the AGENTS.md OSS shape. The
stocktake Blue accepted on 2026-12-06 (D-107) named the tools; the row's text is on `main` once D-185
(PR #984) merges.

## Need

Nothing in CI looked for unsafe workflow files, a secret in a commit, a package with a known
advisory, a package whose registry signature is wrong, or a loosened Electron setting.

## Verdicts

🤖 builder's default (D-090); Blue's merge approves them. The tools run only in GitHub's CI
(`.github/workflows/scan.yml`, through `scripts/ci-scan.js`). Nothing is installed on Blue's PCs or
shipped with Mako.

| Check | Tool | Verdict |
|---|---|---|
| Workflow files | zizmor | ADOPT |
| Secrets | gitleaks | ADOPT |
| Known advisories in `app/package-lock.json` | OSV-Scanner | ADOPT |
| Package signatures | `npm audit signatures`, part of npm | ADOPT |
| Electron settings | `app/electron-settings.test.js` | PATTERN-MINE, Electronegativity as the main source |

No other tool was compared: the row names these.

## Pins (pin-and-scan, 2026-12-28)

| Tool | Version, published | Pinned by | Licence |
|---|---|---|---|
| zizmor | 1.33.1, 2026-11-22 | PyPI wheel `manylinux_2_28_x86_64`, sha256 `49eb92a95347e7da58c3123e4d5b297dbb6fe8ecc328e9db68df14c08e25e151` | MIT |
| gitleaks | 8.30.1, 2026-02-21 | commit `8d1f98c7967eb1e79cb44ac6241a124e145d2165`, `h1:98mD9Xt4ouj2j5a+DgdYH1RB5g8baQ3Th2/fxssqkhQ=` | MIT |
| OSV-Scanner | 2.7.1, 2026-11-09 | commit `02f96a40691c2d155fdda799af436e111231e365`, `h1:U7tpL4Gjajxb/laKd9Is1YswSZVu/mbLhReVlUpi57g=` | Apache-2.0 |
| Electronegativity (read, never installed or run) | 1.10.3, 2023-03 | npm gitHead `99d486cbb2a475e92c8078ce535e7a52b16762ad` | Apache-2.0 |

- **How they are fetched.** The two Go programs are built in the job from their release commits
  through Go's public proxy; Go checks every module against its public checksum log, and the job
  then compares the built program's module sum with the `h1:` above. zizmor's wheel is installed
  with `--require-hashes` and no dependencies. **Verified** 2026-12-28: both sums and the wheel's
  hash were computed in this session, and the proxy names those commits as the release tags' own.
- **Why OSV-Scanner 2.7.1, not the newest:** 2.8.0 and 2.8.1 were 11 and 6 days old, inside the
  15-day margin S75 uses.
- **China-origin rule:** passed. None is an AI tool and none calls a model in these commands. A
  search for Qwen, DeepSeek, ChatGLM, Zhipu, Moonshot, Kimi, Doubao, Baichuan and MiniMax found
  nothing in zizmor, one file in gitleaks' rule generator, and two test-data files in OSV-Scanner.
- **What they reach:** OSV-Scanner downloads the public npm advisory list from Google's
  `osv-vulnerabilities` storage and compares here; npm asks its registry and Sigstore's key store.
  zizmor runs with `--offline`, and gitleaks calls nothing.
- **Not verified:** the source repositories on GitHub (this session can read only Blue's), the
  release pages' own signatures, and advisories against the tools' own dependencies.

## What each check does

Each first scans a planted bad case that the script makes, and the check fails if it isn't found: a
workflow that runs a PR's title; a made-up GitHub token, new on every run; `minimist` 1.2.5; and a
package whose answer in a throwaway npm cache carries another version's signature. A tool that can't
finish fails.

- **gitleaks** scans the commits a PR adds, then the PR's whole change, because a commit scan skips
  what a merge commit itself changed. A match is never printed, only its kind, file and line.
- **OSV-Scanner** leaves out three exact versions with a reason and an end date each
  (`.github/osv-scanner.toml`): `tar` 7.5.22, `sharp` 0.34.5 and `hono` 4.13.19. A new advisory
  turns this check red on every open PR until someone answers it.
- **npm audit signatures** installs the Windows x64 packages, without install scripts, since those
  are the ones Blue's PCs run.
- **zizmor** runs its default rules. Its three findings on `main` (the checkouts in `ci.yml` kept
  their token on disk) are fixed in the same PR.

## Borrowed for the Electron test

From Electronegativity's checks at the pin above, by name and idea, no code copied: sandbox, context
isolation, Node integration (also in workers and frames), web security, insecure content,
experimental and Blink features, webview and popups, navigation limits, permission handlers,
certificate handling, dangerous command-line switches, the page policy, `http:` resources and
switched-off security warnings. Electron's own checklist
(`electronjs.org/docs/latest/tutorial/security`) couldn't be opened from this session, so it was
followed from the builder's knowledge of it: **not verified** against the page.

**Measured test (D-125):** no earlier version exists to compare with. 33 planted code cases and 4
planted page cases are each caught by their own rule and no other, and Mako passes.

## The full-history run (2026-12-28)

2,954 commits on every branch the clone held, 29 seconds: 76 matches. None is a live secret by the
builder's reading: 61 are the made-up cases LLM Guard's scanner is tested with (one fixture file),
9 are in vendored browser bundles, and 6 are checksums, commit ids or made-up test values. No match
is repeated here. To run it again: `node scripts/ci-scan.js history` with gitleaks on the path.
