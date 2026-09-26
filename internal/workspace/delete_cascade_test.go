package workspace

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
)

// TestEveryDocumentDeletePathCascadesReferences is durability finding L3's
// acceptance test: every document delete path removes the document's revisions
// and attachment rows in the same transaction, so no orphan row can be left
// behind. `IntegrityCheck` now fails on orphan rows, which makes each step here a
// direct assertion.
func TestEveryDocumentDeletePathCascadesReferences(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	documents := []struct {
		path  string
		id    string
		title string
		body  string
	}{
		{"data/content/demo/20260920-001-NOTE-a.md", "demo/a", "A", "A body\n"},
		{"data/content/demo/20260920-002-NOTE-b.md", "demo/b", "B", "See [[demo > A]].\n"},
		{"data/content/other/20260920-003-NOTE-c.md", "other/c", "C", "C body\n"},
		{"data/content/graph2/20260920-004-NOTE-d.md", "graph2/d", "D", "D body\n"},
		{"data/content/graph2/20260920-005-NOTE-e.md", "graph2/e", "E", "E body\n"},
	}
	for _, document := range documents {
		writeMutationDocument(t, filepath.Join(root.FlowPath, filepath.FromSlash(document.path)), markdown.NoteDocument{
			Metadata: markdown.NoteMetadata{
				CommonFields: markdown.CommonFields{
					ID:    document.id,
					Type:  markdown.NoteType,
					Graph: filepath.ToSlash(filepath.Dir(document.path)),
					Title: document.title,
				},
			},
			Body: document.body,
		})
	}
	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	// Give every document that gets deleted a recorded asset and a second
	// revision, so a non-cascading delete path has something to orphan.
	for _, index := range []int{0, 1, 2, 3, 4} {
		document := documents[index]
		if _, err := SaveUploadedAsset(root, "asset.png", bytes.NewReader([]byte("bytes")), document.path); err != nil {
			t.Fatalf("SaveUploadedAsset(%s) error = %v", document.path, err)
		}
		if _, err := UpdateDocumentByPath(root, document.path, DocumentPatch{Title: stringPointer(document.title + " updated")}); err != nil {
			t.Fatalf("UpdateDocumentByPath(%s) error = %v", document.path, err)
		}
	}

	database := openAttachmentStoreForTest(t, root)
	assertNoOrphans := func(step string) {
		t.Helper()
		if err := database.IntegrityCheck(); err != nil {
			t.Fatalf("%s left the store inconsistent: %v", step, err)
		}
	}

	// 1. Plain delete by path.
	if _, err := DeleteDocumentByPath(root, documents[2].path); err != nil {
		t.Fatalf("DeleteDocumentByPath() error = %v", err)
	}
	assertNoOrphans("DeleteDocumentByPath")

	// 2. Forced delete of a document another document references.
	if _, _, err := ForceDeleteDocumentByPath(root, documents[0].path); err != nil {
		t.Fatalf("ForceDeleteDocumentByPath() error = %v", err)
	}
	assertNoOrphans("ForceDeleteDocumentByPath")

	// 3. Delete by id.
	if _, err := DeleteDocumentByID(root, documents[1].id); err != nil {
		t.Fatalf("DeleteDocumentByID() error = %v", err)
	}
	assertNoOrphans("DeleteDocumentByID")

	// 4. Merge deletes the merged-away document.
	if _, err := MergeDocuments(root, MergeDocumentsInput{DocumentIDs: []string{documents[3].id, documents[4].id}}); err != nil {
		t.Fatalf("MergeDocuments() error = %v", err)
	}
	assertNoOrphans("MergeDocuments")

	// 5. Graph delete.
	if err := DeleteGraph(root, "graph2"); err != nil {
		t.Fatalf("DeleteGraph() error = %v", err)
	}
	assertNoOrphans("DeleteGraph")

	// Every seeded document is gone (the fixture workspace has no home row), and
	// no attachment may point at a document that no longer exists.
	remaining, err := database.ListDocuments(store.DocumentFilter{})
	if err != nil {
		t.Fatalf("ListDocuments() error = %v", err)
	}
	if len(remaining) != 0 {
		ids := make([]string, 0, len(remaining))
		for _, document := range remaining {
			ids = append(ids, document.ID)
		}
		t.Fatalf("remaining documents = %v, want none", ids)
	}

	attachments, err := database.ListAllAttachments()
	if err != nil {
		t.Fatalf("ListAllAttachments() error = %v", err)
	}
	for _, attachment := range attachments {
		if attachment.DocumentID == "" {
			continue
		}
		if _, err := database.GetDocument(attachment.DocumentID); err == nil {
			continue
		} else if !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("GetDocument(%s) error = %v", attachment.DocumentID, err)
		}
		t.Fatalf("attachment %s still points at the deleted document %s", attachment.Path, attachment.DocumentID)
	}
}

// TestRenameGraphKeepsContentReachableWhenTheDiskRenameFails is durability
// finding L4's acceptance test: the store rows are committed before the on-disk
// directory moves, so a failure in the on-disk step cannot leave the workspace's
// content unreachable or its asset references pointing at files that are gone.
func TestRenameGraphKeepsContentReachableWhenTheDiskRenameFails(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("a read-only directory does not block renames for root")
	}

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	documentPath := "data/content/demo/20260920-006-NOTE-renamed.md"
	writeMutationDocument(t, filepath.Join(root.FlowPath, filepath.FromSlash(documentPath)), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "demo/renamed", Type: markdown.NoteType, Graph: "demo", Title: "Renamed"},
		},
		Body: "Body\n",
	})
	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}
	asset, err := SaveUploadedAsset(root, "diagram.png", bytes.NewReader([]byte("bytes")), documentPath)
	if err != nil {
		t.Fatalf("SaveUploadedAsset() error = %v", err)
	}

	// The graph directory is only an export-tree location now (document content
	// lives in the store), so create it explicitly to give the on-disk rename
	// something to actually fail on.
	if err := os.MkdirAll(filepath.Join(root.GraphsPath, "demo"), 0o755); err != nil {
		t.Fatalf("MkdirAll(graph dir) error = %v", err)
	}

	// Make the graphs directory read-only so the directory rename fails at the
	// exact step the ordering protects.
	if err := os.Chmod(root.GraphsPath, 0o555); err != nil {
		t.Fatalf("Chmod(graphs) error = %v", err)
	}
	t.Cleanup(func() { _ = os.Chmod(root.GraphsPath, 0o755) })

	if err := RenameGraph(root, "demo", "renamed"); err == nil {
		t.Fatal("RenameGraph() error = nil, want the on-disk rename to fail")
	} else if !strings.Contains(err.Error(), "store rows are already updated") {
		t.Fatalf("RenameGraph() error = %v, want the stale-export-tree explanation", err)
	}

	// The content is still reachable: the store rows carry the new graph, and the
	// workspace reads normally.
	if !GraphExists(root, "renamed") {
		t.Fatal("GraphExists(renamed) = false, want the store rows to carry the rename")
	}
	documents, err := LoadDocuments(root.FlowPath)
	if err != nil {
		t.Fatalf("LoadDocuments() error = %v", err)
	}
	found := false
	for _, item := range documents {
		if item.Document.ID() != "demo/renamed" {
			continue
		}
		found = true
		if item.Path != "data/content/renamed/20260920-006-NOTE-renamed.md" {
			t.Fatalf("document path = %q, want the renamed graph path", item.Path)
		}
	}
	if !found {
		t.Fatal("the renamed document is not readable after a failed disk rename")
	}

	// The asset reference (and its inlined bytes) is still intact, so a later
	// delete can still find and drop it.
	database := openAttachmentStoreForTest(t, root)
	attachment, err := database.GetAttachment(asset.RelativePath)
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if string(attachment.Content) != "bytes" {
		t.Fatalf("attachment.Content = %q, want the inlined bytes to survive", string(attachment.Content))
	}

	if err := database.IntegrityCheck(); err != nil {
		t.Fatalf("IntegrityCheck() error = %v", err)
	}
}
