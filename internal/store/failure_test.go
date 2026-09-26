package store

import (
	"database/sql"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// TestKillMidWriteLeavesNoPartialDocumentOrLostRevision is the migration's
// crash-safety test. A helper process opens the database, mutates a document and
// appends a revision inside a transaction, then exits without committing
// (simulating a kill mid-write). Reopening the database must show the original
// document and the original revision count: SQLite discards the uncommitted
// transaction, so there is no partial row and no lost prior revision.
func TestKillMidWriteLeavesNoPartialDocumentOrLostRevision(t *testing.T) {
	if os.Getenv("FLOW_TEST_CRASH_STORE") != "" {
		crashMidWrite()
		return
	}

	s, path := openTestStore(t)
	created, err := s.CreateDocument(newNote("doc-crash", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	command := exec.Command(os.Args[0], "-test.run=^TestKillMidWriteLeavesNoPartialDocumentOrLostRevision$")
	command.Env = append(os.Environ(), "FLOW_TEST_CRASH_STORE="+path)
	if err := command.Run(); err == nil {
		t.Fatal("crash helper exited cleanly, want a mid-write kill")
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("reopen after crash error = %v", err)
	}
	defer func() { _ = reopened.Close() }()

	after, err := reopened.GetDocument("doc-crash")
	if err != nil {
		t.Fatalf("GetDocument() after crash error = %v", err)
	}
	if after.Title != created.Title || after.BodyJSON != created.BodyJSON {
		t.Fatalf("document changed across a killed write: after=%#v created=%#v", after, created)
	}
	revisions, err := reopened.ListRevisions("doc-crash")
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}
	if len(revisions) != 1 {
		t.Fatalf("revisions after a killed write = %d, want 1 (prior revision preserved)", len(revisions))
	}
	if err := reopened.IntegrityCheck(); err != nil {
		t.Fatalf("IntegrityCheck() after a killed write error = %v", err)
	}
}

// crashMidWrite opens the database named by FLOW_TEST_CRASH_STORE, performs an
// uncommitted document update plus revision insert, and exits non-zero without
// committing. It never returns.
func crashMidWrite() {
	path := os.Getenv("FLOW_TEST_CRASH_STORE")
	database, err := Open(path)
	if err != nil {
		os.Exit(2)
	}

	transaction, err := database.DB().Begin()
	if err != nil {
		os.Exit(3)
	}
	partial := `[{"type":"paragraph","data":{"text":"partial"}}]`
	if _, err := transaction.Exec(
		`UPDATE documents SET title = ?, body_json = ? WHERE id = ?`,
		"partial title", partial, "doc-crash",
	); err != nil {
		os.Exit(4)
	}
	if _, err := transaction.Exec(
		`INSERT INTO document_revisions (document_id, body_json, content_format, created_at) VALUES (?, ?, ?, ?)`,
		"doc-crash", partial, DefaultContentFormat, formatTime(time.Now().UTC()),
	); err != nil {
		os.Exit(5)
	}

	// Simulate the process being killed before commit: exit with the
	// transaction still open. SQLite rolls the uncommitted frames back.
	os.Exit(1)
}

// TestBusyWriterReportsLockWithoutCorruption holds a write lock from a second
// connection and requires a store write to fail with a clear busy/locked error
// (no hang, no corruption), leaving the committed content untouched once the
// lock is released.
func TestBusyWriterReportsLockWithoutCorruption(t *testing.T) {
	s, path := openTestStore(t)

	created, err := s.CreateDocument(newNote("doc-lock", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	locker, err := sql.Open("sqlite", fmt.Sprintf("file:%s?_pragma=busy_timeout(5000)", path))
	if err != nil {
		t.Fatalf("open locker connection: %v", err)
	}
	defer func() { _ = locker.Close() }()

	lockTx, err := locker.Begin()
	if err != nil {
		t.Fatalf("begin locker transaction: %v", err)
	}
	if _, err := lockTx.Exec(`UPDATE documents SET title = 'locked title' WHERE id = ?`, "doc-lock"); err != nil {
		t.Fatalf("acquire write lock: %v", err)
	}

	// A short busy_timeout keeps the test fast while exercising the same
	// SQLITE_BUSY path a second Flow process hits.
	shortHandle, err := sql.Open("sqlite", fmt.Sprintf("file:%s?_pragma=busy_timeout(150)&_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)", path))
	if err != nil {
		t.Fatalf("open short-timeout store: %v", err)
	}
	defer func() { _ = shortHandle.Close() }()
	contender := &Store{path: path, db: shortHandle}

	update := created
	update.BodyJSON = `[{"type":"paragraph","data":{"text":"should not persist"}}]`
	_, err = contender.UpdateDocument(update)
	if err == nil {
		t.Fatal("UpdateDocument() error = nil, want a busy/locked error while another writer holds the lock")
	}
	if message := strings.ToLower(err.Error()); !strings.Contains(message, "lock") && !strings.Contains(message, "busy") {
		t.Fatalf("UpdateDocument() error = %v, want a clear busy/locked error", err)
	}

	if err := lockTx.Rollback(); err != nil {
		t.Fatalf("rollback locker transaction: %v", err)
	}

	after, err := s.GetDocument("doc-lock")
	if err != nil {
		t.Fatalf("GetDocument() after lock release error = %v", err)
	}
	if after.BodyJSON != created.BodyJSON || after.Title != created.Title {
		t.Fatalf("document corrupted by a refused write: after=%#v created=%#v", after, created)
	}
	if err := s.IntegrityCheck(); err != nil {
		t.Fatalf("IntegrityCheck() after a refused write error = %v", err)
	}
}
