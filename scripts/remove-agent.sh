#!/usr/bin/env bash
# Remove an agent's worktree once its work is merged.
# The branch agent/<task> is left intact; delete it manually when you're sure.
# Usage: ./remove-agent.sh <task-slug> [--force]
set -euo pipefail

task="${1:?Usage: ./remove-agent.sh <task-slug> [--force]}"
force="${2:-}"
if [ -n "$force" ] && [ "$force" != "--force" ]; then
  echo "Unknown option: '$force'. Usage: ./remove-agent.sh <task-slug> [--force]" >&2
  exit 1
fi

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

repo_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
[ -n "$repo_root" ] || { echo "Not inside a git repository. cd into your project repo first." >&2; exit 1; }

repo_name="$(basename "$repo_root")"
worktree_path="$(dirname "$repo_root")/${repo_name}-${task}"

[ -e "$worktree_path" ] || { echo "No worktree found at: $worktree_path" >&2; exit 1; }

if [ "$force" = "--force" ]; then
  git worktree remove --force "$worktree_path"
else
  git worktree remove "$worktree_path"
fi

echo "Removed worktree: $worktree_path"
echo "Branch agent/$task still exists. When you're sure it's merged, delete it with:"
echo "  git branch -d agent/$task"
