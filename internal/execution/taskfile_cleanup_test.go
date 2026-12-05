package execution

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/lex/flow/internal/proc"
)

// TestSweepStaleTaskfilesRemovesOrphansOfDeadWriters covers the common crash
// case: a killed run leaves a freshly written Taskfile, so age cannot identify
// it — the pid of the writer can.
func TestSweepStaleTaskfilesRemovesOrphansOfDeadWriters(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	orphan := filepath.Join(dir, fmt.Sprintf("taskfile-%d-123456.yml", findDeadPID(t)))
	if err := os.WriteFile(orphan, []byte("version: '3'\n"), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	if removed := sweepStaleTaskfiles(dir); removed != 1 {
		t.Fatalf("sweepStaleTaskfiles() = %d, want 1 for a dead writer's Taskfile", removed)
	}
	if _, err := os.Stat(orphan); !os.IsNotExist(err) {
		t.Fatalf("orphaned Taskfile survived the sweep: %v", err)
	}
}

// TestSweepStaleTaskfilesKeepsLiveAndFreshWrites covers the safety side: a
// running process's Taskfile stays put even though it is fresh, and a file
// whose writer cannot be identified is only reclaimed once it is old, so a
// concurrently running older binary is never disturbed.
func TestSweepStaleTaskfilesKeepsLiveAndFreshWrites(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	live := filepath.Join(dir, fmt.Sprintf("taskfile-%d-1.yml", os.Getpid()))
	unidentified := filepath.Join(dir, "taskfile-abc123.yml")
	for _, path := range []string{live, unidentified} {
		if err := os.WriteFile(path, []byte("version: '3'\n"), 0o644); err != nil {
			t.Fatalf("WriteFile(%s) error = %v", path, err)
		}
	}

	if removed := sweepStaleTaskfiles(dir); removed != 0 {
		t.Fatalf("sweepStaleTaskfiles() = %d, want 0 for a live writer and a fresh unidentified file", removed)
	}
	for _, path := range []string{live, unidentified} {
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("Taskfile %s was removed: %v", path, err)
		}
	}
}

// TestSweepStaleTaskfilesReclaimsOldFilesByAge covers the fallback for files
// whose writer is unknown or whose liveness cannot be checked: once a Taskfile
// is older than the stale age, it is reclaimed regardless.
func TestSweepStaleTaskfilesReclaimsOldFilesByAge(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	oldLive := filepath.Join(dir, fmt.Sprintf("taskfile-%d-2.yml", os.Getpid()))
	oldUnidentified := filepath.Join(dir, "taskfile-stale.yml")
	past := time.Now().Add(-(staleTaskfileAge + time.Minute))
	for _, path := range []string{oldLive, oldUnidentified} {
		if err := os.WriteFile(path, []byte("version: '3'\n"), 0o644); err != nil {
			t.Fatalf("WriteFile(%s) error = %v", path, err)
		}
		if err := os.Chtimes(path, past, past); err != nil {
			t.Fatalf("Chtimes(%s) error = %v", path, err)
		}
	}

	if removed := sweepStaleTaskfiles(dir); removed != 2 {
		t.Fatalf("sweepStaleTaskfiles() = %d, want 2 for files past the stale age", removed)
	}
}

// TestSweepStaleTaskfilesIgnoresForeignNames keeps the sweep scoped to the
// entrypoints this package generates.
func TestSweepStaleTaskfilesIgnoresForeignNames(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	foreign := filepath.Join(dir, "notes.yml")
	if err := os.WriteFile(foreign, []byte("x: 1\n"), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}
	past := time.Now().Add(-2 * staleTaskfileAge)
	if err := os.Chtimes(foreign, past, past); err != nil {
		t.Fatalf("Chtimes() error = %v", err)
	}

	if removed := sweepStaleTaskfiles(dir); removed != 0 {
		t.Fatalf("sweepStaleTaskfiles() = %d, want 0 for a name this package did not create", removed)
	}
	if _, err := os.Stat(foreign); err != nil {
		t.Fatalf("foreign file was removed: %v", err)
	}
}

// findDeadPID returns a pid that is not currently running, so a test can build a
// Taskfile whose writer is gone.
func findDeadPID(t *testing.T) int {
	t.Helper()

	for pid := 1 << 20; pid > 1; pid-- {
		if !proc.Alive(pid) {
			return pid
		}
	}
	t.Fatal("could not find a dead pid to test with")
	return 0
}
