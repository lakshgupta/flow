package workspace

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/lex/flow/internal/markdown"
)

// readDocumentFile resolves the containing `.flow` directory from an absolute
// data path and reads the document from the canonical store. It exists so
// existing tests can select a document the same way they did when content was
// file-backed.
func readDocumentFile(path string) (markdown.Document, error) {
	flowPath, relativePath, err := flowPathForDataPath(path)
	if err != nil {
		return nil, err
	}

	document, err := readStoreDocument(flowPath, relativePath, path)
	if err != nil {
		var notFound DocumentNotFoundError
		if errors.As(err, &notFound) {
			return nil, fmt.Errorf("read document: %w", os.ErrNotExist)
		}
		return nil, err
	}
	return document, nil
}

// mustLoadDocument reads a stored document by `.flow`-relative path, failing
// the test when it is missing.
func mustLoadDocument(t *testing.T, root Root, relativePath string) markdown.Document {
	t.Helper()
	document, err := readDocumentFile(filepath.Join(root.FlowPath, filepath.FromSlash(relativePath)))
	if err != nil {
		t.Fatalf("readDocumentFile(%s) error = %v", relativePath, err)
	}
	return document
}

// assertDocumentAbsent fails the test when a document is still stored at the
// given `.flow`-relative path.
func assertDocumentAbsent(t *testing.T, root Root, relativePath string) {
	t.Helper()
	_, err := readDocumentFile(filepath.Join(root.FlowPath, filepath.FromSlash(relativePath)))
	if err == nil {
		t.Fatalf("document %s is still present in the store", relativePath)
	}
	if !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("readDocumentFile(%s) error = %v, want not exist", relativePath, err)
	}
}

// TestLoadDocumentsIgnoresMarkdownTree proves the workspace read path is
// store-only: removing the markdown tree does not change what LoadDocuments or
// LoadHomeDocument return.
func TestLoadDocumentsIgnoresMarkdownTree(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	if _, err := CreateDocument(root, CreateDocumentInput{
		Type:     markdown.NoteType,
		FileName: "stored",
		ID:       "note-stored",
		Graph:    "content",
		Title:    "Stored",
		Body:     "Stored body\n",
	}); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if _, err := SaveHomeDocument(root, HomeUpdateInput{Title: "Home", Body: "Home body\n"}); err != nil {
		t.Fatalf("SaveHomeDocument() error = %v", err)
	}

	before, _, err := LoadDocumentsBestEffort(root.FlowPath)
	if err != nil {
		t.Fatalf("LoadDocumentsBestEffort() error = %v", err)
	}
	homeBefore, err := LoadHomeDocument(root)
	if err != nil {
		t.Fatalf("LoadHomeDocument() error = %v", err)
	}

	// Put a decoy markdown tree on disk: the store is canonical, so it must be
	// invisible to reads both before and after it is renamed away.
	dataPath := filepath.Join(root.FlowPath, DataDirName, "content")
	if err := os.MkdirAll(dataPath, 0o755); err != nil {
		t.Fatalf("create decoy data tree: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dataPath, "decoy.md"), []byte("# Decoy\n"), 0o644); err != nil {
		t.Fatalf("write decoy markdown: %v", err)
	}
	if err := os.Rename(filepath.Join(root.FlowPath, DataDirName), filepath.Join(root.FlowPath, DataDirName+"-renamed")); err != nil {
		t.Fatalf("rename markdown tree: %v", err)
	}

	after, _, err := LoadDocumentsBestEffort(root.FlowPath)
	if err != nil {
		t.Fatalf("LoadDocumentsBestEffort() after rename error = %v", err)
	}
	if len(after) != len(before) {
		t.Fatalf("document count changed without the markdown tree: before=%d after=%d", len(before), len(after))
	}

	homeAfter, err := LoadHomeDocument(root)
	if err != nil {
		t.Fatalf("LoadHomeDocument() after rename error = %v", err)
	}
	if homeAfter.Body != homeBefore.Body || homeAfter.Metadata.Title != homeBefore.Metadata.Title {
		t.Fatalf("home changed without the markdown tree: before=%#v after=%#v", homeBefore, homeAfter)
	}
}

func TestBootstrappedDatabaseCacheIsBounded(t *testing.T) {
	prefix := t.Name() + "/"
	paths := make([]string, 0, maxBootstrappedDatabaseEntries+10)
	for index := 0; index < maxBootstrappedDatabaseEntries+10; index++ {
		path := fmt.Sprintf("%s%d", prefix, index)
		paths = append(paths, path)
		markDatabaseBootstrapped(path)
	}

	bootstrapMutex.Lock()
	count := len(bootstrappedDatabase)
	bootstrapMutex.Unlock()
	if count > maxBootstrappedDatabaseEntries {
		t.Fatalf("bootstrappedDatabase entries = %d, want <= %d", count, maxBootstrappedDatabaseEntries)
	}

	bootstrapMutex.Lock()
	for _, path := range paths {
		delete(bootstrappedDatabase, path)
	}
	bootstrapMutex.Unlock()
}

// flowPathForDataPath splits an absolute path inside `.flow/data` into the
// `.flow` directory and the path relative to it.
func flowPathForDataPath(path string) (string, string, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", "", fmt.Errorf("resolve document path: %w", err)
	}

	marker := string(os.PathSeparator) + DirName + string(os.PathSeparator)
	index := strings.LastIndex(abs, marker)
	if index < 0 {
		return "", "", fmt.Errorf("document path is not inside %s: %s", DirName, path)
	}

	flowPath := abs[:index] + string(os.PathSeparator) + DirName
	relativePath, err := filepath.Rel(flowPath, abs)
	if err != nil {
		return "", "", fmt.Errorf("resolve relative document path: %w", err)
	}
	return flowPath, filepath.ToSlash(relativePath), nil
}
