# S35: minting GitHub App tokens for agent panes (`mako-token`)

2026-12-06, PR #170 (S35). `mako-token` (`app/mako-token/`) is a new credential subsystem: it turns
the `mako-agents` GitHub App's private key into a 1-hour installation token for this one repository,
for git's credential helper and the `gh` shim (docs/MAKO-TOKEN.md). AGENTS.md "Engineering rules"
asks for this record ("OSS first") before a new subsystem is built, and forbids loose code fragments
in credential paths.

## Verdict

🤖 builder's default (D-090): **ADOPT** `@octokit/auth-app` 8.3.1, whole. Blue's merge of PR #170
approves it; if he says otherwise on the PR, his words go here instead, quoted word for word. Blue
decided the GitHub App itself (2026-11-10 and 2026-11-11, docs/PLAN-1.1.md "S35 details"); he did not
name a library (builder's reading of the S35 details and the PR history).

## What the subsystem needs

From the App ID, the installation ID and the private key: sign a short-lived App JWT (RS256), call
`POST /app/installations/{id}/access_tokens` with a repository and permission list, and return the
token with its `expires_at`. It runs in a short-lived Node process on Windows, opens the key only
when a new token is needed, and must refuse visibly, never fall back to another login.

## Options

| Option | What it is | For | Against | Verdict |
|---|---|---|---|---|
| `@octokit/auth-app` 8.3.1 | The official Octokit library for GitHub App authentication, MIT, repository `github.com/octokit/auth-app.js` (verified: `npm view`, 2026-12-06). | Does the JWT and the installation-token exchange, including repository and permission narrowing, as one maintained library; no code of ours signs or parses tokens. | A new runtime dependency with 15 transitive packages. | **ADOPT** |
| `universal-github-app-jwt` alone, plus our own HTTPS call | The JWT signer `@octokit/auth-app` itself uses. | Fewer packages. | The token exchange, its error handling and narrowing would be hand-written in a credential path: the loose fragment the rule forbids. | Not chosen |
| Hand-written JWT with Node's `crypto` | `crypto.sign` plus `https`. | No dependency. | Same as above, and more of it. | Not chosen |
| `actions/create-github-app-token` | GitHub's Action that mints the same token. | Official. | Runs only inside GitHub Actions, not on Blue's PC. | Not chosen |
| A `gh` extension that mints App tokens | Third-party Go binaries. | Ready-made CLI. | Not official; a native binary from an outside maintainer in the credential path; still needs the key-store, cache and narrowing around it. | Not chosen |

## Pin and scan

- **Pinned exactly:** `app/package.json` has `"@octokit/auth-app": "8.3.1"`, and
  `app/quick-links-integration.test.js` pins the lockfile integrity of it and each of its 15
  transitive packages, so any other dependency change fails CI. The registry's integrity for 8.3.1
  equals the pinned one,
  `sha512-XHWxZsF4mvGTQCv7AOxgby9t9OjVO19FBuKq+QmyBxFrf+B2hR/P5j/MTF8g95bITf8cRtR17KIXThpFNqiKbg==` (verified: `npm view @octokit/auth-app@8.3.1 dist.integrity`, 2026-12-06).
- **Licences:** MIT for all, except `universal-user-agent` (ISC) (verified: `app/package-lock.json`).
- **Install scripts:** none in the 16 packages (verified: no `hasInstallScript` in their lockfile
  entries).
- **China-origin check:** passes. The packages are an HTTP and JWT library and call no model or
  hosted AI; the Octokit packages are maintained by the Octokit project under GitHub
  (builder's reading of the repository URL; not verified beyond it).

## How the result is checked

`app/mako-token.test.js` and `app/mako-token-shim.test.js` drive the minter with a fake GitHub
(repository and permission narrowing, identity checks on every mint, expiry on an injected clock,
offline and renewal failure, no fallback). Not covered by CI: a real App and a real token, which
BLUE-CHECKLIST.md step 101 Part D checks on Blue's PC.
