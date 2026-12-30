# OSS record: FFmpeg and Pester downloaded in Windows CI (PR #372)

Written 2026-12-03 by a Claude cloud session that took PR #372 over from Codex (Blue, 2026-12-03:
"yes, claude takes it"), in the AGENTS.md OSS shape, after `security-reviewer` asked for a
pin-and-scan record of the two downloads the PR adds to `.github/workflows/ci.yml`.

## Need

Two audit rows from the CI audit (#352) asked for exact test tools in Windows CI: the real FFmpeg
test in `app/claude-video-scout.test.js` skipped whenever the runner had no ffmpeg, and the
PowerShell job ran whatever Pester the runner image happened to carry. The PR downloads one pinned
build of each, checks its SHA-256 before extracting it, and fails the job visibly otherwise.

## Options and verdict

**ADOPT** both, as pinned downloads used only in CI: 🤖 builder's default (D-090), which Blue's
merge approves. Nothing is installed on Blue's PCs or shipped with Mako.

- **FFmpeg:** the essentials build that winget installs for Windows, so CI uses the same build a
  Windows user gets from `winget install Gyan.FFmpeg.Essentials`. Other options (a Chocolatey
  package, BtbN's builds) were not compared: the WinGet manifest gives a primary-source hash for
  this one.
- **Pester:** 3.4.0, the version built into Windows PowerShell 5.1, which every suite here is
  written for (`Should Be`, not Pester 5's `Should -Be`). The upstream tag's source is used, not
  the copy on the runner image, so the version can't move when GitHub updates the image.

## Pin (pin-and-scan, 2026-12-03)

**FFmpeg 8.1.1 essentials** (`ffmpeg.exe`, `ffprobe.exe`; run only by the app tests in CI)

- **Source:** `https://github.com/GyanD/codexffmpeg/releases/download/8.1.1/ffmpeg-8.1.1-essentials_build.zip`
  (gyan.dev's release repository on GitHub; the repository name is gyan.dev's own).
- **SHA-256:** `6F58CE889F59C311410F7D2B18895B33C03456463486F3B1EBC93D97A0F54541`. **Verified**
  2026-12-03 two ways: it is the `InstallerSha256` of that same `InstallerUrl` in Microsoft's
  WinGet manifest (`manifests/g/Gyan/FFmpeg/Essentials/8.1.1/Gyan.FFmpeg.Essentials.installer.yaml`
  in microsoft/winget-pkgs), and `sha256sum` of the archive downloaded in this session gave the same
  value. **Not verified:** gyan.dev's own page (`https://www.gyan.dev/ffmpeg/builds/`) was not
  reachable from this session; the WinGet manifest is the primary source used.
- **Licence:** GPL-3.0 (verified: the archive's `LICENSE` file is the GNU GPL version 3). Used only as a test tool in CI; nothing of it
  is shipped, so `app/licence-policy.js` doesn't apply.

**Pester 3.4.0** (imported by `scripts/run-pester.ps1` in the PowerShell job)

- **Source:** `https://codeload.github.com/pester/Pester/zip/d656dc7a5f737f9e217161f9d0c6fcfab4ab3f2e`.
  **Verified** 2026-12-03: Pester's GitHub release page for tag `3.4.0` names commit `d656dc7`, and
  the commit page shows `d656dc7a5f737f9e217161f9d0c6fcfab4ab3f2e` with no banner saying it belongs
  to a fork.
- **SHA-256:** `54B89DBA621B3E72697629A5CB47C117D7528CB8F23BA68676E7D5180983F5AF`, Codex's pin.
  **Not verified independently:** this session's network refuses `codeload.github.com` for
  repositories outside this one and the PowerShell Gallery, so the hash was not recomputed here.
  What holds it: Windows CI recomputes it on every run and passed with it (runs on `dec86ea` and
  later), and `run-pester.ps1` then refuses any manifest that isn't version 3.4.0. To check in under
  2 minutes: download that URL on any PC and run `Get-FileHash <file> -Algorithm SHA256`.
- **Known risk:** GitHub generates codeload archives on demand and has changed their bytes before
  (2023). If it does again, the hash check fails the required PowerShell job visibly (fails safe);
  the fix is a reviewed repin in this record and `ci.yml`. Moving to the PowerShell Gallery's
  `pester.3.4.0.nupkg` would avoid it (follow-up).
- **Licence:** Apache-2.0.

**Both**

- **Install-time code:** none beyond what CI runs: each archive is extracted to `RUNNER_TEMP`;
  FFmpeg's two executables run `-version` and then the tests; Pester's module is imported.
- **China-origin rule:** passed. Neither is an AI tool, and neither calls a model.
- **Advisories:** none listed for either in docs/DEPENDENCY-ADVISORIES.md (checked 2026-12-03).
- **Guarded by tests:** `app/ci-hygiene.test.js` fails if either step loses its pinned source, its
  64-digit SHA-256 or its throw on a mismatch before extracting, or if the PowerShell job stops
  passing the provisioned Pester to `run-pester.ps1`.

## Playwright's Chromium (added 2026-12-28, the `page-reader` job)

**ADOPT**, as a download used only in CI: 🤖 builder's default (D-090), which Blue's merge approves.
It is the browser the Page Reader already uses on Blue's PCs (docs/decisions/OSS-research-capture.md),
fetched with the same command, `npx playwright install chromium`, so CI tests what he runs.

- **Pin:** `playwright` 1.66.0-alpha-2026-11-18 in `app/package-lock.json`, with its integrity hash.
  That version's `browsers.json` names one Chromium build, 1255 (**verified:** read in the installed
  package). `npx --no-install` never fetches another Playwright.
- **No SHA-256 check of ours, unlike the two above.** `browsers.json` holds no hash (**verified**), so
  what holds the download is HTTPS to Playwright's own servers (**not verified** whether the installer
  checks more). Accepted because the job has a read-only token and no secret, nothing it makes is kept
  or shipped except pictures and a result file after a failure, and a pinned hash would test another
  way of installing than Blue's.
- **Also downloaded by that command:** Playwright's headless Chromium, its FFmpeg and a small Windows
  helper; the job runs only Chromium.
- **Licence:** Playwright is Apache-2.0; Chromium is BSD-3-Clause with third-party parts. Nothing of it
  is shipped with Mako.
- **China-origin rule:** passed. It is not an AI tool and calls no model.
- **Guarded by tests:** `app/e2e-page-reader-real-page.test.js` fails if the job's install command
  changes, or if the job gets a secret, more permissions or `continue-on-error`.
