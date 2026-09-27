package workspace

import (
	"errors"
	"fmt"
	"log"
	"os"
	"sync"

	"github.com/lex/flow/internal/store"
)

var (
	// legacyDatabaseMutex guards the relocation bookkeeping below.
	legacyDatabaseMutex sync.Mutex
	// legacyDatabaseFallbacks records workspaces whose database could not be
	// relocated — for example a read-only workspace — keyed by `.flow` path, so
	// every open and version read in this process agrees on the file to use.
	legacyDatabaseFallbacks = map[string]string{}
	// relocationWarnings tracks the warnings already emitted per workspace and
	// reason, so one command reports a condition once instead of on every open.
	relocationWarnings = map[string]struct{}{}
)

// RelocateLegacyDatabase moves a pre-relocation database
// (`.flow/config/flow.db`) to the canonical `.flow/flow.db` before it is opened.
//
// It is idempotent and cheap once migrated, so every entry point that touches
// the store calls it first. The legacy write-ahead log is checkpointed before
// the rename, because moving the main file without its `-wal` companion would
// silently drop the newest committed transactions.
//
// Nothing is deleted: an existing canonical database wins and a leftover legacy
// file is reported, and a workspace that cannot be written keeps reading its
// legacy database in place rather than failing a read-only command.
func RelocateLegacyDatabase(flowPath string) error {
	canonical := FlowDatabasePath(flowPath)
	if _, err := os.Stat(canonical); err == nil {
		if _, legacyErr := os.Stat(LegacyDatabasePath(flowPath)); legacyErr == nil {
			warnLegacyLeftover(flowPath)
		}
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("check canonical database: %w", err)
	}

	legacy := LegacyDatabasePath(flowPath)
	if _, err := os.Stat(legacy); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("check legacy database: %w", err)
	}

	if err := store.CheckpointFile(legacy); err != nil {
		return fmt.Errorf("relocate workspace database: %w", err)
	}
	removeDatabaseSidecars(legacy)

	if err := os.Rename(legacy, canonical); err != nil {
		if _, statErr := os.Stat(canonical); statErr == nil {
			return nil // another process relocated it first
		}
		useLegacyDatabaseInPlace(flowPath, legacy)
		return nil
	}
	return nil
}

// databasePathFor returns the database path a command should read and write: the
// canonical `.flow/flow.db`, or the legacy path when this process could not
// relocate it.
func databasePathFor(flowPath string) string {
	legacyDatabaseMutex.Lock()
	defer legacyDatabaseMutex.Unlock()

	if path, ok := legacyDatabaseFallbacks[flowPath]; ok {
		return path
	}
	return FlowDatabasePath(flowPath)
}

func warnLegacyLeftover(flowPath string) {
	if !markWarned(flowPath, "leftover") {
		return
	}
	log.Printf(
		"flow workspace: %s and %s both exist; using the canonical database and leaving the legacy file untouched",
		FlowDatabasePath(flowPath),
		LegacyDatabasePath(flowPath),
	)
}

func useLegacyDatabaseInPlace(flowPath, legacy string) {
	warned := !markWarned(flowPath, "fallback")

	legacyDatabaseMutex.Lock()
	legacyDatabaseFallbacks[flowPath] = legacy
	legacyDatabaseMutex.Unlock()

	if warned {
		log.Printf(
			"flow workspace: keeping the database at %s because it could not be moved to %s",
			legacy,
			FlowDatabasePath(flowPath),
		)
	}
}

// markWarned reports whether a warning for this workspace and reason still needs
// to be emitted, and records it.
func markWarned(flowPath, reason string) bool {
	key := flowPath + "\x00" + reason

	legacyDatabaseMutex.Lock()
	defer legacyDatabaseMutex.Unlock()

	if _, warned := relocationWarnings[key]; warned {
		return false
	}
	relocationWarnings[key] = struct{}{}
	return true
}

// removeDatabaseSidecars clears a database's `-wal`/`-shm` companions. They are
// empty after a checkpoint and are removed rather than renamed so no stale
// write-ahead log can be picked up at either location.
func removeDatabaseSidecars(path string) {
	for _, suffix := range []string{"-wal", "-shm"} {
		_ = os.Remove(path + suffix)
	}
}
