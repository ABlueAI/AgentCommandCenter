# OSS record: connected-apps tool list and guard (S99)

For: S99, "App choice, tool list and guard", the first half of connected apps (contract:
[docs/CONNECTED-APPS.md](../CONNECTED-APPS.md)). PR #699 adds docs/decisions/OSS-connector-profiles.md
with Blue's main source for the whole feature, gsong/ccmcp; this page records the pin-and-scan of the
two parts S99 ports, because #699 had not merged when S99 was built. Once both are on `main`, a
later PR may fold this page into that one.

## Verdicts

- **gsong/ccmcp: FORK, 🤖 builder's default (D-090).** Blue named ccmcp as the main source for
  connected apps: "Main OSS source for the switch: gsong/ccmcp, pinned and scanned first, with
  Claude Code's own switches underneath." (2026-12-22, his comment on PR #699). He gave no verdict
  word; FORK is the builder's, because this is a security path (D-126). The part:
  `src/selection-cache.ts` and its 21 tests, ported whole to `app/connector-profiles.js`; the
  file's header lists every change.
- **brendanlong/clawed-abode: FORK, 🤖 builder's default (D-090).** The source was named in the
  S99 task Blue's main chat relayed on 2026-12-22 (not verified as typed by Blue); FORK is the
  builder's, for the same reason. The part: `src/lib/mcp-tool-filter.ts` and its 11 tests,
  ported unchanged (zod schema included; zod 4.6.7 is already a direct dependency of `app/`) to
  `app/connector-policy.js`, wrapped so an app Mako doesn't list is refused.
- No npm install of either project: both parts are ported by hand, pinned and credited
  (THIRD-PARTY-NOTICES.md, LICENSES/).

## Pin-and-scan (2026-12-22, cloud session)

| | gsong/ccmcp | brendanlong/clawed-abode |
|---|---|---|
| Pin (verified: `git clone`, checkout, `git log -1`, 2026-12-22) | `d95db761fc769f2a7efa97babd2a041a6bab465f` (tag `v1.4.4`, `git tag --points-at`) | `93c5610eea4bbc586e16886b1de5f1f31f14759e` (no tag) |
| Licence (verified: `LICENSE` at the pin) | MIT, Copyright (c) 2025 George Song | MIT, Copyright (c) 2026 Brendan Long |
| Part taken | `src/selection-cache.ts` (+ `src/constants.ts` names) and `src/__tests__/selection-cache.test.ts` (21 tests) | `src/lib/mcp-tool-filter.ts` and `src/lib/mcp-tool-filter.test.ts` (11 tests) |
| Install scripts (verified: `package.json` at the pin) | none | `postinstall: prisma generate`, `prepare: husky`; irrelevant: nothing installed, only the two files ported by hand |
| SkillSpector 2.13.7 (`c323ad4`, `--no-llm`, `env -i`; verified: `llm_requested: false`, empty `inference_usage`), whole repo | risk 86, `DO_NOT_INSTALL`, 2 HIGH, both in `specs/user-interface.md` (not taken) | risk 100, `DO_NOT_INSTALL`, 75 HIGH, none in the part taken (the part's own scan is clean) |
| SkillSpector, the part taken | risk 0, no issues, but **partial** (33% coverage: its TypeScript parse limit), so not a pass by itself; every ported line read by hand | risk 0, `SAFE`, no issues, 100% coverage |
| China-origin check (verified: `git grep` for Qwen, GLM, DeepSeek, Kimi, Doubao, MiniMax, Moonshot, Zhipu, Baichuan, Ernie, Hunyuan, DashScope and similar) | no match | no match (one binary favicon byte match) |
| AI model in the part | none (file I/O and hashing) | none (string matching) |
| Maintainer's location | not verified (this session can't read GitHub user profiles) | not verified |
