package store

import (
	"errors"
	"testing"
	"time"
)

func TestDocumentRevisionIncrementsAndSnapshots(t *testing.T) {
	s, _ := openTestStore(t)

	created, err := s.CreateDocument(newNote("doc-revision", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if created.Revision != 1 {
		t.Fatalf("created.Revision = %d, want 1", created.Revision)
	}

	snapshots, err := s.DocumentSnapshots([]string{"doc-revision", "missing", "doc-revision"})
	if err != nil {
		t.Fatalf("DocumentSnapshots() error = %v", err)
	}
	if len(snapshots) != 3 {
		t.Fatalf("snapshots = %#v, want three entries", snapshots)
	}
	if !snapshots[0].Exists || snapshots[0].Revision != 1 || snapshots[0].ID != "doc-revision" {
		t.Fatalf("snapshots[0] = %#v, want existing revision 1", snapshots[0])
	}
	if snapshots[1].Exists || snapshots[1].Revision != 0 || snapshots[1].ID != "missing" {
		t.Fatalf("snapshots[1] = %#v, want missing document", snapshots[1])
	}
	if snapshots[2].Revision != 1 {
		t.Fatalf("duplicate snapshot revision = %d, want 1", snapshots[2].Revision)
	}

	// Metadata-only updates also advance the revision, even though no body
	// revision row is appended.
	rename := created
	rename.Title = "Renamed"
	updated, err := s.UpdateDocument(rename)
	if err != nil {
		t.Fatalf("UpdateDocument(metadata) error = %v", err)
	}
	if updated.Revision != 2 {
		t.Fatalf("updated.Revision = %d, want 2", updated.Revision)
	}

	// A no-op update leaves the revision unchanged.
	noop, _, err := s.UpdateDocumentReportingChange(updated)
	if err != nil {
		t.Fatalf("UpdateDocumentReportingChange(noop) error = %v", err)
	}
	if noop.Revision != 2 {
		t.Fatalf("noop.Revision = %d, want 2", noop.Revision)
	}

	stored, err := s.GetDocument("doc-revision")
	if err != nil {
		t.Fatalf("GetDocument() error = %v", err)
	}
	if stored.Revision != 2 {
		t.Fatalf("stored.Revision = %d, want 2", stored.Revision)
	}
}

func TestBaseRevisionRejectsAStaleWriteWithinTheSameSecond(t *testing.T) {
	s, _ := openTestStore(t)

	created, err := s.CreateDocument(newNote("doc-revision-conflict", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	first := created
	first.Title = "First writer"
	first.BaseRevision = created.Revision
	committed, err := s.UpdateDocument(first)
	if err != nil {
		t.Fatalf("UpdateDocument(first) error = %v", err)
	}
	if committed.Revision != 2 {
		t.Fatalf("committed.Revision = %d, want 2", committed.Revision)
	}

	// The stale writer read revision 1. Its timestamp base is truncated to the
	// same second as the live row, so a timestamp-only check would miss this.
	// The exact revision guard catches it.
	stale := created
	stale.Title = "Stale writer"
	stale.BaseRevision = 1
	stale.BaseUpdatedAt = created.UpdatedAt.Truncate(time.Second)
	_, err = s.UpdateDocument(stale)
	if !errors.Is(err, ErrStaleDocument) {
		t.Fatalf("UpdateDocument(stale revision) error = %v, want ErrStaleDocument", err)
	}
	var staleError StaleDocumentError
	if !errors.As(err, &staleError) {
		t.Fatalf("UpdateDocument(stale revision) error = %v, want a StaleDocumentError", err)
	}
	if staleError.BaseRevision != 1 || staleError.LiveRevision != 2 {
		t.Fatalf("stale error revisions = %d/%d, want 1/2", staleError.BaseRevision, staleError.LiveRevision)
	}

	// Declaring the live revision succeeds even when the timestamp is earlier.
	current := created
	current.Title = "Current writer"
	current.BaseRevision = 2
	current.BaseUpdatedAt = time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	saved, err := s.UpdateDocument(current)
	if err != nil {
		t.Fatalf("UpdateDocument(current revision) error = %v", err)
	}
	if saved.Revision != 3 || saved.Title != "Current writer" {
		t.Fatalf("saved = %#v, want revision 3 with current writer title", saved)
	}
}
