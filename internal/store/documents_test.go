package store

import (
	"errors"
	"testing"
)

func newNote(id, graph string) Document {
	return Document{
		ID:          id,
		Type:        "note",
		FeatureSlug: graph,
		Graph:       graph,
		Title:       "Title " + id,
		Description: "Description",
		BodyJSON:    `[{"type":"paragraph","data":{"text":"hello"}}]`,
		Tags:        []string{"alpha", "beta"},
	}
}

func TestDocumentCRUDAndRevisions(t *testing.T) {
	s, _ := openTestStore(t)

	created, err := s.CreateDocument(newNote("doc-1", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if created.ContentFormat != DefaultContentFormat {
		t.Fatalf("ContentFormat = %q, want %q", created.ContentFormat, DefaultContentFormat)
	}

	fetched, err := s.GetDocument("doc-1")
	if err != nil {
		t.Fatalf("GetDocument() error = %v", err)
	}
	if fetched.Title != "Title doc-1" {
		t.Fatalf("title = %q, want %q", fetched.Title, "Title doc-1")
	}
	if len(fetched.Tags) != 2 || fetched.Tags[0] != "alpha" || fetched.Tags[1] != "beta" {
		t.Fatalf("tags = %v, want [alpha beta]", fetched.Tags)
	}
	if fetched.BodyJSON != created.BodyJSON {
		t.Fatalf("body = %q, want %q", fetched.BodyJSON, created.BodyJSON)
	}

	// Create records the initial revision.
	revisions, err := s.ListRevisions("doc-1")
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}
	if len(revisions) != 1 {
		t.Fatalf("revisions after create = %d, want 1", len(revisions))
	}

	// A body change appends exactly one revision.
	bodyUpdate := fetched
	bodyUpdate.BodyJSON = `[{"type":"paragraph","data":{"text":"changed"}}]`
	updated, err := s.UpdateDocument(bodyUpdate)
	if err != nil {
		t.Fatalf("UpdateDocument(body) error = %v", err)
	}
	if !updated.CreatedAt.Equal(created.CreatedAt) {
		t.Fatalf("CreatedAt changed on update: %v -> %v", created.CreatedAt, updated.CreatedAt)
	}
	if !updated.UpdatedAt.After(created.UpdatedAt) && !updated.UpdatedAt.Equal(created.UpdatedAt) {
		t.Fatalf("UpdatedAt did not move forward: %v -> %v", created.UpdatedAt, updated.UpdatedAt)
	}
	revisions, err = s.ListRevisions("doc-1")
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}
	if len(revisions) != 2 {
		t.Fatalf("revisions after body update = %d, want 2", len(revisions))
	}
	if revisions[1].BodyJSON != bodyUpdate.BodyJSON {
		t.Fatalf("latest revision body = %q, want %q", revisions[1].BodyJSON, bodyUpdate.BodyJSON)
	}

	// A metadata-only change must not append a body revision.
	metadataUpdate := updated
	metadataUpdate.Title = "Renamed"
	metadataUpdate.TaskStatus = ""
	if _, err := s.UpdateDocument(metadataUpdate); err != nil {
		t.Fatalf("UpdateDocument(metadata) error = %v", err)
	}
	revisions, err = s.ListRevisions("doc-1")
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}
	if len(revisions) != 2 {
		t.Fatalf("revisions after metadata update = %d, want 2 (unchanged)", len(revisions))
	}

	// Listing honours filters.
	if _, err := s.CreateDocument(newNote("doc-2", "other")); err != nil {
		t.Fatalf("CreateDocument(doc-2) error = %v", err)
	}
	all, err := s.ListDocuments(DocumentFilter{})
	if err != nil {
		t.Fatalf("ListDocuments() error = %v", err)
	}
	if len(all) != 2 {
		t.Fatalf("ListDocuments(all) = %d, want 2", len(all))
	}
	byGraph, err := s.ListDocuments(DocumentFilter{Graph: "demo"})
	if err != nil {
		t.Fatalf("ListDocuments(graph) error = %v", err)
	}
	if len(byGraph) != 1 || byGraph[0].ID != "doc-1" {
		t.Fatalf("ListDocuments(graph=demo) = %v, want [doc-1]", byGraph)
	}
	byType, err := s.ListDocuments(DocumentFilter{Type: "note", FeatureSlug: "other"})
	if err != nil {
		t.Fatalf("ListDocuments(type,feature) error = %v", err)
	}
	if len(byType) != 1 || byType[0].ID != "doc-2" {
		t.Fatalf("ListDocuments(type=note,feature=other) = %v, want [doc-2]", byType)
	}
	noMatch, err := s.ListDocuments(DocumentFilter{Type: "task"})
	if err != nil {
		t.Fatalf("ListDocuments(type=task) error = %v", err)
	}
	if len(noMatch) != 0 {
		t.Fatalf("ListDocuments(type=task) = %d, want 0", len(noMatch))
	}

	// Delete removes the document and its revisions.
	if err := s.DeleteDocument("doc-1"); err != nil {
		t.Fatalf("DeleteDocument() error = %v", err)
	}
	if _, err := s.GetDocument("doc-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetDocument(deleted) error = %v, want ErrNotFound", err)
	}
	revisions, err = s.ListRevisions("doc-1")
	if err != nil {
		t.Fatalf("ListRevisions(deleted) error = %v", err)
	}
	if len(revisions) != 0 {
		t.Fatalf("revisions after delete = %d, want 0", len(revisions))
	}
}

func TestDocumentNotFoundErrors(t *testing.T) {
	s, _ := openTestStore(t)

	if _, err := s.GetDocument("missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetDocument(missing) error = %v, want ErrNotFound", err)
	}
	if _, err := s.UpdateDocument(Document{ID: "missing", Type: "note"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("UpdateDocument(missing) error = %v, want ErrNotFound", err)
	}
	if err := s.DeleteDocument("missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("DeleteDocument(missing) error = %v, want ErrNotFound", err)
	}
}

func TestCreateDocumentRejectsDuplicateID(t *testing.T) {
	s, _ := openTestStore(t)

	if _, err := s.CreateDocument(newNote("doc-1", "demo")); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if _, err := s.CreateDocument(newNote("doc-1", "demo")); err == nil {
		t.Fatal("CreateDocument(duplicate) error = nil, want constraint error")
	}

	revisions, err := s.ListRevisions("doc-1")
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}
	if len(revisions) != 1 {
		t.Fatalf("revisions after failed duplicate create = %d, want 1", len(revisions))
	}
}

// TestRenameDocumentIsAtomicAndCarriesRevisions proves an identity change never
// passes through a state where the document does not exist. The row is renamed
// in place, so the revision history moves with it, a rename onto a taken id is
// refused, and a failure inside the rename transaction leaves the original
// document and its revisions untouched.
func TestRenameDocumentIsAtomicAndCarriesRevisions(t *testing.T) {
	s, _ := openTestStore(t)

	created, err := s.CreateDocument(newNote("doc-1", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	changed := created
	changed.BodyJSON = `[{"type":"paragraph","data":{"text":"changed"}}]`
	if _, err := s.UpdateDocument(changed); err != nil {
		t.Fatalf("UpdateDocument() error = %v", err)
	}

	// The rename carries both revisions instead of resetting history.
	renamed := changed
	renamed.ID = "doc-2"
	renamed.Title = "Renamed"
	renamed.Path = "content/demo/doc-2.md"
	if _, err := s.RenameDocument("doc-1", renamed); err != nil {
		t.Fatalf("RenameDocument() error = %v", err)
	}
	if _, err := s.GetDocument("doc-1"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetDocument(old id) error = %v, want ErrNotFound", err)
	}
	after, err := s.GetDocument("doc-2")
	if err != nil {
		t.Fatalf("GetDocument(new id) error = %v", err)
	}
	if after.BodyJSON != changed.BodyJSON || after.Title != "Renamed" {
		t.Fatalf("renamed document = %#v, want the moved body and new title", after)
	}
	movedRevisions, err := s.ListRevisions("doc-2")
	if err != nil {
		t.Fatalf("ListRevisions(new id) error = %v", err)
	}
	if len(movedRevisions) != 2 {
		t.Fatalf("revisions after rename = %d, want 2 (history carried over)", len(movedRevisions))
	}

	// A rename onto an existing id is refused and changes nothing.
	if _, err := s.CreateDocument(newNote("doc-3", "demo")); err != nil {
		t.Fatalf("CreateDocument(doc-3) error = %v", err)
	}
	conflict := renamed
	conflict.ID = "doc-3"
	if _, err := s.RenameDocument("doc-2", conflict); err == nil {
		t.Fatal("RenameDocument(onto existing id) error = nil, want a constraint error")
	}
	if _, err := s.GetDocument("doc-2"); err != nil {
		t.Fatalf("GetDocument(doc-2) after refused rename error = %v", err)
	}

	// A failure inside the rename transaction must leave the original intact.
	if _, err := s.DB().Exec(`ALTER TABLE document_revisions RENAME TO document_revisions_bak`); err != nil {
		t.Fatalf("rename revisions table: %v", err)
	}
	faulted := renamed
	faulted.ID = "doc-4"
	faulted.BodyJSON = `[{"type":"paragraph","data":{"text":"must not persist"}}]`
	if _, err := s.RenameDocument("doc-2", faulted); err == nil {
		t.Fatal("RenameDocument() error = nil, want a failure while moving revisions")
	}
	if _, err := s.DB().Exec(`ALTER TABLE document_revisions_bak RENAME TO document_revisions`); err != nil {
		t.Fatalf("restore revisions table: %v", err)
	}
	survivor, err := s.GetDocument("doc-2")
	if err != nil {
		t.Fatalf("GetDocument(doc-2) after failed rename error = %v", err)
	}
	if survivor.BodyJSON != changed.BodyJSON {
		t.Fatalf("body after failed rename = %q, want %q", survivor.BodyJSON, changed.BodyJSON)
	}
	if _, err := s.GetDocument("doc-4"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetDocument(doc-4) error = %v, want ErrNotFound", err)
	}
	survivorRevisions, err := s.ListRevisions("doc-2")
	if err != nil {
		t.Fatalf("ListRevisions(doc-2) error = %v", err)
	}
	if len(survivorRevisions) != 2 {
		t.Fatalf("revisions after failed rename = %d, want 2", len(survivorRevisions))
	}
}

// TestUpdateDocumentRollsBackWhenRevisionAppendFails proves the document row and
// its revision history move together: a failure while appending the revision
// must leave the document unchanged.
func TestUpdateDocumentRollsBackWhenRevisionAppendFails(t *testing.T) {
	s, _ := openTestStore(t)

	created, err := s.CreateDocument(newNote("doc-1", "demo"))
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}

	// Force the revision append to fail inside the update transaction.
	if _, err := s.DB().Exec(`ALTER TABLE document_revisions RENAME TO document_revisions_bak`); err != nil {
		t.Fatalf("rename revisions table: %v", err)
	}

	update := created
	update.Title = "Changed title"
	update.BodyJSON = `[{"type":"paragraph","data":{"text":"should not persist"}}]`
	if _, err := s.UpdateDocument(update); err == nil {
		t.Fatal("UpdateDocument() error = nil, want a revision-append failure")
	}

	// Drop the rename so the rest of the store keeps working.
	if _, err := s.DB().Exec(`ALTER TABLE document_revisions_bak RENAME TO document_revisions`); err != nil {
		t.Fatalf("restore revisions table: %v", err)
	}

	after, err := s.GetDocument("doc-1")
	if err != nil {
		t.Fatalf("GetDocument() error = %v", err)
	}
	if after.Title != created.Title {
		t.Fatalf("title after rolled-back update = %q, want %q", after.Title, created.Title)
	}
	if after.BodyJSON != created.BodyJSON {
		t.Fatalf("body after rolled-back update = %q, want %q", after.BodyJSON, created.BodyJSON)
	}
	revisions, err := s.ListRevisions("doc-1")
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}
	if len(revisions) != 1 {
		t.Fatalf("revisions after rolled-back update = %d, want 1", len(revisions))
	}
}

// TestUpdatesAndDeleteAreOneTransaction is durability finding L7's acceptance
// test: reference stripping and the document delete commit together, so a
// failure between them cannot leave a referencer stripped while the document it
// pointed at survives.
func TestUpdatesAndDeleteAreOneTransaction(t *testing.T) {
	s, _ := openTestStore(t)

	if _, err := s.CreateDocument(newNote("referencer", "demo")); err != nil {
		t.Fatalf("CreateDocument(referencer) error = %v", err)
	}

	referencer, err := s.GetDocument("referencer")
	if err != nil {
		t.Fatalf("GetDocument(referencer) error = %v", err)
	}
	stripped := referencer
	stripped.Title = "Reference stripped"

	// The delete cannot succeed (no such document), so the update must roll back
	// with it.
	if err := s.ApplyUpdatesAndDelete([]string{"missing"}, []Document{stripped}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("ApplyUpdatesAndDelete(missing) error = %v, want ErrNotFound", err)
	}
	unchanged, err := s.GetDocument("referencer")
	if err != nil {
		t.Fatalf("GetDocument(referencer) error = %v", err)
	}
	if unchanged.Title != referencer.Title {
		t.Fatalf("referencer title = %q after a failed delete, want %q", unchanged.Title, referencer.Title)
	}

	// With a real target both halves apply.
	if _, err := s.CreateDocument(newNote("target", "demo")); err != nil {
		t.Fatalf("CreateDocument(target) error = %v", err)
	}
	if err := s.ApplyUpdatesAndDelete([]string{"target"}, []Document{stripped}); err != nil {
		t.Fatalf("ApplyUpdatesAndDelete() error = %v", err)
	}

	if _, err := s.GetDocument("target"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("GetDocument(target) error = %v, want ErrNotFound", err)
	}
	updated, err := s.GetDocument("referencer")
	if err != nil {
		t.Fatalf("GetDocument(referencer) error = %v", err)
	}
	if updated.Title != "Reference stripped" {
		t.Fatalf("referencer title = %q, want the stripped update applied", updated.Title)
	}

	if err := s.IntegrityCheck(); err != nil {
		t.Fatalf("IntegrityCheck() error = %v", err)
	}
}

// TestImportDocumentsIsAllOrNothing proves a batch import is one transaction:
// an invalid record anywhere in the batch leaves the store exactly as it was,
// including the valid records that precede it in the batch.
func TestImportDocumentsIsAllOrNothing(t *testing.T) {
	s, _ := openTestStore(t)

	if _, err := s.CreateDocument(newNote("existing", "demo")); err != nil {
		t.Fatalf("seed CreateDocument() error = %v", err)
	}

	broken := newNote("broken", "demo")
	broken.Type = "" // create validation rejects a document without a type

	if _, err := s.ImportDocuments([]Document{
		newNote("import-1", "demo"),
		newNote("import-2", "demo"),
		broken,
	}); err == nil {
		t.Fatal("ImportDocuments() error = nil, want a failure on the invalid record")
	}

	documents, err := s.ListDocuments(DocumentFilter{})
	if err != nil {
		t.Fatalf("ListDocuments() error = %v", err)
	}
	if len(documents) != 1 || documents[0].ID != "existing" {
		t.Fatalf("documents after failed import = %v, want only [existing]", documentIDs(documents))
	}

	// The same batch without the invalid record imports every document, updates
	// the existing one, and appends a revision only for the changed body.
	existing := documents[0]
	existing.Title = "Updated by import"
	imported, err := s.ImportDocuments([]Document{
		newNote("import-1", "demo"),
		newNote("import-2", "demo"),
		existing,
	})
	if err != nil {
		t.Fatalf("ImportDocuments() error = %v", err)
	}
	if imported != 3 {
		t.Fatalf("imported = %d, want 3", imported)
	}

	documents, err = s.ListDocuments(DocumentFilter{})
	if err != nil {
		t.Fatalf("ListDocuments() error = %v", err)
	}
	if len(documents) != 3 {
		t.Fatalf("documents after import = %d, want 3", len(documents))
	}

	revisions, err := s.ListRevisions("existing")
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}
	if len(revisions) != 1 {
		t.Fatalf("revisions on a metadata-only import update = %d, want 1", len(revisions))
	}
	updated, err := s.GetDocument("existing")
	if err != nil {
		t.Fatalf("GetDocument() error = %v", err)
	}
	if updated.Title != "Updated by import" {
		t.Fatalf("title = %q, want %q", updated.Title, "Updated by import")
	}
}

func documentIDs(documents []Document) []string {
	ids := make([]string, 0, len(documents))
	for _, document := range documents {
		ids = append(ids, document.ID)
	}
	return ids
}
