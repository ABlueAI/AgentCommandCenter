#!/usr/bin/env bash
# Create an isolated git worktree + branch for a parallel agent.
# Run from inside the repo you want to work on.
# Usage: ./new-agent.sh <task-slug> [base-branch]
#   ./new-agent.sh search-bar
#   ./new-agent.sh hotfix-login develop
set -euo pipefail

task="${1:?Usage: ./new-agent.sh <task-slug> [base-branch]}"
base="${2:-main}"

# The same task-name rule the app applies (app/task-name.js, its characters, length and device names): lowercase letters, digits, dash and
# underscore, not starting with a dash, at most 64 characters. Letters are spelled out so the check
# doesn't depend on the locale's collation order.
task_chars='abcdefghijklmnopqrstuvwxyz0123456789_'
if [ "${#task}" -gt 64 ] || ! [[ "$task" =~ ^[${task_chars}][${task_chars}-]*$ ]]; then
  echo "Task name may contain only lowercase letters, digits, dash and underscore, must not start with a dash, and must be at most 64 characters: '$task'" >&2
  exit 1
fi
case "$task" in
  con|prn|aux|nul|com[0-9]|lpt[0-9])
    echo "Task name '$task' is a Windows reserved device name, so Git cannot create the branch agent/$task. Choose another name." >&2
    exit 1 ;;
esac
# The base is passed to Git as a revision: refuse one Git could read as an option, or one with spaces
# or control characters.
if [ -z "$base" ] || [ "${base#-}" != "$base" ] || [[ "$base" =~ [[:space:][:cntrl:]] ]]; then
  echo "Base must be a branch, tag or commit name, not starting with a dash and without spaces: '$base'" >&2
  exit 1
fi

repo_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
[ -n "$repo_root" ] || { echo "Not inside a git repository. cd into your project repo first." >&2; exit 1; }

repo_name="$(basename "$repo_root")"
branch="agent/$task"
worktree_path="$(dirname "$repo_root")/${repo_name}-${task}"

[ -e "$worktree_path" ] && { echo "Worktree path already exists: $worktree_path" >&2; exit 1; }

git worktree add -b "$branch" "$worktree_path" "$base"

echo
echo "Agent worktree ready:"
echo "  Folder: $worktree_path"
echo "  Branch: $branch  (off $base)"
echo
echo "Next:"
echo "  cd \"$worktree_path\""
echo "  claude"
