package store

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	_ "modernc.org/sqlite"
)

// Store is an open handle to the canonical workspace database.
type Store struct {
	path string
	db   *sql.DB
}

// Open opens (creating if needed) the canonical database at path. It creates
// the parent directory, applies the durability pragmas, and runs pending schema
// migrations.
//
// The file: URI prefix is required to pass _pragma query parameters to
// modernc.org/sqlite; the same form is used by internal/index.
func Open(path string) (*Store, error) {
	if strings.TrimSpace(path) == "" {
		return nil, fmt.Errorf("store: database path must not be empty")
	}

	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, fmt.Errorf("store: create database directory: %w", err)
	}

	db, err := openHandle(path)
	if err != nil {
		return nil, err
	}

	s := &Store{path: path, db: db}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}

	return s, nil
}

// openHandle opens a connection with the canonical durability pragmas without
// running schema migrations. It is shared by Open and by the read-only
// inspection helpers (SchemaVersionAt, SnapshotDatabase) that must observe the
// database before any upgrade mutation.
func openHandle(path string) (*sql.DB, error) {
	dsn := fmt.Sprintf(
		"file:%s?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)",
		path,
	)
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("store: open database: %w", err)
	}

	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("store: connect database: %w", err)
	}

	return db, nil
}

// openReadOnly opens a read-only connection without the durability pragmas so
// inspecting or snapshotting a database does not modify it. A missing database
// is reported by the caller, not synthesized here.
func openReadOnly(path string) (*sql.DB, error) {
	dsn := fmt.Sprintf("file:%s?mode=ro&_pragma=busy_timeout(5000)", path)
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("store: open database read-only: %w", err)
	}

	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("store: connect database read-only: %w", err)
	}

	return db, nil
}

// openInspect opens a plain read-write connection without durability pragmas.
// It is only used as a fallback for inspection when a read-only open cannot
// perform WAL recovery; no DDL or DML runs on it, so committed content is
// untouched.
func openInspect(path string) (*sql.DB, error) {
	dsn := fmt.Sprintf("file:%s?_pragma=busy_timeout(5000)", path)
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("store: open database for inspection: %w", err)
	}

	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("store: connect database for inspection: %w", err)
	}

	return db, nil
}

// openForInspection opens a connection that must not modify committed content.
// It prefers a read-only handle and only falls back to a plain handle when WAL
// recovery requires write access (for example after a crashed writer), so a
// pending upgrade remains inspectable instead of failing the command.
func openForInspection(path string) (*sql.DB, error) {
	db, err := openReadOnly(path)
	if err == nil {
		return db, nil
	}

	fallback, fallbackErr := openInspect(path)
	if fallbackErr != nil {
		return nil, err
	}
	return fallback, nil
}

// Close releases the database handle.
func (s *Store) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

// Path returns the database file path.
func (s *Store) Path() string {
	return s.path
}

// DB exposes the underlying handle for queries within this package and for
// package tests. Callers outside the store must not use it to bypass the
// transactional mutation API.
func (s *Store) DB() *sql.DB {
	return s.db
}

// JournalMode returns the current journal_mode (normally "wal").
func (s *Store) JournalMode() (string, error) {
	var value any
	if err := s.db.QueryRow(`PRAGMA journal_mode`).Scan(&value); err != nil {
		return "", fmt.Errorf("store: read journal_mode: %w", err)
	}
	return strings.ToLower(fmt.Sprintf("%v", value)), nil
}

// Synchronous returns the current synchronous level as a readable name
// ("off", "normal", "full", "extra"). SQLite reports it numerically.
func (s *Store) Synchronous() (string, error) {
	var value any
	if err := s.db.QueryRow(`PRAGMA synchronous`).Scan(&value); err != nil {
		return "", fmt.Errorf("store: read synchronous: %w", err)
	}

	switch v := value.(type) {
	case int64:
		switch v {
		case 0:
			return "off", nil
		case 1:
			return "normal", nil
		case 2:
			return "full", nil
		case 3:
			return "extra", nil
		default:
			return fmt.Sprintf("%d", v), nil
		}
	default:
		return strings.ToLower(fmt.Sprintf("%v", v)), nil
	}
}

// Checkpoint flushes the write-ahead log into the main database file. It is
// used before backups and before inspecting the file directly.
func (s *Store) Checkpoint() error {
	if _, err := s.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
		return fmt.Errorf("store: checkpoint: %w", err)
	}
	return nil
}

// CheckpointFile flushes the write-ahead log of the database at path into the
// main database file, so the single file carries every committed row. It is
// used before relocating a database (for example when a legacy
// `.flow/config/flow.db` moves to `.flow/flow.db`), where moving the main file
// without its `-wal` companion would silently drop the newest transactions.
//
// Unlike Open it never applies a schema migration, so an up-to-date reader is
// not required to inspect the file safely.
func CheckpointFile(path string) error {
	if strings.TrimSpace(path) == "" {
		return fmt.Errorf("store: database path must not be empty")
	}

	db, err := openHandle(path)
	if err != nil {
		return err
	}

	if _, err := db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
		_ = db.Close()
		return fmt.Errorf("store: checkpoint database file: %w", err)
	}

	if err := db.Close(); err != nil {
		return fmt.Errorf("store: close after checkpoint: %w", err)
	}
	return nil
}
