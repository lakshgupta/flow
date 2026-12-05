#!/usr/bin/env bash
#
# Taskfile temp guard.
#
# A command run renders its Taskfile to
# .flow/tmp/taskfiles/taskfile-<pid>-<random>.yml and removes it when the run
# ends; a sweep reclaims the ones whose writer died. That directory is the only
# place a generated Taskfile belongs, so one appearing anywhere else means a
# hardcoded temp path or a run writing outside the workspace.
#
# Age is part of the check: a fresh file elsewhere may belong to a run that is
# still in flight, while one older than a day cannot. Files inside .flow/tmp are
# excluded, since that is where the sweep is meant to clean up, and vendored or
# VCS directories are skipped so the scan stays cheap.
#
# Run: make check-taskfile-temps

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MAX_AGE_MINUTES=1440

leaked="$(
  find "$ROOT_DIR" \
    \( -name .git -o -name node_modules -o -path "$ROOT_DIR/.flow/tmp" \) -prune -o \
    -type f \( -name 'taskfile-*.yml' -o -name 'taskfile-*.yaml' \) \
    -mmin +"$MAX_AGE_MINUTES" -print
)"

if [[ -n "$leaked" ]]; then
  echo "Taskfile temp guard failed: generated Taskfiles older than a day outside .flow/tmp:" >&2
  while IFS= read -r path; do
    echo "  ${path#"$ROOT_DIR"/}" >&2
  done <<< "$leaked"
  echo "Runs write these under .flow/tmp/taskfiles; delete them, then find out why a run wrote there." >&2
  exit 1
fi

echo "Taskfile temp guard passed"
