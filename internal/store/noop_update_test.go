package store

import (
	"errors"
	"testing"
	"time"
)

// TestUpdateDocumentIdenticalPayloadLeavesRowUntouched proves that an update
// whose every column equals the stored row is a true no-op: the row is not
// rewritten, updated_at does not move, and no revision is appended. Without
// that, every redundant save (an unchanged autosave, a flush with no edits)
// still bumps updated_at — which both churns derived state and invalidates
// every other writer's declared base snapshot, manufacturing conflicts out of
// saves that changed nothing.
//
// The stale-base check still runs before the comparison, so a stale base with
// identical content keeps being rejected exactly as before.
func TestUpdateDocumentIdenticalPayloadLeavesRowUntouched(t *testing.T) {
	s, _ := openTestStore(t)

	if _, err := s.CreateDocument(newNote("doc-identical", "demo")); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	before, err := s.GetDocument("doc-identical")
	if err != nil {
		t.Fatalf("GetDocument() error = %v", err)
	}
	revisionsBefore, err := s.ListRevisions("doc-identical")
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}

	// The redundant save: same row, declared base is the current snapshot.
	identical := before
	identical.BaseUpdatedAt = before.UpdatedAt
	result, err := s.UpdateDocument(identical)
	if err != nil {
		t.Fatalf("UpdateDocument(identical) error = %v", err)
	}
	if formatTime(result.UpdatedAt) != formatTime(before.UpdatedAt) {
		t.Fatalf("returned updated_at = %s, want the stored %s (identical update must not bump it)",
			formatTime(result.UpdatedAt), formatTime(before.UpdatedAt))
	}

	after, err := s.GetDocument("doc-identical")
	if err != nil {
		t.Fatalf("GetDocument(after) error = %v", err)
	}
	if formatTime(after.UpdatedAt) != formatTime(before.UpdatedAt) {
		t.Fatalf("stored updated_at moved on an identical update: %s -> %s",
			formatTime(before.UpdatedAt), formatTime(after.UpdatedAt))
	}
	revisionsAfter, err := s.ListRevisions("doc-identical")
	if err != nil {
		t.Fatalf("ListRevisions(after) error = %v", err)
	}
	if len(revisionsAfter) != len(revisionsBefore) {
		t.Fatalf("revision count changed on an identical update: %d -> %d",
			len(revisionsBefore), len(revisionsAfter))
	}

	// A stale base is still rejected even when the content is identical: the
	// base snapshot check must keep running before the no-op comparison.
	stale := before
	stale.BaseUpdatedAt = before.UpdatedAt.Add(-time.Hour)
	if _, err := s.UpdateDocument(stale); !errors.Is(err, ErrStaleDocument) {
		t.Fatalf("UpdateDocument(stale identical) error = %v, want ErrStaleDocument", err)
	}
	staleRejected, err := s.GetDocument("doc-identical")
	if err != nil {
		t.Fatalf("GetDocument(after stale) error = %v", err)
	}
	if formatTime(staleRejected.UpdatedAt) != formatTime(before.UpdatedAt) {
		t.Fatalf("a rejected stale write moved updated_at: %s -> %s",
			formatTime(before.UpdatedAt), formatTime(staleRejected.UpdatedAt))
	}

	// Positive control: a real field change still commits — updated_at moves,
	// and a metadata-only change still appends no body revision.
	change := staleRejected
	change.BaseUpdatedAt = staleRejected.UpdatedAt
	change.Title = "Renamed identical"
	committed, err := s.UpdateDocument(change)
	if err != nil {
		t.Fatalf("UpdateDocument(title change) error = %v", err)
	}
	if formatTime(committed.UpdatedAt) == formatTime(before.UpdatedAt) {
		t.Fatalf("updated_at = %s after a title change, want a new timestamp", formatTime(committed.UpdatedAt))
	}
	revisionsFinal, err := s.ListRevisions("doc-identical")
	if err != nil {
		t.Fatalf("ListRevisions(final) error = %v", err)
	}
	if len(revisionsFinal) != len(revisionsBefore) {
		t.Fatalf("a metadata-only change appended a revision: %d -> %d",
			len(revisionsBefore), len(revisionsFinal))
	}
}
