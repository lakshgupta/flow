package store

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// IntegrityCheck runs SQLite's PRAGMA integrity_check and returns an error
// when the database does not report "ok". It is intended to run on workspace
// open and before backups/restores.
func (s *Store) IntegrityCheck() error {
	rows, err := s.db.Query(`PRAGMA integrity_check`)
	if err != nil {
		return fmt.Errorf("store: integrity check: %w", err)
	}
	defer rows.Close()

	problems := make([]string, 0)
	for rows.Next() {
		var line string
		if err := rows.Scan(&line); err != nil {
			return fmt.Errorf("store: read integrity check: %w", err)
		}
		if !strings.EqualFold(strings.TrimSpace(line), "ok") {
			problems = append(problems, line)
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("store: integrity check: %w", err)
	}

	// Reference integrity: a revision or attachment row must never outlive its
	// document. Attachment rows with an empty document id are deliberate
	// unassociated uploads, so they are not orphans.
	orphans, err := s.orphanRowCount()
	if err != nil {
		return err
	}
	if orphans > 0 {
		problems = append(problems, fmt.Sprintf("%d revision/attachment rows reference a missing document", orphans))
	}

	if len(problems) > 0 {
		return fmt.Errorf("store: integrity check failed: %s", strings.Join(problems, "; "))
	}

	return nil
}

// orphanRowCount counts revision and attachment rows whose document no longer
// exists. Deletes cascade inside their transaction, so a non-zero count means a
// delete path escaped its transaction and a row was left behind.
func (s *Store) orphanRowCount() (int, error) {
	var orphans int
	err := s.db.QueryRow(
		`SELECT
			(SELECT COUNT(*) FROM document_revisions AS revision
			 WHERE NOT EXISTS (SELECT 1 FROM documents WHERE documents.id = revision.document_id))
			+
			(SELECT COUNT(*) FROM attachments AS attachment
			 WHERE attachment.document_id <> ''
			   AND NOT EXISTS (SELECT 1 FROM documents WHERE documents.id = attachment.document_id))`,
	).Scan(&orphans)
	if err != nil {
		return 0, fmt.Errorf("store: count orphan rows: %w", err)
	}
	return orphans, nil
}

// Backup writes a consistent snapshot of the database to dst using VACUUM INTO,
// which serializes the current committed state without blocking writers and
// without copying the WAL separately.
//
// The destination must not already exist, so a backup never silently
// overwrites an earlier recovery point.
func (s *Store) Backup(dst string) error {
	if strings.TrimSpace(dst) == "" {
		return fmt.Errorf("store: backup path must not be empty")
	}

	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return fmt.Errorf("store: create backup directory: %w", err)
	}

	if _, err := os.Stat(dst); err == nil {
		return fmt.Errorf("store: backup target %s already exists", dst)
	} else if !os.IsNotExist(err) {
		return fmt.Errorf("store: stat backup target: %w", err)
	}

	if _, err := s.db.Exec(`VACUUM INTO ?`, dst); err != nil {
		return fmt.Errorf("store: backup: %w", err)
	}

	return nil
}

// SnapshotDatabase writes a consistent copy of the database at src to dst
// without applying pending schema migrations, so it captures the exact
// pre-upgrade state for rollback. It is the package-level companion to Backup
// for callers that must not open (and thus migrate) the store first.
//
// The destination must not already exist, so a snapshot never silently
// overwrites an earlier recovery point.
func SnapshotDatabase(src string, dst string) error {
	if strings.TrimSpace(src) == "" {
		return fmt.Errorf("store: snapshot source path must not be empty")
	}
	if strings.TrimSpace(dst) == "" {
		return fmt.Errorf("store: snapshot destination path must not be empty")
	}

	info, err := os.Stat(src)
	if err != nil {
		return fmt.Errorf("store: stat snapshot source: %w", err)
	}
	if info.Size() == 0 {
		return fmt.Errorf("store: snapshot source %s is empty", src)
	}

	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return fmt.Errorf("store: create snapshot directory: %w", err)
	}

	if _, err := os.Stat(dst); err == nil {
		return fmt.Errorf("store: snapshot target %s already exists", dst)
	} else if !os.IsNotExist(err) {
		return fmt.Errorf("store: stat snapshot target: %w", err)
	}

	db, err := openForInspection(src)
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()

	if _, err := db.Exec(`VACUUM INTO ?`, dst); err != nil {
		return fmt.Errorf("store: snapshot database: %w", err)
	}

	return nil
}
