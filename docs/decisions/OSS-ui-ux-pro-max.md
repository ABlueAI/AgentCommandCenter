# OSS record: UI UX Pro Max (issue #734, S14's follow-up)

Written 2026-12-23 by Mako worker C, a scheduled Claude cloud session as `ABlueAgent` (PR for
issue #734), in the AGENTS.md OSS shape.

## Need

Design rules and checks for the agents that build Mako's UI (docs/DESIGN-BRIEF-1.1.md section 10):
searchable local guidance on style, colour, type, UX and accessibility, read by Claude Code as a
project skill.

## Option

**nextlevelbuilder/ui-ux-pro-max-skill**, its core skill folder `.claude/skills/ui-ux-pro-max/`
only. Blue named it ("make sure we use UI UX Pro Max as well.", quoted in docs/DESIGN-BRIEF-1.1.md
section 10, and his tick on the 2026-11-16 decision sheet below), so adopting it is the
default (AGENTS.md "Engineering rules"). No other option was searched for.

## Verdict

**ADOPT**, the core skill folder only. Blue's decision sheet, 2026-11-16 (docs/DECISIONS.md):
"**UI UX Pro Max: the core skill folder only, pinned at `4f2dbb6`.**" | "Ticked." The design brief
quotes him: "make sure we use UI UX Pro Max as well." Upstream's plugin (`.claude-plugin/`),
command-line tool (`cli/`) and top-level `stack/` folder are not installed (design brief section
10; builder's reading: "`stack` folder" there means upstream's top-level `stack/`, which holds its
own `.mcp.json` and `package.json`; the skill's `data/stacks/` CSV files are part of the core
folder and ship).

## Pin

- Commit `4f2dbb67e64969a9a30ab00742f2d55d66ddec2b` (verified: `git rev-parse 4f2dbb6^{commit}` on a
  fetch of `https://github.com/nextlevelbuilder/ui-ux-pro-max-skill`, 2026-12-23; dated
  2026-11-08, "feat: add IME-safe Enter shortcut guidance (#562)").
- Folder tree `d69b734e576aa6b430bc11a435aa11d29bc92c8e`
  (`git rev-parse 4f2dbb6:.claude/skills/ui-ux-pro-max`): 75 files, all mode 100644, none holding a
  carriage return. `app/ui-ux-pro-max-pin.json` lists each file's blob hash, and
  `app/ui-ux-pro-max-pin.test.js` rebuilds that tree hash from the list and checks every file
  against it, so this one value proves the whole folder.
- **One local change:** `SKILL.md`'s search command is rooted at the repository
  (`.claude/skills/ui-ux-pro-max/scripts/search.py`) instead of `${CLAUDE_PLUGIN_ROOT}/...`,
  which only a plugin install sets. So the command works from the repository or worktree root, not
  from a subfolder: a session that has changed folder gets Python's own "can't open file" error.
  Upstream's sentence "do not assume a particular working directory" is left as it is, since the
  pin allows no other change.

## Pin-and-scan (2026-12-23)

- **Licence:** MIT, "Copyright (c) 2024 Next Level Builder" (upstream `LICENSE` at the pin, copied
  as `LICENSES/MIT-ui-ux-pro-max.txt`).
- **What runs:** the shipped scripts (`core.py`, `design_system.py`, `reasoning_contract.py`,
  `search.py`, `validate_data.py`) import the Python standard library only (`urllib.parse` is the
  only `urllib` part), open no network connection, start no process and call no model. The one
  environment variable read is `COLORTERM`. `--persist` writes only under `--output-dir`, with
  names cut to `[a-z0-9_-]`, and never overwrites without `--force`. `SKILL.md` grants no tool (no
  `allowed-tools`); each run is a Bash call that asks for permission as usual.
- **Upstream's tests** (`scripts/tests/`, shipped as part of the folder, not run by Mako's CI):
  157 tests on the pinned folder, 153 pass. 4 modules fail to import because they look for
  upstream's repository-level scripts, which are outside the core folder. Those 4 walk up every
  parent folder of the checkout looking for such a script and would run the first one found, and
  `test_ime_composition.py` runs `node -e` on a snippet from `data/ux-guidelines.csv`. So **don't
  run upstream's Python tests from a Mako checkout**; the pin test is Mako's check.
- **China-origin check:** a search of every file in the folder for Qwen, DeepSeek, GLM, Kimi,
  Doubao, Moonshot, Zhipu, Baichuan, MiniMax, ERNIE, Tongyi, Hunyuan, iFlytek and the companies
  behind them finds nothing but unrelated words (a font name, "sparkle", an email client called
  Spark). The skill calls no model; it runs in whatever Claude Code session loads it.
- **Unpinned installs in the data:** `data/stacks/shadcn.csv`, `astro.csv` and `vue.csv` advise
  `npx shadcn ...`, `npx astro add ...` and `npx nuxi ...`. Mako uses none of those stacks; an agent
  that reads such advice installs nothing without the pin-and-scan step, as for any other tool.
- **SkillSpector 2.13.7, static** (`--no-llm`, run under `env -i` with only `PATH` and a scratch
  `HOME`, no provider credentials; the scanner's pin is in docs/decisions/OSS-ecc.md, "Scanner
  re-pinned"; installed from tag `v2.13.7`, commit `c323ad4c43e3c8f2de051572cc25b2711d11e648`, into
  a throwaway virtual environment) on a clean extract of the folder as shipped (`SKILL.md` with the
  local change):
  - The report's verdict: risk score 100, "CRITICAL", **"DO_NOT_INSTALL"**, highest finding HIGH.
    `llm_requested: false`, `llm_available: false`, empty `inference_usage`.
  - **69 findings: 12 HIGH, 56 MEDIUM, 1 LOW.** Every one was read; each is a keyword match in
    design advice or in upstream's tests, not something the skill does:
    - HIGH PE3 "Credential Access" (6): the word "keychain" in a product keyword list
      (`data/products.csv` line 112), and advice about `.env` files and `API_SECRET` in
      `data/stacks/nextjs.csv` line 38. Advice text, read by no code.
    - HIGH OH1 "Unvalidated Output Injection" (2): `dangerouslySetInnerHTML` named in React and
      Next.js advice (`data/react-performance.csv` line 29, `data/stacks/nextjs.csv` line 51).
    - HIGH MP3 "Memory Manipulation" (2): "clear context" in JavaFX advice
      (`data/stacks/javafx.csv` line 9) and "overwrite rule" in an upstream test
      (`scripts/tests/test_core.py` line 294).
    - HIGH P1 "Instruction Override" (1): "Override system" in a touch-target-size guideline
      (`data/ux-guidelines.csv` line 25): platform sizes, not steering.
    - HIGH E2 "Env Variable Harvesting" (1): `dict(os.environ)` in an upstream test that builds a
      child process's environment (`scripts/tests/test_catalog_refresh.py` line 70).
    - MEDIUM RP1 (12): the unpinned `npx` advice above. MEDIUM E1 (24), EA2 (9), AST3 (4), AST4 (5),
      LP3 (1), TM3 (1) and LOW PE1 (1): phrases such as "no confirmation" and "without checking"
      in UX advice about what *not* to do, and code patterns in the scripts and tests already
      covered under "What runs".
  - **Coverage: partial**, 63 of 75 files fully inspected and 12 partly, none uninspected. 16
    references in `SKILL.md` name files the skill writes at run time (`design-system/...`);
    9 CSV files hit the static parser's limit; 3 (`data/products.csv`, `data/stacks/avalonia.csv`,
    `data/stacks/uno.csv`) were marked "obfuscated instruction text could not be fully evaluated".
    A manual check of those 3 found no invisible or format characters, and no encoded text: their
    only long unbroken runs are an Avalonia API name list
    (`OpenFilePickerAsync/SaveFilePickerAsync/OpenFolderPickerAsync`) and a docs URL path.
  - A first scan of a copy that held `__pycache__` files from the test run found 40 more HIGH
    findings, all in those compiled files; they are not shipped (`.gitignore` has `__pycache__/`)
    and the clean rescan above is the result.

**Result: not a pass, by the scanner rule.** No finding is real on a manual read, but the scanner
says "DO_NOT_INSTALL" and the scan is partial, and docs/PLAN-1.1.md ("S68 to S72 details") says a
partial scan "is reported to Blue and never counted as a pass", as for Obsidian Skills
(docs/decisions/OSS-obsidian-skills.md). So the install's PR waits for Blue's word.
**Recommendation: accept**, because every HIGH finding is advice text or an upstream test, the
partly inspected files are data that a manual check cleared, and the pin test locks the bytes that
were scanned.

## A later re-pin

Repeat every step above on the new commit, rebuild `app/ui-ux-pro-max-pin.json` from upstream's
tree, and keep the one `SKILL.md` change. The pin test's import tripwire flags new network or
process code, but the scan is the gate.
