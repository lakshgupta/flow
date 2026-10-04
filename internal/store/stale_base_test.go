package store

import (
	"errors"
	"strings"
	"testing"
	"time"
)

// TestDeclaredStaleBaseIsRejected pins the guard behind the lost home.md write
// observed on 2026-09-27 (revision 806 committed a new body at 21:09:33;
// revision 807 put the previous body back at 21:09:49 while the desktop app held
// the older copy in memory).
//
// The mechanism it protects against: `updateDocumentTx` writes the caller's
// whole `body_json`, so a writer that saves a document it loaded *before*
// another writer's commit rolls the body back, reports success, and hides the
// revert inside an ordinary-looking revision. A caller that declares the
// snapshot it read (Document.BaseUpdatedAt) is now rejected instead.
//
// This replaces the characterization test that documented the hazard: the same
// scenario now asserts the commit survives.
func TestDeclaredStaleBaseIsRejected(t *testing.T) {
	s, _ := openTestStore(t)

	created, err := s.CreateDocument(newNote("doc-stale-base", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	originalBody := created.BodyJSON

	// A client loads the document and keeps this copy — the desktop app holding
	// home in memory, or any reader-then-writer. The base it will declare is the
	// timestamp the API handed it, which is second-precision.
	stale, err := s.GetDocument("doc-stale-base")
	if err != nil {
		t.Fatalf("GetDocument(stale copy) error = %v", err)
	}
	if stale.BodyJSON != originalBody {
		t.Fatalf("stale copy body = %q, want %q", stale.BodyJSON, originalBody)
	}
	base := stale.UpdatedAt

	// A second writer commits a new body, as `flow node update --id home --body`
	// did, and its commit lands a couple of seconds after the stale read. The
	// timestamp is set directly so the scenario is reproducible regardless of how
	// fast the test runs: the guard compares at second granularity, which is the
	// precision clients are given.
	committed := stale
	committed.BodyJSON = `[{"type":"paragraph","data":{"text":"committed by the first writer"}}]`
	savedCommit, err := s.UpdateDocument(committed)
	if err != nil {
		t.Fatalf("UpdateDocument(committed) error = %v", err)
	}
	moveUpdatedAt(t, s, "doc-stale-base", savedCommit.UpdatedAt.Add(2*time.Second))
	assertLiveBody(t, s, "doc-stale-base", committed.BodyJSON)

	// The stale client now saves its copy, declaring the base it read. The write
	// is rejected and nothing is written, so the commit survives.
	stale.BaseUpdatedAt = base
	_, err = s.UpdateDocument(stale)
	if !errors.Is(err, ErrStaleDocument) {
		t.Fatalf("UpdateDocument(stale copy) error = %v, want ErrStaleDocument", err)
	}
	var staleError StaleDocumentError
	if !errors.As(err, &staleError) {
		t.Fatalf("UpdateDocument(stale copy) error = %v, want a StaleDocumentError", err)
	}
	if staleError.ID != "doc-stale-base" {
		t.Errorf("StaleDocumentError.ID = %q, want %q", staleError.ID, "doc-stale-base")
	}
	if !staleError.Base.Equal(base) {
		t.Errorf("StaleDocumentError.Base = %v, want %v", staleError.Base, base)
	}
	if !staleError.Live.After(staleError.Base) {
		t.Errorf("StaleDocumentError.Live = %v, want a time after Base %v", staleError.Live, staleError.Base)
	}
	if !strings.Contains(staleError.Error(), "doc-stale-base") {
		t.Errorf("StaleDocumentError.Error() = %q, want it to name the document", staleError.Error())
	}

	// The rejection left the live row exactly as the first writer committed it,
	// and appended no revision of its own.
	assertLiveBody(t, s, "doc-stale-base", committed.BodyJSON)
	revisions, err := s.ListRevisions("doc-stale-base")
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}
	newest := revisions[len(revisions)-1]
	if newest.BodyJSON != committed.BodyJSON {
		t.Fatalf("newest revision body = %q, want the committed body %q", newest.BodyJSON, committed.BodyJSON)
	}
}

// TestUpdateWithCurrentSecondPrecisionBaseSucceeds guards the false-conflict
// hazard: documents expose their updated_at at second precision (core formats
// frontmatter timestamps as RFC3339), so a client echoing back the timestamp it
// read is fractionally behind the live value. That must never read as stale.
//
// The live row is given a fixed sub-second timestamp so the check is exact and
// independent of how fast the test runs.
func TestUpdateWithCurrentSecondPrecisionBaseSucceeds(t *testing.T) {
	s, _ := openTestStore(t)

	created, err := s.CreateDocument(newNote("doc-second-base", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	live := time.Date(2026, time.September, 27, 21, 9, 49, 886000000, time.UTC)
	moveUpdatedAt(t, s, "doc-second-base", live)

	update := created
	update.BodyJSON = `[{"type":"paragraph","data":{"text":"saved against a truncated base"}}]`
	// time.RFC3339 is the layout the API hands to clients: it drops the
	// sub-second part, so the base is strictly before the stored value.
	update.BaseUpdatedAt = live.Truncate(time.Second)

	saved, err := s.UpdateDocument(update)
	if err != nil {
		t.Fatalf("UpdateDocument(truncated base) error = %v, want nil", err)
	}
	if saved.BodyJSON != update.BodyJSON {
		t.Fatalf("saved body = %q, want %q", saved.BodyJSON, update.BodyJSON)
	}
	assertLiveBody(t, s, "doc-second-base", update.BodyJSON)
}

// moveUpdatedAt rewrites a row's updated_at to an exact instant, simulating a
// second writer whose commit landed at a known time.
func moveUpdatedAt(t *testing.T, s *Store, id string, when time.Time) {
	t.Helper()

	if _, err := s.db.Exec(`UPDATE documents SET updated_at = ? WHERE id = ?`, formatTime(when), id); err != nil {
		t.Fatalf("move updated_at for %s: %v", id, err)
	}
}

// TestUndeclaredBaseWritesUnconditionally pins the escape hatch: a zero base
// means the caller declares no precondition, which is what creates, imports,
// migrations, and repairs rely on. Without it, the guard would break every
// whole-document writer that legitimately overwrites.
func TestUndeclaredBaseWritesUnconditionally(t *testing.T) {
	s, _ := openTestStore(t)

	created, err := s.CreateDocument(newNote("doc-no-base", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	// A writer that never read the document still wins over a newer commit.
	overwrite := newNote("doc-no-base", "demo")
	overwrite.BodyJSON = `[{"type":"paragraph","data":{"text":"imported"}}]`
	if _, err := s.UpdateDocument(overwrite); err != nil {
		t.Fatalf("UpdateDocument(no base) error = %v", err)
	}
	assertLiveBody(t, s, "doc-no-base", overwrite.BodyJSON)

	// A caller that mints a timestamp ahead of the store's (clock skew) is not a
	// conflict either: only a strictly older base is.
	ahead := newNote("doc-no-base", "demo")
	ahead.BodyJSON = `[{"type":"paragraph","data":{"text":"from a fast clock"}}]`
	ahead.BaseUpdatedAt = created.UpdatedAt.Add(time.Hour)
	if _, err := s.UpdateDocument(ahead); err != nil {
		t.Fatalf("UpdateDocument(future base) error = %v, want nil", err)
	}
	assertLiveBody(t, s, "doc-no-base", ahead.BodyJSON)
}

// TestStaleBaseRejectsTheWholeBatch verifies that a conflict inside
// ApplyUpdatesAndDelete aborts the transaction: multi-document work (a graph
// delete, a reference-stripping rewrite) is all-or-nothing, so a stale member
// must not leave the rest half-applied.
func TestStaleBaseRejectsTheWholeBatch(t *testing.T) {
	s, _ := openTestStore(t)

	doomed, err := s.CreateDocument(newNote("doc-batch-doomed", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument(doomed) error = %v", err)
	}
	referencer, err := s.CreateDocument(newNote("doc-batch-referencer", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument(referencer) error = %v", err)
	}

	rewrite := referencer
	rewrite.BodyJSON = `[{"type":"paragraph","data":{"text":"stripped"}}]`
	rewrite.BaseUpdatedAt = referencer.UpdatedAt.Add(-time.Hour)

	err = s.ApplyUpdatesAndDelete([]string{doomed.ID}, []Document{rewrite})
	if !errors.Is(err, ErrStaleDocument) {
		t.Fatalf("ApplyUpdatesAndDelete(stale rewrite) error = %v, want ErrStaleDocument", err)
	}

	// Neither half applied.
	if _, err := s.GetDocument("doc-batch-doomed"); err != nil {
		t.Fatalf("GetDocument(doomed) error = %v, want the delete to have been rolled back", err)
	}
	assertLiveBody(t, s, "doc-batch-referencer", referencer.BodyJSON)
}

// TestStaleBaseRejectsARename verifies the guard covers identity changes too: a
// rename carries the body, so a stale base must not be allowed to move a
// document that another writer has since updated.
func TestStaleBaseRejectsARename(t *testing.T) {
	s, _ := openTestStore(t)

	created, err := s.CreateDocument(newNote("doc-rename-stale", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	rename := created
	rename.ID = "doc-rename-stale-next"
	rename.BaseUpdatedAt = created.UpdatedAt.Add(-time.Hour)
	if _, err := s.RenameDocument("doc-rename-stale", rename); !errors.Is(err, ErrStaleDocument) {
		t.Fatalf("RenameDocument(stale base) error = %v, want ErrStaleDocument", err)
	}

	if _, err := s.GetDocument("doc-rename-stale"); err != nil {
		t.Fatalf("GetDocument(old id) error = %v, want the rename to have been rolled back", err)
	}
	if _, err := s.GetDocument("doc-rename-stale-next"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetDocument(new id) error = %v, want ErrNotFound", err)
	}
}

func assertLiveBody(t *testing.T, s *Store, id string, want string) {
	t.Helper()

	document, err := s.GetDocument(id)
	if err != nil {
		t.Fatalf("GetDocument(%s) error = %v", id, err)
	}
	if document.BodyJSON != want {
		t.Fatalf("live body = %q, want %q", document.BodyJSON, want)
	}
}
