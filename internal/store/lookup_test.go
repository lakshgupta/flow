package store

import (
	"errors"
	"strings"
	"testing"
)

// TestPathLookupIsIndexedAndSingleQuery is durability finding L6's acceptance
// test: a path lookup is an indexed query on `documents.path`, so it does not
// list (or even load) every document row.
func TestPathLookupIsIndexedAndSingleQuery(t *testing.T) {
	s, _ := openTestStore(t)

	for _, spec := range []struct{ id, path string }{
		{"notes/a", "content/notes/a.md"},
		{"notes/b", "content/notes/b.md"},
		{"home", "home.md"},
	} {
		doc := newNote(spec.id, "notes")
		doc.Path = spec.path
		if _, err := s.CreateDocument(doc); err != nil {
			t.Fatalf("CreateDocument(%s) error = %v", spec.id, err)
		}
	}

	fetched, err := s.GetDocumentByPath("content/notes/b.md")
	if err != nil {
		t.Fatalf("GetDocumentByPath() error = %v", err)
	}
	if fetched.ID != "notes/b" {
		t.Fatalf("fetched.ID = %q, want notes/b", fetched.ID)
	}

	if _, err := s.GetDocumentByPath("content/notes/missing.md"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetDocumentByPath(missing) error = %v, want ErrNotFound", err)
	}

	// The query planner must use the path index rather than scanning documents.
	rows, err := s.DB().Query(
		`EXPLAIN QUERY PLAN SELECT id FROM documents WHERE path = ?`,
		"content/notes/b.md",
	)
	if err != nil {
		t.Fatalf("EXPLAIN QUERY PLAN error = %v", err)
	}
	defer rows.Close()

	var plan strings.Builder
	for rows.Next() {
		var (
			id      int
			parent  int
			notUsed int
			detail  string
		)
		if err := rows.Scan(&id, &parent, &notUsed, &detail); err != nil {
			t.Fatalf("scan query plan error = %v", err)
		}
		plan.WriteString(detail)
		plan.WriteString("\n")
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate query plan error = %v", err)
	}

	if !strings.Contains(plan.String(), "documents_path_idx") {
		t.Fatalf("query plan does not use documents_path_idx:\n%s", plan.String())
	}
	if strings.Contains(plan.String(), "SCAN documents") {
		t.Fatalf("path lookup scans the whole documents table:\n%s", plan.String())
	}
}
