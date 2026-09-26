package store

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"
)

// WorkspaceVersionAt reports the Flow version recorded in the workspace_state
// singleton without applying any migration, so a pending upgrade can decide
// whether to take a rollback snapshot before the database is touched.
//
// It returns an empty string when the database or the workspace_state table does
// not exist yet (a fresh workspace or a pre-v7 database), which lets the caller
// fall back to the legacy `.flow/config/version` file. A database that exists but
// cannot be read is reported as an error rather than treated as unrecorded.
func WorkspaceVersionAt(path string) (string, error) {
	if strings.TrimSpace(path) == "" {
		return "", fmt.Errorf("store: database path must not be empty")
	}

	if _, err := os.Stat(path); err != nil {
		if os.IsNotExist(err) {
			return "", nil
		}
		return "", fmt.Errorf("store: stat database: %w", err)
	}

	db, err := openForInspection(path)
	if err != nil {
		return "", err
	}
	defer func() { _ = db.Close() }()

	var version string
	if err := db.QueryRow(`SELECT version FROM workspace_state WHERE singleton_key = 1`).Scan(&version); err != nil {
		if errors.Is(err, sql.ErrNoRows) || isNoSuchTableError(err) {
			return "", nil
		}
		return "", fmt.Errorf("store: read workspace version: %w", err)
	}

	return version, nil
}

// SetWorkspaceVersion records the running Flow version in the workspace_state
// singleton in one transaction. It overwrites the previous value, so the row is
// always the version that most recently opened the workspace.
func (s *Store) SetWorkspaceVersion(version string) error {
	trimmed := strings.TrimSpace(version)
	if trimmed == "" {
		return fmt.Errorf("store: workspace version must not be empty")
	}

	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWriteError(func() error { return s.setWorkspaceVersion(trimmed) })
}

func (s *Store) setWorkspaceVersion(version string) error {
	transaction, err := s.db.Begin()
	if err != nil {
		return fmt.Errorf("store: begin workspace version write: %w", err)
	}
	defer func() { _ = transaction.Rollback() }()

	if _, err := transaction.Exec(
		`INSERT INTO workspace_state (singleton_key, version, updated_at) VALUES (1, ?, ?)
		 ON CONFLICT(singleton_key) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at`,
		version,
		time.Now().UTC().Format(time.RFC3339Nano),
	); err != nil {
		return fmt.Errorf("store: write workspace version: %w", err)
	}

	if err := transaction.Commit(); err != nil {
		return fmt.Errorf("store: commit workspace version write: %w", err)
	}

	return nil
}
