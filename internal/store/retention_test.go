package store

import (
	"fmt"
	"testing"
)

// rewriteBody saves a new body for an existing document, the way an editor
// autosave does.
func rewriteBody(t *testing.T, s *Store, id string, body string) Document {
	t.Helper()

	current, err := s.GetDocument(id)
	if err != nil {
		t.Fatalf("GetDocument(%s) error = %v", id, err)
	}
	current.BodyJSON = body
	updated, err := s.UpdateDocument(current)
	if err != nil {
		t.Fatalf("UpdateDocument(%s) error = %v", id, err)
	}
	return updated
}

// TestUpdateDocumentAppliesRetentionToHistory proves an autosave-heavy document
// cannot grow history without bound: after more saves than the policy allows,
// exactly the newest DefaultRevisionRetention snapshots survive and the newest
// one still matches the live body.
func TestUpdateDocumentAppliesRetentionToHistory(t *testing.T) {
	s, _ := openTestStore(t)

	if _, err := s.CreateDocument(newNote("doc-retain", "demo")); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	updates := DefaultRevisionRetention + 5
	for index := 0; index < updates; index++ {
		rewriteBody(t, s, "doc-retain", fmt.Sprintf(`[{"type":"paragraph","data":{"text":"rev %d"}}]`, index))
	}

	revisions, err := s.ListRevisions("doc-retain")
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}
	if len(revisions) != DefaultRevisionRetention {
		t.Fatalf("retained revisions = %d, want %d", len(revisions), DefaultRevisionRetention)
	}

	for index := 1; index < len(revisions); index++ {
		if revisions[index].ID <= revisions[index-1].ID {
			t.Fatalf("retained revisions are not the newest in order: %d after %d", revisions[index].ID, revisions[index-1].ID)
		}
	}

	document, err := s.GetDocument("doc-retain")
	if err != nil {
		t.Fatalf("GetDocument() error = %v", err)
	}
	newest := revisions[len(revisions)-1]
	if newest.BodyJSON != document.BodyJSON {
		t.Fatalf("newest revision body = %q, want the live body %q", newest.BodyJSON, document.BodyJSON)
	}
	oldestKept := fmt.Sprintf(`[{"type":"paragraph","data":{"text":"rev %d"}}]`, updates-DefaultRevisionRetention)
	if revisions[0].BodyJSON != oldestKept {
		t.Fatalf("oldest retained revision = %q, want %q", revisions[0].BodyJSON, oldestKept)
	}
}

// TestPruneRevisionsTrimsWholeDatabase covers the maintenance entry point used
// for databases that accumulated history before the policy existed: every
// document is trimmed to the limit, the newest revision is always kept, and the
// documents themselves are never touched.
func TestPruneRevisionsTrimsWholeDatabase(t *testing.T) {
	s, _ := openTestStore(t)

	for _, id := range []string{"doc-a", "doc-b"} {
		if _, err := s.CreateDocument(newNote(id, "demo")); err != nil {
			t.Fatalf("CreateDocument(%s) error = %v", id, err)
		}
		for index := 0; index < 9; index++ {
			rewriteBody(t, s, id, fmt.Sprintf(`[{"type":"paragraph","data":{"text":"%s rev %d"}}]`, id, index))
		}
	}

	before := map[string]Document{}
	for _, id := range []string{"doc-a", "doc-b"} {
		document, err := s.GetDocument(id)
		if err != nil {
			t.Fatalf("GetDocument(%s) error = %v", id, err)
		}
		before[id] = document
	}

	removed, err := s.PruneRevisions(3)
	if err != nil {
		t.Fatalf("PruneRevisions(3) error = %v", err)
	}
	if removed != 14 {
		t.Fatalf("removed = %d, want 14 (2 documents x 10 revisions, keeping 3 each)", removed)
	}

	for id, want := range before {
		revisions, err := s.ListRevisions(id)
		if err != nil {
			t.Fatalf("ListRevisions(%s) error = %v", id, err)
		}
		if len(revisions) != 3 {
			t.Fatalf("retained revisions for %s = %d, want 3", id, len(revisions))
		}
		if newest := revisions[len(revisions)-1]; newest.BodyJSON != want.BodyJSON {
			t.Fatalf("newest revision for %s = %q, want the live body %q", id, newest.BodyJSON, want.BodyJSON)
		}

		after, err := s.GetDocument(id)
		if err != nil {
			t.Fatalf("GetDocument(%s) error = %v", id, err)
		}
		if after.BodyJSON != want.BodyJSON || after.Title != want.Title || !after.UpdatedAt.Equal(want.UpdatedAt) {
			t.Fatalf("document %s changed during pruning:\n got %+v\nwant %+v", id, after, want)
		}
	}

	// Pruning is idempotent once the policy already holds.
	removed, err = s.PruneRevisions(3)
	if err != nil {
		t.Fatalf("PruneRevisions(3) second run error = %v", err)
	}
	if removed != 0 {
		t.Fatalf("second PruneRevisions(3) removed = %d, want 0", removed)
	}

	// A nonsensical limit still keeps one revision, so a document never loses
	// the snapshot of its current body.
	removed, err = s.PruneRevisions(0)
	if err != nil {
		t.Fatalf("PruneRevisions(0) error = %v", err)
	}
	if removed != 4 {
		t.Fatalf("removed = %d, want 4 (3 kept revisions per document down to 1)", removed)
	}
	for id, want := range before {
		revisions, err := s.ListRevisions(id)
		if err != nil {
			t.Fatalf("ListRevisions(%s) error = %v", id, err)
		}
		if len(revisions) != 1 {
			t.Fatalf("retained revisions for %s = %d, want 1", id, len(revisions))
		}
		if revisions[0].BodyJSON != want.BodyJSON {
			t.Fatalf("only revision for %s = %q, want the live body %q", id, revisions[0].BodyJSON, want.BodyJSON)
		}
	}
}
