package index

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/lex/flow/internal/proc"
)

// staleIndexTempAge is how old an orphaned temporary index database must be
// before it is reclaimed when process liveness cannot prove its writer is gone.
// A real rebuild finishes in far less than this, so a live temp is never reaped.
const staleIndexTempAge = time.Hour

// sweepStaleIndexTemps reclaims temporary index databases left behind when a
// rebuild was killed between creating its temp file and renaming it into place.
//
// writeIndexFile removes its own temp on every error path, but a signal that
// bypasses deferred cleanup (SIGKILL, a crash, power loss) leaves the temp and
// its SQLite journal behind. Because the temp name is keyed to the writing
// process's pid, no later rebuild used to look for them, so they accumulated in
// the config directory forever and — since the workspace ignore file matched only
// the exact `flow.index.tmp` name — surfaced as untracked clutter.
//
// A candidate is reclaimed when the process that wrote it is no longer running,
// or when it is older than staleIndexTempAge. Only the names this package
// creates (`<index>.tmp-<pid>` and its -journal/-wal/-shm sidecars) are touched,
// and removal is best-effort: an orphan that cannot be unlinked must not fail
// the rebuild that is trying to reclaim it. It returns the number of files
// removed.
func sweepStaleIndexTemps(indexPath string) int {
	matches, err := filepath.Glob(indexPath + ".tmp-*")
	if err != nil {
		return 0
	}

	now := time.Now()
	removed := 0
	for _, path := range matches {
		pid, ok := indexTempPID(path)
		if !ok {
			continue
		}

		info, err := os.Stat(path)
		if err != nil {
			continue
		}
		if proc.Alive(pid) && now.Sub(info.ModTime()) < staleIndexTempAge {
			continue
		}

		if err := os.Remove(path); err == nil {
			removed++
		}
	}

	return removed
}

// indexTempPID extracts the writing process id from a temporary index path of
// the form `<index>.tmp-<pid>` or one of its sidecars. It reports false for any
// other name, so the sweep never removes a file this package did not create.
func indexTempPID(path string) (int, bool) {
	name := filepath.Base(path)
	const marker = ".tmp-"
	start := strings.LastIndex(name, marker)
	if start < 0 {
		return 0, false
	}

	remainder := name[start+len(marker):]
	for _, sidecar := range []string{"-journal", "-wal", "-shm"} {
		remainder = strings.TrimSuffix(remainder, sidecar)
	}

	pid, err := strconv.Atoi(remainder)
	if err != nil || pid <= 0 {
		return 0, false
	}
	return pid, true
}
