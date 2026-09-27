package index

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// ageFile moves a file's modification time past staleIndexTempAge so it looks
// like an orphan from an earlier run.
func ageFile(t *testing.T, path string) {
	t.Helper()

	old := time.Now().Add(-2 * staleIndexTempAge)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatalf("Chtimes(%s) error = %v", path, err)
	}
}

func TestSweepStaleIndexTempsRemovesAgedOrphans(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	indexPath := filepath.Join(dir, "flow.index")
	if err := os.WriteFile(indexPath, []byte("index"), 0o644); err != nil {
		t.Fatalf("WriteFile(index) error = %v", err)
	}

	orphan := indexPath + ".tmp-999999"
	orphans := []string{orphan, orphan + "-journal", orphan + "-wal"}
	for _, path := range orphans {
		if err := os.WriteFile(path, []byte("tmp"), 0o644); err != nil {
			t.Fatalf("WriteFile(%s) error = %v", filepath.Base(path), err)
		}
		ageFile(t, path)
	}

	if removed := sweepStaleIndexTemps(indexPath); removed != len(orphans) {
		t.Fatalf("sweepStaleIndexTemps() = %d, want %d", removed, len(orphans))
	}
	for _, path := range orphans {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("orphan %s still present: %v", filepath.Base(path), err)
		}
	}
	if _, err := os.Stat(indexPath); err != nil {
		t.Fatalf("live index was removed: %v", err)
	}
}

// TestSweepStaleIndexTempsKeepsAFreshLiveTemp pins the concurrency guarantee: a
// temp owned by a running process must never be reaped, or a parallel rebuild
// would have its half-written file deleted out from under it.
func TestSweepStaleIndexTempsKeepsAFreshLiveTemp(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	indexPath := filepath.Join(dir, "flow.index")
	fresh := fmt.Sprintf("%s.tmp-%d", indexPath, os.Getpid())
	if err := os.WriteFile(fresh, []byte("tmp"), 0o644); err != nil {
		t.Fatalf("WriteFile(fresh) error = %v", err)
	}

	if removed := sweepStaleIndexTemps(indexPath); removed != 0 {
		t.Fatalf("sweepStaleIndexTemps() = %d, want 0 for a fresh live temp", removed)
	}
	if _, err := os.Stat(fresh); err != nil {
		t.Fatalf("fresh live temp was removed: %v", err)
	}
}

func TestSweepStaleIndexTempsIgnoresOtherFiles(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	indexPath := filepath.Join(dir, "flow.index")
	unrelated := []string{
		filepath.Join(dir, "notes.txt"),
		indexPath + ".bak",
		indexPath + ".tmp",
	}
	for _, path := range unrelated {
		if err := os.WriteFile(path, []byte("keep"), 0o644); err != nil {
			t.Fatalf("WriteFile(%s) error = %v", filepath.Base(path), err)
		}
		ageFile(t, path)
	}

	if removed := sweepStaleIndexTemps(indexPath); removed != 0 {
		t.Fatalf("sweepStaleIndexTemps() = %d, want 0", removed)
	}
	for _, path := range unrelated {
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("unrelated file %s was removed: %v", filepath.Base(path), err)
		}
	}
}

// TestWriteIndexFileSweepsOrphanedTemps is the acceptance test: a rebuild must
// reclaim an orphan left by an earlier killed rebuild, which is what makes
// `flow import --prune` (and every other rebuild) clean the config directory.
func TestWriteIndexFileSweepsOrphanedTemps(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	indexPath := filepath.Join(dir, "flow.index")
	orphan := indexPath + ".tmp-999998-journal"
	if err := os.WriteFile(orphan, []byte("tmp"), 0o644); err != nil {
		t.Fatalf("WriteFile(orphan) error = %v", err)
	}
	ageFile(t, orphan)

	if err := writeIndexFile(indexPath, nil, nil, nil, ""); err != nil {
		t.Fatalf("writeIndexFile() error = %v", err)
	}
	if _, err := os.Stat(orphan); !os.IsNotExist(err) {
		t.Fatalf("orphan %s survived a rebuild: %v", filepath.Base(orphan), err)
	}
	if _, err := os.Stat(indexPath); err != nil {
		t.Fatalf("index was not written: %v", err)
	}
}
