package execution

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/lex/flow/internal/proc"
	"github.com/lex/flow/internal/workspace"
)

// staleTaskfileAge is how old a temporary Taskfile must be before it is
// reclaimed when process liveness cannot prove its writer is gone. A real run
// spends far less than this on disk, so a live Taskfile is never reaped.
const staleTaskfileAge = time.Hour

// taskfilePrefix is the temporary-name prefix shared by every generated
// Taskfile: `taskfile-<pid>-<random>.yml`. The pid lets a sweep tell an orphan
// left by a killed run apart from a Taskfile another process is still running.
const taskfilePrefix = "taskfile-"

// taskfileTempDir is the workspace-scoped scratch directory that holds the
// generated Taskfile entrypoints.
func taskfileTempDir(root workspace.Root) string {
	return filepath.Join(root.FlowPath, "tmp", "taskfiles")
}

// SweepStaleTaskfiles reclaims Taskfile entrypoints left behind by a run that
// was killed between writing its Taskfile and removing it, and returns the
// number of files removed. It is safe to call at any time: a Taskfile whose
// writer is still running, or that is younger than staleTaskfileAge, is kept.
func SweepStaleTaskfiles(root workspace.Root) int {
	return sweepStaleTaskfiles(taskfileTempDir(root))
}

// sweepStaleTaskfiles removes the generated `taskfile-*.yml` files in dir that
// no live writer can still own. writeTempTaskfile removes its own file when a
// run ends, but a signal that bypasses deferred cleanup (SIGKILL, a crash,
// power loss) leaves the entrypoint behind; nothing used to look for those, so
// they accumulated in the workspace's temp directory.
//
// A candidate is reclaimed when the process that wrote it is no longer
// running, or when it is older than staleTaskfileAge. A name with no parsable
// pid — a file written before names were pid-stamped, or by a binary that
// cannot report liveness — is reclaimed by age alone, so a concurrently
// running older process is never pulled out from under itself. Only names this
// package creates are touched, and removal is best-effort: an orphan that
// cannot be unlinked must not fail the run that is trying to reclaim it.
func sweepStaleTaskfiles(dir string) int {
	matches, err := filepath.Glob(filepath.Join(dir, taskfilePrefix+"*.yml"))
	if err != nil {
		return 0
	}

	now := time.Now()
	removed := 0
	for _, path := range matches {
		info, err := os.Stat(path)
		if err != nil {
			continue
		}

		if now.Sub(info.ModTime()) < staleTaskfileAge {
			// A recent file may belong to an in-flight run. Keep it unless the
			// writer is provably gone.
			if pid, ok := taskfilePID(path); !ok || proc.Alive(pid) {
				continue
			}
		}

		if err := os.Remove(path); err == nil {
			removed++
		}
	}

	return removed
}

// taskfilePID extracts the writing process id from a generated Taskfile name of
// the form `taskfile-<pid>-<random>.yml`. It reports false for any other name,
// including the pre-pid `taskfile-<random>.yml`, so the sweep falls back to age
// instead of guessing at a writer.
func taskfilePID(path string) (int, bool) {
	name := filepath.Base(path)
	if !strings.HasPrefix(name, taskfilePrefix) || !strings.HasSuffix(name, ".yml") {
		return 0, false
	}

	remainder := strings.TrimSuffix(strings.TrimPrefix(name, taskfilePrefix), ".yml")
	pidPart, _, found := strings.Cut(remainder, "-")
	if !found {
		return 0, false
	}

	pid, err := strconv.Atoi(pidPart)
	if err != nil || pid <= 0 {
		return 0, false
	}
	return pid, true
}
