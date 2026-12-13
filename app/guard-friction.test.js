'use strict';
// Run: node app/guard-friction.test.js
//
// Guard hardening on main: the commands agents run every day still pass the account guard, the path
// fence and the page reader's check. Uses the tracked files, or the copies in MAKO_GUARD_UNDER_TEST
// (app/guard-break-it.test.js's control run).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const UNDER_TEST = process.env.MAKO_GUARD_UNDER_TEST;
const FILES = UNDER_TEST
  ? { guard: path.join(UNDER_TEST, 'account-guard.js'), fence: path.join(UNDER_TEST, 'fence-write.js'), page: path.join(UNDER_TEST, 'page-reader.js') }
  : { guard: path.join(REPO, '.claude', 'hooks', 'account-guard.js'), fence: path.join(REPO, 'scripts', 'hooks', 'fence-write.js'), page: path.join(__dirname, 'page-reader.js') };
const guard = require(FILES.guard);
const page = require(FILES.page);

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) passed++;
  else { failed++; process.stderr.write(`  x FAIL: ${label}\n`); }
}

const OWN = 'claude/topic';
function gitStub(args) {
  if (args.includes('symbolic-ref')) return `${OWN}\n`;
  if (args.includes('get-url')) return 'https://github.com/o/r.git\n';
  return '';
}
const SOURCES = { git: gitStub, openPulls: () => [], gitAlias: () => ({ none: true }) };
function decide(tool, command, login) {
  return guard.decide({ tool_name: tool, tool_input: { command }, cwd: os.tmpdir() }, () => ({ login }), SOURCES);
}

// Allowed under every login: reading, local git work, tests.
const ANY_LOGIN = {
  Bash: [
    'git status', 'git log --oneline -5', 'git diff --stat origin/main...HEAD', 'git show HEAD --stat',
    'git add -A', "git commit -m \"$(cat <<'EOF'\nFix: a thing\n\nBody text.\nEOF\n)\"", 'git fetch origin main',
    'git merge --no-edit FETCH_HEAD', 'git checkout -b claude/topic', 'git stash list', 'git branch -a',
    'git rev-parse HEAD', 'git merge-tree --write-tree --name-only --no-messages origin/main HEAD',
    'gh pr view 5', 'gh pr list --state open', 'gh pr checks 5', 'gh pr diff 5', 'gh issue view 7',
    'gh api repos/{owner}/{repo}/pulls/5', "gh api 'repos/o/r/issues?state=open&per_page=100'",
    'gh api user --jq .login', 'gh api repos/o/r/pulls/5/comments --jq ".[].body"',
    'gh api -X POST repos/o/r/issues/5/comments -f body=Thanks', 'gh api -X POST repos/o/r/issues/5/labels -f "labels[]=needs-blue"',
    'gh api -X POST repos/o/r/issues -f title=Something -f body=x', 'gh api -X PATCH repos/o/r/issues/comments/9 -f body=x',
    'gh api -X POST repos/o/r/pulls/5/ccr/ready_for_review', 'gh api repos/o/r/actions/runs?per_page=5',
    'for n in 1 2; do gh api "repos/o/r/pulls/$n/files" --jq ".[].filename"; done',
    'npm test', 'npm ci', 'node scripts/brain.js brief', 'node .claude/hooks/account-guard.test.js',
    'node app/run-tests.js', 'python3 -c "print(1)"', "node -e \"console.log('ok')\"",
    '"$CLAUDE_PROJECT_DIR/scripts/x.sh"', 'cd app && npm test', 'ls -la', 'cat README.md | head -20',
    'grep -rn "git push" docs | head', 'echo "run gh pr merge only as Blue"', 'printf "%s\\n" "$HOME"',
    'for f in app/*.test.js; do node "$f"; done', 'mkdir -p /tmp/x && cp a.txt /tmp/x/', 'rm -rf node_modules/.cache',
    'gh -R "$REPO" pr list', 'gh pr view "$N" --repo o/r', "gh api graphql -f query='query($owner: String!) { viewer { login } }'",
    "gh api repos/o/r/pulls --jq '.[] | {number, title}'", 'curl -sf https://api.github.com/repos/o/r',
    "node -e \"console.log(process.argv[2] || 'none')\"", "python3 -c \"print('%x' % 255)\"", 'gh auth status',
    'timeout 60 npm test', 'nice -n 5 node scripts/brain.js brief', 'gh api repos/o/r/actions/workflows',
    // Review run 2: everyday forms next to the new refusals.
    "GIT_PAGER=cat git log -1",
    "GIT_EDITOR=true git rebase --continue",
    "git -c credential.helper= fetch origin",
    "git -c core.autocrlf=false status",
    "sudo apt-get install -y jq",
    "time npm test",
    "curl -sSfL https://example.com/x.tgz -o x.tgz",
    "curl -s \"$URL\" -o out.json",
    "curl -fsSL https://api.github.com/repos/o/r",
    "cmd //c ver",
    "cmd /c echo hi",
    "gh api repositories/123",
    "ruby -e 'puts 1'",
    "git log --oneline | head -5; python3 -c 'print(1)'",
    "npm test 2>&1 | tail -20",
    // Review run 3: everyday forms next to the new refusals.
    "node -v && npm ls | head -5",
    "python3 --version; git log | head",
    "bash --version | head -1",
    "git rebase -x 'npm test' HEAD~3",
    "git bisect run npm test",
    "git submodule foreach --recursive git status",
    "git config core.pager less",
    "git config user.name 'A B'",
    "git fetch origin main",
    "perl -ne 'print if /x/' notes.txt",
    "wget -q -O - https://example.com",
    "curl -d x https://example.com/a",
    "docker run --rm -v \"$PWD:/w\" node npm test",
    "npm run build -- --flag \"$X\"",
    "npm version patch -m 'Bump to %s'",
    "env FOO=1 node x.js",
    "export FOO=1",
    "set -euo pipefail",
    "declare -A m",
    "printenv HOME",
    "git rev-parse --git-dir 2>/dev/null",
    "cat .git/config 2>/dev/null; git remote -v",
    "sed -n 's/^version: //p' package.json",
    "sed 's/^ *//' f",
    "curl -s -w '%{http_code} %{time_total}' https://example.com",
    "perl -a -n -e 'print $F[0]' < f | sort",
    "cat f | perl -ne 'print if /x/'",
    "python3 -m http.server 8000",
    "python3 -m pytest -q",
    "python3 -W ignore script.py",
    "node --require ts-node/register app.ts",
    "bash -o pipefail -c 'npm test | tee out.txt'",
    "bash -e scripts/build.sh",
    "git -c color.ui=never lfs ls-files",
    "git commit -m 'Note GIT_EDITOR usage'",
    "ssh host \"cd $DIR && make\"",
    "node -e \"console.log(process.argv)\"",
    "git rebase --exec 'npm test' HEAD~2",
    "git rebase --continue",
    "node -e \"console.log(process.env.PATH)\"",
    "python3 -c 'import os; print(os.environ.get(\"HOME\"))'",
    "node -e \"fetch('http://localhost:3000').then(r => console.log(r.status))\"",
    "python3 -c 'import json,sys; print(json.load(sys.stdin)[\"x\"])' < a.json",
    "node -p \"require('./package.json').version\"",
    "git -c color.ui=never log --oneline -5",
    "git -c user.name=x -c user.email=y@z.invalid commit -m msg",
    "git -c core.quotepath=off status",
    "git -c core.pager=cat log -3",
    "git -c init.defaultBranch=main init",
    "git fetch --prune origin",
    "git grep -n foo",
    "git commit -m 'Fix EDITOR docs'",
    "echo $EDITOR; git status",
    "export GIT_PAGER=cat; git log -3",
    "GIT_PAGER=cat git log -3",
    "cat .git/config && git status",
    "git log > out.txt",
    "bash -x scripts/build.sh",
    "python3 -i script.py",
    "docker run --rm -v \"$PWD:/w\" -w /w node:20 npm run build",
    "docker exec \"$CID\" npm run test",
    "npm --prefix \"$DIR\" run build",
    "docker run -v \"$PWD:/w\" -p 3000:3000 img",
    "cargo test --manifest-path \"$M\" -p core",
    "dotnet build \"$PROJ\" -c Release",
    "npx -c 'npm test'",
  ],
  PowerShell: [
    'git status', 'git log --oneline -5; git status', 'git diff --stat', 'gh pr view 5', 'gh pr checks 5',
    "Get-Content build.ps1 | Select-String 'git push'", "Select-String -Path scripts\\*.ps1 -Pattern 'git push'",
    "Write-Host 'deploy notes: git, push later'", '$x = 1; Write-Output $x', 'npm test', 'Get-ChildItem -Recurse app',
    "Invoke-Pester -Path scripts -Output Detailed", 'node scripts/brain.js brief',
    'foreach ($n in 1, 2) { gh api "repos/o/r/pulls/$n/files" --jq ".[].filename" }', 'gh pr view $n',
    "gh api graphql -f query='query($owner: String!) { viewer { login } }'", "gh api repos/o/r/pulls --jq '.[] | {number, title}'",
    "[IO.File]::ReadAllText('README.md')", "$env:PATH = 'C:\\tools;' + $env:PATH; git status", 'Get-ChildItem *.md',
    'Invoke-RestMethod -MaximumRedirection 2 https://api.github.com/repos/o/x-mirror', "& 'C:\\Program Files\\nodejs\\node.exe' -v",
    'gh -R "$repo" pr list',
    // Review run 2: everyday expressions and forms next to the new refusals.
    "if (!(Test-Path $p)) { mkdir $p }",
    "while (!$done) { $done = $true }",
    "$i = 0; ++$i; -$i",
    "$sha=$(git rev-parse HEAD); echo $sha",
    "$x=$env:PATH",
    "for ($i=$start; $i -lt 3; $i++) { echo $i }",
    "$n = 5; gh pr view $n",
    "Invoke-RestMethod -Uri https://api.github.com/repos/o/r -Headers @{Accept='application/json'}",
    "cmd /c dir",
    // Review run 3: everyday forms next to the new refusals.
    "$a = [ordered]@{ x = 1 }; $a.x",
    "1..5 | ForEach-Object { $_ }",
    "$list = New-Object System.Collections.ArrayList",
    "[CmdletBinding()] param([string]$Name)",
    "$n = '5' -as [int]",
    "$a = @(1,2); $a[0]",
    "'abc' -match '[0-9]+'",
    "Write-Host 'done'",
    "$p = $env:PATH",
    "${env:PATH}",
    "Get-Date -UFormat '%Y-%m-%d %H:%M'",
    "$out = Join-Path $PSScriptRoot 'x.txt'; Set-Content $out 'x'",
    "Get-ChildItem *.md | ForEach-Object { (Get-Content $_) -replace 'a','b' | Set-Content $_ }",
    "Get-ChildItem *.md | ForEach-Object { Set-Content $_.FullName 'x' }",
    "$t = New-TemporaryFile; Set-Content $t x",
    "Get-ChildItem | ForEach-Object -Process { $_.Name }",
    "1..3 | % { $_ * 2 }",
    "$a = 7 % 3",
    "foreach ($i in 1..3) { $i }",
    "Set-Content -Path dist\\x.txt -Value 'x'",
    "New-PSDrive -Name W -PSProvider FileSystem -Root C:\\work",
    "[Environment]::GetEnvironmentVariable('PATH')",
    "[Environment]::SetEnvironmentVariable('FOO', 'bar')",
    "Get-ChildItem $dir -r",
    "Get-ChildItem | % Name",
    "Get-ChildItem | ForEach-Object FullName",
    "$files | % { $_.Name }",
    "$out = 'build\\out.txt'; Set-Content $out 'x'",
    "Set-Content -Path (Join-Path $PSScriptRoot 'x.txt') -Value 'x'",
    "Set-Content \"$dir\\x.txt\" 'x'",
    "New-Item -ItemType Directory -Force -Path dist",
    "Out-File -FilePath $log -InputObject 'x'",
    "Set-Location $PSScriptRoot; npm test",
    "[IntPtr]::Size",
    "$sw = [Diagnostics.Stopwatch]::StartNew(); $sw.Elapsed",
    "$Host.UI.RawUI.WindowTitle = 'x'",
    "$env:GIT_PAGER = 'cat'; git log -3",
    "Set-Content -Path (Join-Path $PSScriptRoot 'x.txt') -Value 'x'",
  ],
};

// Allowed under an agent login, refused under Blue's own (the login rule).
const AGENT_ONLY = {
  Bash: [`git push origin ${OWN}`, `git push -u origin ${OWN}`, 'git push', `cd .. && git push origin ${OWN}`, `git -C sub push origin ${OWN}`,
    'gh pr create --fill', 'gh pr ready 5', `timeout 60 git push origin ${OWN}`],
  PowerShell: [`git push origin ${OWN}`, `cd ..; git push origin ${OWN}`, `cd..; git push origin ${OWN}`, `Set-Location ..; git push origin ${OWN}`,
    'gh pr create --fill', 'gh pr ready 5'],
};

let n = 0;
for (const [tool, list] of Object.entries(ANY_LOGIN)) {
  for (const command of list) {
    n++;
    for (const login of ['ABlueAgent', 'ABlueAI']) {
      const v = decide(tool, command, login);
      assert(v.exitCode === 0, `friction ${n} (${tool}, ${login}) passes: ${JSON.stringify(command)} -> ${String(v.stderr || '').split('\n')[0]}`);
    }
  }
}
for (const [tool, list] of Object.entries(AGENT_ONLY)) {
  for (const command of list) {
    n++;
    const agent = decide(tool, command, 'ABlueAgent');
    assert(agent.exitCode === 0, `friction ${n} (${tool}, ABlueAgent) passes: ${JSON.stringify(command)} -> ${String(agent.stderr || '').split('\n')[0]}`);
    const blue = decide(tool, command, 'ABlueAI');
    assert(blue.exitCode === 2, `friction ${n} (${tool}, ABlueAI) still gets the login rule`);
  }
}

// The hook process with an ordinary command.
{
  n++;
  const r = spawnSync(process.execPath, [FILES.guard], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: os.tmpdir() }),
    encoding: 'utf8', timeout: 30000, env: { ...process.env, MAKO_ACCOUNT_GUARD_SELFTEST: '' },
  });
  assert(r.status === 0 && r.stderr === '', `friction ${n}: the hook exits 0, silent`);
}

// The path fence with ordinary paths.
{
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mako-guard-friction-'));
  process.once('exit', () => fs.rmSync(sandbox, { recursive: true, force: true }));
  fs.mkdirSync(path.join(sandbox, 'sub'));
  fs.writeFileSync(path.join(sandbox, 'notes.txt'), 'x');
  for (const p of ['notes.txt', 'sub/new.txt', './report.md', path.join(sandbox, 'notes.txt'), 'name~with-tilde.md', 'cost-100%.md']) {
    for (const tool of ['Read', 'Write']) {
      n++;
      const r = spawnSync(process.execPath, [FILES.fence], {
        input: JSON.stringify({ cwd: sandbox, tool_name: tool, tool_input: { file_path: p, ...(tool === 'Write' ? { content: 'x' } : {}) } }),
        encoding: 'utf8', timeout: 30000, env: { ...process.env, BLUE_HELM_CONTROLLED_WEBFETCH_MODE: 'disabled', BLUE_HELM_FENCE_LOG_DIR: '' },
      });
      assert(r.status === 0, `friction ${n} (${tool} ${JSON.stringify(p)}) passes the fence (got ${r.status}: ${r.stderr})`);
    }
  }
}

(async () => {
  n++;
  const r = await page.resolvePageUrl('https://www.reddit.com/r/test/', async () => [{ address: '151.101.1.140', family: 4 }, { address: '2a04:4e42::396', family: 6 }]);
  assert(r.ok === true && r.address === '151.101.1.140', `friction ${n}: a public page passes the page reader's check`);
  process.stdout.write(`(${n} friction cases)\nguard-friction: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { process.stderr.write(`guard-friction: crashed: ${e && e.stack}\n`); process.exit(1); });
