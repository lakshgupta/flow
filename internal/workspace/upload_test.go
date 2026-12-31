package workspace

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
)

// openAttachmentStoreForTest reads the canonical store of a test workspace.
func openAttachmentStoreForTest(t *testing.T, root Root) *store.Store {
	t.Helper()

	database, err := store.Open(FlowDatabasePath(root.FlowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })
	return database
}

// requireNoAssetFile asserts an asset has no on-disk file: since schema v6 the
// bytes live in the store, so `data/` never holds an uploaded asset again.
func requireNoAssetFile(t *testing.T, root Root, relativePath string) {
	t.Helper()

	absolutePath := filepath.Join(root.FlowPath, filepath.FromSlash(relativePath))
	if _, err := os.Stat(absolutePath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Stat(%s) error = %v, want no file on disk", relativePath, err)
	}
}

// TestUploadedAssetIsRecordedAndDeletedWithItsDocument is durability finding M5's
// acceptance test: an upload writes an `attachments` row linked to the document
// it belongs to, and deleting that document removes both the row and the
// on-disk file, so a delete never leaves an orphaned asset behind.
func TestUploadedAssetIsRecordedAndDeletedWithItsDocument(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	documentPath := "data/content/notes/20260920-001-NOTE-attachments.md"
	writeMutationDocument(t, filepath.Join(root.FlowPath, filepath.FromSlash(documentPath)), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "notes/attachments", Type: markdown.NoteType, Graph: "notes", Title: "Attachments"},
		},
		Body: "Body\n",
	})
	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	asset, err := SaveUploadedAsset(root, "Diagram.PNG", bytes.NewReader([]byte("image-bytes")), documentPath)
	if err != nil {
		t.Fatalf("SaveUploadedAsset() error = %v", err)
	}

	if asset.RelativePath != "data/content/notes/diagram.png" {
		t.Fatalf("asset.RelativePath = %q, want data/content/notes/diagram.png", asset.RelativePath)
	}
	if asset.DocumentID != "notes/attachments" {
		t.Fatalf("asset.DocumentID = %q, want notes/attachments", asset.DocumentID)
	}
	if asset.URL != BuildAssetURL(asset.RelativePath) {
		t.Fatalf("asset.URL = %q, want the /api/files URL for %s", asset.URL, asset.RelativePath)
	}

	// The bytes live in the store and never touch disk.
	requireNoAssetFile(t, root, asset.RelativePath)

	database := openAttachmentStoreForTest(t, root)
	attachment, err := database.GetAttachment(asset.RelativePath)
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if attachment.DocumentID != "notes/attachments" {
		t.Fatalf("attachment.DocumentID = %q, want notes/attachments", attachment.DocumentID)
	}
	if !strings.HasPrefix(attachment.Mime, "image/png") {
		t.Fatalf("attachment.Mime = %q, want an image/png type", attachment.Mime)
	}
	if string(attachment.Content) != "image-bytes" {
		t.Fatalf("attachment.Content = %q, want image-bytes", string(attachment.Content))
	}
	if attachment.Size != int64(len("image-bytes")) {
		t.Fatalf("attachment.Size = %d, want %d", attachment.Size, len("image-bytes"))
	}

	// An upload with no document context is recorded as unassociated and must not
	// be touched by a document delete.
	loose, err := SaveUploadedAsset(root, "loose.png", bytes.NewReader([]byte("loose-bytes")), "")
	if err != nil {
		t.Fatalf("SaveUploadedAsset(loose) error = %v", err)
	}
	if loose.DocumentID != "" || loose.RelativePath != "data/uploads/loose.png" {
		t.Fatalf("loose asset = %#v, want an unassociated data/uploads/ asset", loose)
	}

	if _, err := DeleteDocumentByPath(root, documentPath); err != nil {
		t.Fatalf("DeleteDocumentByPath() error = %v", err)
	}

	// The document's row is gone and nothing was left on disk anywhere.
	if _, err := database.GetAttachment(asset.RelativePath); !errors.Is(err, store.ErrAttachmentNotFound) {
		t.Fatalf("GetAttachment() after delete error = %v, want ErrAttachmentNotFound", err)
	}
	requireNoAssetFile(t, root, asset.RelativePath)

	// The unassociated upload survives it, bytes and all.
	storedLoose, err := database.GetAttachment(loose.RelativePath)
	if err != nil {
		t.Fatalf("GetAttachment(loose) error = %v, want the unassociated row to survive", err)
	}
	if string(storedLoose.Content) != "loose-bytes" {
		t.Fatalf("loose attachment.Content = %q, want loose-bytes", string(storedLoose.Content))
	}
	requireNoAssetFile(t, root, loose.RelativePath)
}

// TestUploadInlinesBytesWithoutWritingToDisk is asset-store-writer's acceptance
// test: an upload stores its bytes in the `attachments` table with a matching
// `size` and writes no file anywhere under `data/`, so the data tree is
// exactly unchanged by the upload.
func TestUploadInlinesBytesWithoutWritingToDisk(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	// Warm the store so its one-time bootstrap (which may create directories)
	// happens before the baseline snapshot.
	if _, err := LoadDocuments(root.FlowPath); err != nil {
		t.Fatalf("LoadDocuments() error = %v", err)
	}
	before := listDataFiles(t, root.FlowPath)

	content := []byte("inline-me")
	asset, err := SaveUploadedAsset(root, "diagram.png", bytes.NewReader(content), "")
	if err != nil {
		t.Fatalf("SaveUploadedAsset() error = %v", err)
	}
	if asset.RelativePath != "data/uploads/diagram.png" {
		t.Fatalf("asset.RelativePath = %q, want data/uploads/diagram.png", asset.RelativePath)
	}

	database := openAttachmentStoreForTest(t, root)
	attachment, err := database.GetAttachment(asset.RelativePath)
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if string(attachment.Content) != string(content) {
		t.Fatalf("attachment.Content = %q, want %q", string(attachment.Content), string(content))
	}
	if attachment.Size != int64(len(content)) {
		t.Fatalf("attachment.Size = %d, want %d", attachment.Size, len(content))
	}

	after := listDataFiles(t, root.FlowPath)
	if !slices.Equal(before, after) {
		t.Fatalf("data/ changed by an upload: before = %v, after = %v", before, after)
	}
}

func TestUploadedAssetSizeLimitIsEnforced(t *testing.T) {
	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	content := bytes.Repeat([]byte("x"), MaxUploadedAssetBytes+1)

	if _, err := SaveAsset(root, "data/uploads", "big.bin", content, ""); !errors.Is(err, ErrAssetTooLarge) {
		t.Fatalf("SaveAsset() error = %v, want ErrAssetTooLarge", err)
	}
	if _, err := SaveUploadedAsset(root, "big.bin", bytes.NewReader(content), ""); !errors.Is(err, ErrAssetTooLarge) {
		t.Fatalf("SaveUploadedAsset() error = %v, want ErrAssetTooLarge", err)
	}
}

// listDataFiles returns every file under `data/`, `.flow`-relatively, sorted.
func listDataFiles(t *testing.T, flowPath string) []string {
	t.Helper()

	dataRoot := filepath.Join(flowPath, DataDirName)
	files := []string{}
	err := filepath.WalkDir(dataRoot, func(pathValue string, entry os.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			return err
		}
		if entry.IsDir() {
			return nil
		}
		relative, relErr := filepath.Rel(flowPath, pathValue)
		if relErr != nil {
			return relErr
		}
		files = append(files, filepath.ToSlash(relative))
		return nil
	})
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("WalkDir(%s) error = %v", dataRoot, err)
	}
	slices.Sort(files)
	return files
}

// TestMovingADocumentRepathsItsRecordedAttachments proves the reference map keeps
// naming files that exist: moving a document into another directory moves its
// image and updates the row, so a later delete still finds the file.
func TestMovingADocumentRepathsItsRecordedAttachments(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	documentPath := "data/content/alpha/20260920-002-NOTE-movable.md"
	writeMutationDocument(t, filepath.Join(root.FlowPath, filepath.FromSlash(documentPath)), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "alpha/movable", Type: markdown.NoteType, Graph: "alpha", Title: "Movable"},
		},
		// The image sits alone in its paragraph, which is how the editor's image
		// block renders — that is the shape the asset move walks.
		Body: "Body\n\n![diagram](/api/files?path=data%2Fcontent%2Falpha%2Fdiagram.png)\n",
	})
	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	asset, err := SaveUploadedAsset(root, "diagram.png", bytes.NewReader([]byte("image-bytes")), documentPath)
	if err != nil {
		t.Fatalf("SaveUploadedAsset() error = %v", err)
	}

	moved, err := UpdateDocumentByPath(root, documentPath, DocumentPatch{Graph: stringPointer("beta")})
	if err != nil {
		t.Fatalf("UpdateDocumentByPath() error = %v", err)
	}
	if moved.Path != "data/content/beta/20260920-002-NOTE-movable.md" {
		t.Fatalf("moved.Path = %q, want the beta graph path", moved.Path)
	}

	database := openAttachmentStoreForTest(t, root)
	if _, err := database.GetAttachment(asset.RelativePath); !errors.Is(err, store.ErrAttachmentNotFound) {
		t.Fatalf("old attachment path error = %v, want the row to have moved", err)
	}

	attachments, err := database.ListAttachments("alpha/movable")
	if err != nil {
		t.Fatalf("ListAttachments() error = %v", err)
	}
	if len(attachments) != 1 {
		t.Fatalf("attachments = %d, want 1", len(attachments))
	}
	if attachments[0].Path != "data/content/beta/diagram.png" {
		t.Fatalf("attachment path = %q, want data/content/beta/diagram.png", attachments[0].Path)
	}

	// The row's bytes travelled with it, so deleting the document still drops it.
	movedAttachment, err := database.GetAttachment(attachments[0].Path)
	if err != nil {
		t.Fatalf("GetAttachment(moved) error = %v", err)
	}
	if string(movedAttachment.Content) != "image-bytes" {
		t.Fatalf("moved attachment.Content = %q, want image-bytes", string(movedAttachment.Content))
	}
	requireNoAssetFile(t, root, attachments[0].Path)

	if _, err := DeleteDocumentByPath(root, moved.Path); err != nil {
		t.Fatalf("DeleteDocumentByPath() error = %v", err)
	}
	if _, err := database.GetAttachment(attachments[0].Path); !errors.Is(err, store.ErrAttachmentNotFound) {
		t.Fatalf("GetAttachment(deleted moved asset) error = %v, want ErrAttachmentNotFound", err)
	}
}

// TestMergingKeepsMergedAttachmentsAlive proves a merge does not delete the
// images its merged body still references: they are handed to the merge target
// instead of being removed with their former owner.
func TestMergingKeepsMergedAttachmentsAlive(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	targetPath := "data/content/notes/20260920-003-NOTE-target.md"
	sourcePath := "data/content/notes/20260920-004-NOTE-source.md"
	for _, spec := range []struct{ path, id, title string }{
		{targetPath, "notes/target", "Target"},
		{sourcePath, "notes/source", "Source"},
	} {
		writeMutationDocument(t, filepath.Join(root.FlowPath, filepath.FromSlash(spec.path)), markdown.NoteDocument{
			Metadata: markdown.NoteMetadata{
				CommonFields: markdown.CommonFields{ID: spec.id, Type: markdown.NoteType, Graph: "notes", Title: spec.title},
			},
			Body: spec.title + " body\n",
		})
	}
	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	asset, err := SaveUploadedAsset(root, "source-image.png", bytes.NewReader([]byte("image-bytes")), sourcePath)
	if err != nil {
		t.Fatalf("SaveUploadedAsset() error = %v", err)
	}

	if _, err := MergeDocuments(root, MergeDocumentsInput{DocumentIDs: []string{"notes/target", "notes/source"}}); err != nil {
		t.Fatalf("MergeDocuments() error = %v", err)
	}

	database := openAttachmentStoreForTest(t, root)
	attachment, err := database.GetAttachment(asset.RelativePath)
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if attachment.DocumentID != "notes/target" {
		t.Fatalf("attachment.DocumentID = %q, want notes/target", attachment.DocumentID)
	}
	if string(attachment.Content) != "image-bytes" {
		t.Fatalf("attachment.Content = %q, want the merged body's image bytes to survive", string(attachment.Content))
	}
	requireNoAssetFile(t, root, asset.RelativePath)
}
