---
id: development/20260911-004-FEAT-detached-desktop-lifecycle/tests-and-docs
type: task
graph: development/20260911-004-FEAT-detached-desktop-lifecycle
title: Add lifecycle tests and update docs
description: 'Add lifecycle tests and update docs (status: Done, commit: 403352e)'
status: Done
links:
    - node: development/20260911-004-FEAT-detached-desktop-lifecycle/launcher-and-stop
      relationships:
        - depends-on
---

Go tests: stop path with a real child process (liveness check, SIGTERM, state file removal); launcher args construction and per-OS detachment flags; state helper round-trip is covered in desktop-state. Update .flow/data/content/manual/cli-reference.md Service and desktop section (background launch + stop + separate service/desktop instances). Acceptance: go test ./... green; docs match behavior.

## Result

- cmd/flow/desktop_test.go: 10 tests — launcher writes child args with --app-internal and waits for the state file; restart path stops the old instance first (Restarted message); stop probes liveness then SIGTERMs and waits for state removal; stale dead-PID state cleaned up with friendly not-running message; stop without app fails with 'desktop app is not running for <workspace>'; desktop stop ignores service state (gui-server.json untouched); desktop-app.json round-trip; fallback port picker finds free port and skips a busy default port; detach attrs non-nil.
- internal/execution/desktop_state_test.go: 4 tests — path layout, round-trip, missing-file error, remove semantics.
- cli-reference.md Service and desktop section documents background launch, restart, independence from service, and -g scope.
- end-to-end smoke test on a temp workspace: Started → state file {pid,port,url} → HTTP 200 on fallback port → Restarted → Stopped → state file gone → stop again errors 'not running'; child ran in its own process group (pgid differs from shell).
- Evidence: go build (default + -tags wails) clean; go vet clean; go test ./... 13 packages ok.