package core

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/lex/flow/internal/store"
)

// Reasons a rollback snapshot was taken, recorded in the snapshot manifest.
const (
	PreUpgradeReasonVersionUpgrade   = "version-upgrade"
	PreUpgradeReasonSchemaMigration  = "schema-migration"
	PreUpgradeReasonVersionAndSchema = "version-upgrade+schema-migration"
)

// PreUpgradeRequest describes the automatic rollback snapshot taken before a
// version upgrade or a risky schema migration.
type PreUpgradeRequest struct {
	// StorePath is the canonical database path (`.flow/flow.db`).
	StorePath string
	// BackupsDir receives the snapshot directory. Each snapshot is named
	// `<from-version>-<timestamp>` so a rollback point is self-describing.
	BackupsDir string
	// FromVersion is the version recorded for the workspace the last time it was
	// opened successfully. Empty means the workspace has never been recorded.
	FromVersion string
	// ToVersion is the version of the running binary.
	ToVersion string

	// SchemaVersionAt reports the recorded schema version without migrating.
	// Defaults to store.SchemaVersionAt.
	SchemaVersionAt func(path string) (int, error)
	// TargetSchemaVersion is the schema version the running binary expects.
	// Zero means store.TargetSchemaVersion.
	TargetSchemaVersion int
	// SnapshotDatabase copies the raw pre-migration database to dst. Defaults to
	// store.SnapshotDatabase.
	SnapshotDatabase func(src string, dst string) error
	// ExportMarkdown writes the portable markdown rollback tree to outDir.
	// Defaults to the export pipeline.
	ExportMarkdown func(storePath string, outDir string) error
	// Now supplies the snapshot timestamp. Defaults to time.Now.
	Now func() time.Time
}

// PreUpgradeResult reports whether a snapshot was taken and what it contains.
type PreUpgradeResult struct {
	Performed        bool
	SnapshotPath     string
	FromVersion      string
	ToVersion        string
	Reason           string
	DatabaseSnapshot string
	MarkdownSnapshot string
	// MarkdownExportError explains why the readable rollback tree is missing from
	// an otherwise usable snapshot. The database snapshot is the authoritative
	// rollback point, so a failed export is recorded rather than fatal.
	MarkdownExportError string
}

type preUpgradeManifest struct {
	FromVersion string `json:"fromVersion"`
	ToVersion   string `json:"toVersion"`
	Reason      string `json:"reason"`
	CreatedAt   string `json:"createdAt"`
	Database    string `json:"database,omitempty"`
	Markdown    bool   `json:"markdown"`
	// MarkdownError records a failed markdown export next to the snapshot it
	// belongs to, so the reason the tree is absent survives with the rollback
	// point instead of only in the interrupted run's output.
	MarkdownError string `json:"markdownError,omitempty"`
}

// RunPreUpgrade writes a rollback snapshot before a version upgrade or a
// pending schema migration is allowed to touch the database. It takes the
// database snapshot first, without opening (and therefore without migrating)
// the store, so a failure aborts the upgrade and leaves the database byte-for-
// byte unchanged.
//
// Once the database snapshot exists the upgrade is covered: a failure of the
// optional markdown export is recorded on the result (and in the snapshot
// manifest) instead of aborting, because the database copy is what restores
// content.
//
// It is a no-op for a fresh workspace, and for one already at the running
// version with no pending migration.
func RunPreUpgrade(request PreUpgradeRequest) (PreUpgradeResult, error) {
	storePath := strings.TrimSpace(request.StorePath)
	if storePath == "" {
		return PreUpgradeResult{}, errors.New("core: store path must not be empty")
	}
	backupsDir := strings.TrimSpace(request.BackupsDir)
	if backupsDir == "" {
		return PreUpgradeResult{}, errors.New("core: backups directory must not be empty")
	}

	from := strings.TrimSpace(request.FromVersion)
	to := strings.TrimSpace(request.ToVersion)
	versionChanged := from != "" && from != to

	databaseExists, err := storeDatabaseExists(storePath)
	if err != nil {
		return PreUpgradeResult{}, err
	}

	schemaAt := request.SchemaVersionAt
	if schemaAt == nil {
		schemaAt = store.SchemaVersionAt
	}
	target := request.TargetSchemaVersion
	if target == 0 {
		target = store.TargetSchemaVersion()
	}

	pendingMigration := false
	if databaseExists {
		current, err := schemaAt(storePath)
		if err != nil {
			return PreUpgradeResult{}, err
		}
		pendingMigration = current > 0 && current < target
	}

	if !databaseExists || (!versionChanged && !pendingMigration) {
		return PreUpgradeResult{Performed: false, FromVersion: from, ToVersion: to}, nil
	}

	reason := preUpgradeReason(versionChanged, pendingMigration)

	now := request.Now
	if now == nil {
		now = time.Now
	}
	snapshotDir := filepath.Join(
		backupsDir,
		fmt.Sprintf("%s-%s", versionLabel(from), now().UTC().Format("20060102T150405.000000000Z")),
	)
	if err := os.MkdirAll(snapshotDir, 0o755); err != nil {
		return PreUpgradeResult{}, fmt.Errorf("core: create snapshot directory: %w", err)
	}

	// The database snapshot is taken first and never mutates the source, so it
	// is a valid rollback point even when a schema migration is pending.
	snapshotDatabase := request.SnapshotDatabase
	if snapshotDatabase == nil {
		snapshotDatabase = store.SnapshotDatabase
	}
	databaseSnapshotPath := filepath.Join(snapshotDir, "flow.db")
	if err := snapshotDatabase(storePath, databaseSnapshotPath); err != nil {
		_ = os.RemoveAll(snapshotDir)
		return PreUpgradeResult{}, fmt.Errorf("core: pre-upgrade database snapshot: %w", err)
	}

	// The portable markdown export is the human-readable rollback artifact. It
	// can only be rendered when the schema is readable, so it is skipped while a
	// migration is pending; the database snapshot covers that case.
	//
	// A failed export is not fatal here. The database snapshot is already on disk
	// and is the authoritative rollback point, so aborting the caller's command
	// would block work over a readable copy that the next export can regenerate.
	// The failure is recorded in the manifest instead of being swallowed.
	markdownSnapshotPath := ""
	markdownExportError := ""
	if !pendingMigration {
		exportMarkdown := request.ExportMarkdown
		if exportMarkdown == nil {
			exportMarkdown = func(storePath string, outDir string) error {
				_, err := ExportWorkspace(ExportRequest{StorePath: storePath, OutDir: outDir})
				return err
			}
		}
		candidatePath := filepath.Join(snapshotDir, "markdown")
		if err := exportMarkdown(storePath, candidatePath); err != nil {
			markdownExportError = err.Error()
			// A partial tree would misrepresent the rollback point as complete.
			_ = os.RemoveAll(candidatePath)
		} else {
			markdownSnapshotPath = candidatePath
		}
	}

	manifest := preUpgradeManifest{
		FromVersion:   from,
		ToVersion:     to,
		Reason:        reason,
		CreatedAt:     now().UTC().Format(time.RFC3339),
		Database:      filepath.Base(databaseSnapshotPath),
		Markdown:      markdownSnapshotPath != "",
		MarkdownError: markdownExportError,
	}
	encoded, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		_ = os.RemoveAll(snapshotDir)
		return PreUpgradeResult{}, fmt.Errorf("core: encode pre-upgrade manifest: %w", err)
	}
	if err := os.WriteFile(filepath.Join(snapshotDir, "snapshot.json"), append(encoded, '\n'), 0o644); err != nil {
		_ = os.RemoveAll(snapshotDir)
		return PreUpgradeResult{}, fmt.Errorf("core: write pre-upgrade manifest: %w", err)
	}

	return PreUpgradeResult{
		Performed:           true,
		SnapshotPath:        snapshotDir,
		FromVersion:         from,
		ToVersion:           to,
		Reason:              reason,
		DatabaseSnapshot:    databaseSnapshotPath,
		MarkdownSnapshot:    markdownSnapshotPath,
		MarkdownExportError: markdownExportError,
	}, nil
}

// storeDatabaseExists reports whether the canonical database exists and holds
// content worth snapshotting.
func storeDatabaseExists(path string) (bool, error) {
	info, err := os.Stat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return false, nil
		}
		return false, fmt.Errorf("core: inspect store for upgrade: %w", err)
	}
	return info.Size() > 0, nil
}

func preUpgradeReason(versionChanged bool, pendingMigration bool) string {
	switch {
	case versionChanged && pendingMigration:
		return PreUpgradeReasonVersionAndSchema
	case pendingMigration:
		return PreUpgradeReasonSchemaMigration
	default:
		return PreUpgradeReasonVersionUpgrade
	}
}

// DiscardPreUpgradeSnapshot removes a rollback snapshot once the upgrade it
// guarded has completed successfully.
//
// A snapshot is only useful while the new binary is opening and migrating the
// store: afterwards it duplicates content the canonical database already holds,
// so keeping it grows the workspace by the size of its own database on every
// upgrade. Callers therefore discard it on the success path and leave it in
// place when the migration failed.
//
// The path must be a snapshot directory directly under a `backups` directory;
// anything else is refused, so a bad result can never become an arbitrary
// recursive delete. A missing snapshot is not an error, because a concurrent
// run may already have discarded it.
func DiscardPreUpgradeSnapshot(snapshotPath string) error {
	trimmed := strings.TrimSpace(snapshotPath)
	if trimmed == "" {
		return nil
	}

	cleaned := filepath.Clean(trimmed)
	if filepath.Base(filepath.Dir(cleaned)) != "backups" {
		return fmt.Errorf("core: refuse to discard %q: not a snapshot under a backups directory", snapshotPath)
	}

	if err := os.RemoveAll(cleaned); err != nil {
		return fmt.Errorf("core: discard pre-upgrade snapshot: %w", err)
	}

	// Drop the backups directory too when this was its last entry, so a
	// successful upgrade leaves no empty shell behind. It stays when another
	// snapshot or an archived legacy flow.yaml still lives there.
	_ = os.Remove(filepath.Dir(cleaned))
	return nil
}

// versionLabel renders a filesystem-safe snapshot prefix, defaulting to
// "unknown" so an unrecorded prior version still produces a stable directory.
func versionLabel(version string) string {
	trimmed := strings.TrimSpace(version)
	if trimmed == "" {
		return "unknown"
	}
	return strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z',
			r >= 'A' && r <= 'Z',
			r >= '0' && r <= '9',
			r == '.', r == '-', r == '_':
			return r
		default:
			return '-'
		}
	}, trimmed)
}
