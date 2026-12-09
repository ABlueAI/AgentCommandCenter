# OSS record: Windows Hello for the safe-phrase reset (S79)

Written 2026-12-08 by the cloud session that builds S79 (PR #512). Sources: docs/COMPOSER-V1.md
("The safe phrase": "Electron has no built-in Hello call, and the re-scout found no maintained
package; S79 needs a vetted native add-on (pin-and-scan) or stops and records options"), the npm
registry (`npm search` and `npm view`, read 2026-12-08), and Microsoft's
`Windows.Security.Credentials.UI.UserConsentVerifier` API.

## Blue's verdict (word for word)

None yet. Blue kept Windows Hello for the reset in 1.1 (2026-11-18; re-scout item 13 was No). The
row says a new native dependency in a credential path is his call, so this record takes none.

## Verdict

**BUILD FRESH, with no new dependency** (🤖 builder's default, D-090). `app/composer/windows-hello.js`
calls Windows' own consent API (`UserConsentVerifier.CheckAvailabilityAsync` and
`RequestVerificationAsync`, the PIN, face or fingerprint prompt) from Windows PowerShell 5.1, which
ships with Windows and can load Windows Runtime types. It runs a fixed script (no input, a fixed
message) through `-EncodedCommand`, resolved through `helper-programs.js` like Mako's other helpers,
with no shell. Only an exact `result:Verified` line passes; anything else refuses the reset.

Why not a package: every candidate is a native add-on (compiled code in the credential path) that
is new, single-maintainer, alpha, or unmaintained (table). Taking one is the "new native dependency
in a credential path" the row keeps for Blue. The OS API reached through a Windows component Mako
already uses needs no install, no install script and no pin. If Blue prefers a package, the verifier
is one injected function (`verifyHello` in `app/composer/safe-phrase.js`), so swapping it changes
one line in `app/main.js`.

## Options (registry facts verified with `npm view`, 2026-12-08)

| Option | Facts | Verdict |
|---|---|---|
| Windows' own API from Windows PowerShell 5.1 | No package. PowerShell 5.1 is part of Windows; Mako already resolves it (`helper-programs.js`). | **Taken** |
| `electron-windows-hello` 0.1.0 | MIT; one maintainer; first published 2026-10-15, 2 versions; native add-on ("window-owned" Hello for Electron). | Not taken: two months old, one maintainer, native code. Worth a look if step 111 shows the prompt behind Mako's window. |
| `@onekeyfe/electron-windows-hello` 44.0.2-alpha.1 | MIT; published 2026-10-16 by one company account; alpha. | Not taken: alpha. |
| `win-hello` 1.1.1 | MIT; one maintainer; 14 versions since 2025-07; builds with `node-gyp rebuild` at install (needs an install script and a compiler). | Not taken: an install-time build in the credential path (issue #210's install-script rule). |
| NodeRT `@nodert-win10-*/windows.security.credentials.ui`, `electron-windows-security` | Last published 2017 to 2022 (2025 for the wrapper); per-Windows-build packages. | Not taken: unmaintained. |
| `@varlock/native-helper-win32-x64` | A binary helper of another product (varlock). | Not taken: not a library for this. |

China-origin check: not applicable (no model or hosted AI in any option).

## Not verified

- That the prompt comes to the front when a PowerShell child of Mako asks for it. On Windows 11 a
  desktop app may need the window-handle form (`RequestVerificationForWindowAsync`, through
  `IUserConsentVerifierInterop`). CI can't show the prompt, so BLUE-CHECKLIST.md step 111 checks it
  once (a PC check under D-095: a credential guard no test can cover). If it fails, the follow-up
  is the window-handle call, or one of the add-ons above with Blue's word.
- Whether Windows' own voice typing (Win+H) can type into the phrase box: it arrives as key presses,
  which the box can't tell apart from typing.
