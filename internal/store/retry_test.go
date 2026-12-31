package store

import (
	"context"
	"database/sql"
	"fmt"
	"sync"
	"testing"
	"time"
)

// holdExternalWriteLockForTest takes the WAL write lock from a separate
// connection and returns a release function. The connection is pinned so the
// transaction stays open.
func holdExternalWriteLockForTest(t *testing.T, databasePath string) func() {
	t.Helper()

	database, err := sql.Open("sqlite", fmt.Sprintf("file:%s?_pragma=busy_timeout(5000)", databasePath))
	if err != nil {
		t.Fatalf("open lock connection: %v", err)
	}
	connection, err := database.Conn(context.Background())
	if err != nil {
		t.Fatalf("pin lock connection: %v", err)
	}
	if _, err := connection.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
		t.Fatalf("begin immediate lock: %v", err)
	}
	if _, err := connection.ExecContext(context.Background(), "UPDATE documents SET title = title"); err != nil {
		t.Fatalf("acquire write lock: %v", err)
	}

	released := false
	return func() {
		if released {
			return
		}
		released = true
		_, _ = connection.ExecContext(context.Background(), "ROLLBACK")
		_ = connection.Close()
		_ = database.Close()
	}
}

// TestUpdateDocumentRetriesTransientWriteLock proves a save that overlaps
// another writer waits and then succeeds instead of surfacing SQLITE_BUSY. In
// WAL mode SQLite fails a second writer immediately rather than honoring
// busy_timeout, so the store must retry.
func TestUpdateDocumentRetriesTransientWriteLock(t *testing.T) {
	s, path := openTestStore(t)

	created, err := s.CreateDocument(newNote("doc-retry", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	release := holdExternalWriteLockForTest(t, path)
	releasedBy := make(chan struct{})
	go func() {
		time.Sleep(150 * time.Millisecond)
		release()
		close(releasedBy)
	}()
	t.Cleanup(func() { release() })

	update := created
	update.BodyJSON = `[{"type":"paragraph","data":{"text":"retried through the lock"}}]`
	updated, err := s.UpdateDocument(update)
	if err != nil {
		t.Fatalf("UpdateDocument() while another writer held the lock error = %v, want a successful retry", err)
	}
	if updated.BodyJSON != update.BodyJSON {
		t.Fatalf("body after retried update = %s, want %s", updated.BodyJSON, update.BodyJSON)
	}

	stored, err := s.GetDocument("doc-retry")
	if err != nil {
		t.Fatalf("GetDocument() error = %v", err)
	}
	if stored.BodyJSON != update.BodyJSON {
		t.Fatalf("stored body = %s, want %s", stored.BodyJSON, update.BodyJSON)
	}
	<-releasedBy
}

func TestWriteLockEntriesAreRemovedAfterUse(t *testing.T) {
	path := t.TempDir() + "/flow.db"
	unlock := lockWrite(path)

	writeLocksMu.Lock()
	_, present := writeLocks[path]
	writeLocksMu.Unlock()
	if !present {
		t.Fatal("write lock entry missing while locked")
	}

	unlock()
	writeLocksMu.Lock()
	_, present = writeLocks[path]
	writeLocksMu.Unlock()
	if present {
		t.Fatal("write lock entry remained after the last unlock")
	}
}

// TestOpenDoesNotWriteWhenSchemaIsCurrent proves opening an up-to-date database
// takes no write lock: with another connection holding the WAL write lock, a
// read-only open and read must still succeed. Before this change `Open` ran
// `CREATE TABLE IF NOT EXISTS schema_migrations` on every open and failed.
func TestOpenDoesNotWriteWhenSchemaIsCurrent(t *testing.T) {
	s, path := openTestStore(t)

	if _, err := s.CreateDocument(newNote("doc-open", "demo")); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	release := holdExternalWriteLockForTest(t, path)
	defer release()

	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("Open() while another writer held the lock error = %v, want no DDL on a current schema", err)
	}
	defer func() { _ = reopened.Close() }()

	document, err := reopened.GetDocument("doc-open")
	if err != nil {
		t.Fatalf("GetDocument() under an external write lock error = %v", err)
	}
	if document.ID != "doc-open" {
		t.Fatalf("document id = %q, want doc-open", document.ID)
	}
}

// TestConcurrentUpdatesAllPersist proves in-process writers are serialized: every
// overlapping save succeeds and appends its own revision, so no edit is lost to
// SQLITE_BUSY.
func TestConcurrentUpdatesAllPersist(t *testing.T) {
	s, _ := openTestStore(t)

	created, err := s.CreateDocument(newNote("doc-concurrent", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	const writers = 4
	bodies := make([]string, writers)
	for index := range bodies {
		bodies[index] = fmt.Sprintf(`[{"type":"paragraph","data":{"text":"writer %d"}}]`, index)
	}

	start := make(chan struct{})
	errors := make([]error, writers)
	var group sync.WaitGroup
	for index := range bodies {
		group.Add(1)
		go func(index int) {
			defer group.Done()
			<-start
			update := created
			update.BodyJSON = bodies[index]
			_, errors[index] = s.UpdateDocument(update)
		}(index)
	}
	close(start)
	group.Wait()

	for index, err := range errors {
		if err != nil {
			t.Fatalf("concurrent UpdateDocument(%d) error = %v, want success", index, err)
		}
	}

	revisions, err := s.ListRevisions("doc-concurrent")
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}
	if len(revisions) != writers+1 {
		t.Fatalf("revisions = %d, want %d (create plus one per save)", len(revisions), writers+1)
	}

	stored, err := s.GetDocument("doc-concurrent")
	if err != nil {
		t.Fatalf("GetDocument() error = %v", err)
	}
	matched := false
	for _, body := range bodies {
		if stored.BodyJSON == body {
			matched = true
		}
	}
	if !matched {
		t.Fatalf("stored body = %s, want one of the concurrent writes", stored.BodyJSON)
	}
}
