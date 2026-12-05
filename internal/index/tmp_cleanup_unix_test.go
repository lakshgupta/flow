//go:build !windows

package index

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/lex/flow/internal/proc"
)

// TestSweepStaleIndexTempsReapsAFreshTempOfADeadProcess covers the liveness
// branch: a temp with a current modification time is still reclaimed when its
// writer is gone, which is the common case — a killed rebuild leaves a fresh
// orphan, not an old one.
func TestSweepStaleIndexTempsReapsAFreshTempOfADeadProcess(t *testing.T) {
	t.Parallel()

	pid := findDeadPID(t)
	dir := t.TempDir()
	indexPath := filepath.Join(dir, "flow.index")
	fresh := fmt.Sprintf("%s.tmp-%d", indexPath, pid)
	if err := os.WriteFile(fresh, []byte("tmp"), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	if removed := sweepStaleIndexTemps(indexPath); removed != 1 {
		t.Fatalf("sweepStaleIndexTemps() = %d, want 1 for a dead process's temp", removed)
	}
	if _, err := os.Stat(fresh); !os.IsNotExist(err) {
		t.Fatalf("fresh dead-process temp survived the sweep: %v", err)
	}
}

// findDeadPID returns a pid that is not currently running, so a test can build a
// temp whose writer is gone.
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
