package workspace

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/lex/flow/internal/buildinfo"
	"github.com/lex/flow/internal/core"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
)

// WorkspaceGitignoreContent is the canonical .flow/.gitignore content required
// for derived artifacts, runtime state, logs, temp files, and per-workspace
// credentials. Every file Flow writes under `.flow` other than the canonical
// `flow.db` itself must be listed here, so a workspace only ever commits its
// store and this ignore file.
const WorkspaceGitignoreContent = "config/flow.index\nconfig/flow.index.tmp*\nconfig/gui-server.json\nconfig/desktop-app.json\nconfig/credentials\nconfig/backups/\nconfig/flow.db\nlogs/\ntmp/\nflow.db-wal\nflow.db-shm\n"

// EnsureInitialized prepares the canonical workspace directories, config, home
// document, and derived index so all transports observe consistent baseline
// state before serving mutations.
func EnsureInitialized(root Root) error {
	if err := RelocateLegacyDatabase(root.FlowPath); err != nil {
		return err
	}

	if err := os.MkdirAll(root.FlowPath, 0o755); err != nil {
		return fmt.Errorf("create workspace metadata directory: %w", err)
	}

	for _, path := range []string{root.ConfigDirPath, root.DataPath, root.GraphsPath} {
		if err := os.MkdirAll(path, 0o755); err != nil {
			return fmt.Errorf("create workspace directory %s: %w", path, err)
		}
	}

	if err := ensureWorkspaceGitignore(root); err != nil {
		return err
	}

	// Snapshot before any store open so a pending upgrade always has a rollback
	// point, and a failed snapshot aborts startup without mutating the database.
	if err := ensurePreUpgradeSnapshot(root); err != nil {
		return err
	}

	// Workspace configuration is canonical in the store: a legacy `flow.yaml`
	// is imported once (and archived) here, and defaults apply when nothing has
	// been configured yet.
	if _, err := WorkspaceConfig(root); err != nil {
		return err
	}

	if err := ensureHomeDocument(root); err != nil {
		return err
	}

	if err := rebuildIndex(root); err != nil {
		return err
	}

	// Record the running version only after the workspace is fully usable, so a
	// failed initialization retries the snapshot rather than skipping it.
	return recordWorkspaceVersion(root)
}

// GuardUpgrade writes an automatic rollback snapshot when the running version
// differs from the recorded one, or when a schema migration is pending. It runs
// before the store is opened, so a failed snapshot aborts the current operation
// without mutating the database.
//
// Adapters call it as soon as a workspace root is resolved, so every command —
// not just the ones that initialize or mutate — observes the same durability
// guarantee.
func GuardUpgrade(root Root) error {
	if err := RelocateLegacyDatabase(root.FlowPath); err != nil {
		return err
	}
	return ensurePreUpgradeSnapshot(root)
}

// GuardStoreUpgrade writes the same automatic rollback snapshot for a database
// path handed to a command explicitly (for example `flow export --store <path>`)
// instead of the workspace's canonical database. Without it, a command that
// targets another store would migrate that database with no rollback point.
//
// The snapshot lands with the workspace's other backups, because the command
// runs inside a workspace even when the store it targets does not. The
// canonical database is skipped: resolving the workspace already guarded it.
//
// The snapshot is transient: the guard opens the target store (applying any
// pending migration) and discards the snapshot once that succeeds. A failed
// open leaves the snapshot in place as the rollback point for the retry.
func GuardStoreUpgrade(root Root, storePath string) error {
	if err := RelocateLegacyDatabase(root.FlowPath); err != nil {
		return err
	}

	trimmed := strings.TrimSpace(storePath)
	if trimmed == "" || sameFilePath(trimmed, databasePathFor(root.FlowPath)) {
		return nil
	}

	fromVersion, err := readWorkspaceVersion(root)
	if err != nil {
		return err
	}

	result, err := core.RunPreUpgrade(core.PreUpgradeRequest{
		StorePath:   trimmed,
		BackupsDir:  filepath.Join(root.ConfigDirPath, BackupsDirName),
		FromVersion: fromVersion,
		ToVersion:   buildinfo.ProjectVersion(),
	})
	if err != nil || !result.Performed {
		return err
	}

	// Opening the store performs the migration the snapshot guards. Discarding
	// the snapshot before this could delete the only rollback point while the
	// migration can still fail; discarding it later would leave a second copy of
	// the database on disk for good.
	database, err := store.Open(trimmed)
	if err != nil {
		return fmt.Errorf("migrate guarded store %s: %w", trimmed, err)
	}
	if err := database.Close(); err != nil {
		return fmt.Errorf("close guarded store %s after migration: %w", trimmed, err)
	}
	return core.DiscardPreUpgradeSnapshot(result.SnapshotPath)
}

// sameFilePath reports whether two paths name the same file, comparing absolute
// cleaned paths so a relative `--store` flag still matches the canonical
// database.
func sameFilePath(left string, right string) bool {
	leftAbs, leftErr := filepath.Abs(left)
	rightAbs, rightErr := filepath.Abs(right)
	if leftErr != nil || rightErr != nil {
		return filepath.Clean(left) == filepath.Clean(right)
	}
	return filepath.Clean(leftAbs) == filepath.Clean(rightAbs)
}

// ensurePreUpgradeSnapshot writes an automatic rollback snapshot when the
// running version differs from the recorded one, or when a schema migration is
// pending. It runs before the store is opened, so a failed snapshot aborts
// startup without mutating the database.
func ensurePreUpgradeSnapshot(root Root) error {
	return ensurePreUpgradeSnapshotForFlow(root.FlowPath)
}

// ensurePreUpgradeSnapshotForFlow is the path-keyed form of
// ensurePreUpgradeSnapshot, so every store open — not just `flow init` — can
// guard the database before it is read or migrated.
func ensurePreUpgradeSnapshotForFlow(flowPath string) error {
	fromVersion, err := readWorkspaceVersionForFlow(flowPath)
	if err != nil {
		return err
	}
	result, err := core.RunPreUpgrade(core.PreUpgradeRequest{
		StorePath:   databasePathFor(flowPath),
		BackupsDir:  filepath.Join(flowPath, ConfigDirName, BackupsDirName),
		FromVersion: fromVersion,
		ToVersion:   buildinfo.ProjectVersion(),
	})
	if err != nil {
		return err
	}
	if !result.Performed {
		return nil
	}
	// The rollback point now exists on disk, so record the version: a repeated
	// open in the same workspace state must not snapshot again.
	if err := recordWorkspaceVersionForFlow(flowPath); err != nil {
		// Recording the version opens and migrates the store; when that fails the
		// snapshot is still the rollback point for the next attempt.
		return err
	}
	// The migration completed, so the snapshot no longer protects anything and
	// must not linger as a second copy of the workspace's content. A failed
	// removal is reported instead of ignored, otherwise the duplicate would go
	// unnoticed until disk usage became a problem.
	return core.DiscardPreUpgradeSnapshot(result.SnapshotPath)
}

// legacyVersionFileName is the pre-store marker file name. It is read only as a
// fallback when the store records no version, so a workspace upgrading from a
// database that predates the `workspace_state` table still makes the same
// snapshot decision.
const legacyVersionFileName = "version"

// readWorkspaceVersion returns the last recorded Flow version, or an empty
// string for a workspace that has never been recorded.
func readWorkspaceVersion(root Root) (string, error) {
	return readWorkspaceVersionForFlow(root.FlowPath)
}

// readWorkspaceVersionForFlow reads the version recorded in the workspace store,
// falling back to the legacy `config/version` file when the store records none
// (a pre-v7 database, or a workspace with no store yet). The store read is a
// non-migrating inspection, so a pending upgrade is detected before the store is
// opened and migrated.
func readWorkspaceVersionForFlow(flowPath string) (string, error) {
	version, err := store.WorkspaceVersionAt(databasePathFor(flowPath))
	if err != nil {
		return "", err
	}
	if version != "" {
		return version, nil
	}

	data, err := os.ReadFile(filepath.Join(flowPath, ConfigDirName, legacyVersionFileName))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", nil
		}
		return "", fmt.Errorf("read legacy version marker: %w", err)
	}
	return strings.TrimSpace(string(data)), nil
}

// recordWorkspaceVersion stores the running Flow version in the workspace store
// so the next upgrade can detect that the workspace content was written by an
// older binary.
func recordWorkspaceVersion(root Root) error {
	return recordWorkspaceVersionForFlow(root.FlowPath)
}

func recordWorkspaceVersionForFlow(flowPath string) error {
	version := strings.TrimSpace(buildinfo.ProjectVersion())
	if version == "" {
		return nil
	}

	database, err := store.Open(databasePathFor(flowPath))
	if err != nil {
		return fmt.Errorf("open workspace store to record version: %w", err)
	}
	if err := database.SetWorkspaceVersion(version); err != nil {
		_ = database.Close()
		return fmt.Errorf("record workspace version: %w", err)
	}
	if err := database.Close(); err != nil {
		return fmt.Errorf("close workspace store after recording version: %w", err)
	}

	// The store now carries the version, so the legacy marker is redundant.
	// Removal is best-effort: a leftover file is inert because the store row wins.
	legacyPath := filepath.Join(flowPath, ConfigDirName, legacyVersionFileName)
	if err := os.Remove(legacyPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("remove legacy version marker: %w", err)
	}
	return nil
}

func ensureWorkspaceGitignore(root Root) error {
	ignorePath := filepath.Join(root.FlowPath, ".gitignore")
	requiredEntries := strings.Split(strings.TrimSpace(strings.ReplaceAll(WorkspaceGitignoreContent, "\r\n", "\n")), "\n")

	existingContent, err := os.ReadFile(ignorePath)
	if errors.Is(err, os.ErrNotExist) {
		if err := os.WriteFile(ignorePath, []byte(WorkspaceGitignoreContent), 0o644); err != nil {
			return fmt.Errorf("write workspace ignore file: %w", err)
		}

		return nil
	}

	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("read workspace ignore file: %w", err)
	}

	existingLines := []string{}
	if err == nil {
		existingLines = strings.Split(strings.ReplaceAll(string(existingContent), "\r\n", "\n"), "\n")
	}

	present := make(map[string]bool, len(existingLines))
	for _, line := range existingLines {
		present[strings.TrimSpace(line)] = true
	}

	updatedLines := append([]string(nil), existingLines...)
	changed := false
	for _, entry := range requiredEntries {
		if present[entry] {
			continue
		}
		updatedLines = append(updatedLines, entry)
		changed = true
	}

	if err == nil && !changed {
		return nil
	}

	content := strings.TrimRight(strings.Join(updatedLines, "\n"), "\n") + "\n"
	if err := os.WriteFile(ignorePath, []byte(content), 0o644); err != nil {
		return fmt.Errorf("write workspace ignore file: %w", err)
	}

	return nil
}

// ensureHomeDocument seeds the canonical home document in the store when the
// workspace has none yet. The store is the source of truth, so no markdown file
// is written.
func ensureHomeDocument(root Root) error {
	documents, err := LoadDocuments(root.FlowPath)
	if err != nil {
		return err
	}
	for _, item := range documents {
		if item.Document.Kind() == markdown.HomeType {
			return nil
		}
	}

	homePath := filepath.ToSlash(filepath.Join(DataDirName, HomeFileName))
	home := markdown.HomeDocument{
		Metadata: markdown.CommonFields{ID: "home", Type: markdown.HomeType},
		Body:     "# Home\n",
	}
	_, err = persistDocument(root.FlowPath, homePath, "", home, "", true)
	return err
}
