package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
	"github.com/lex/flow/internal/workspace"
)

// seedPruneWorkspace writes home.md plus one note under rootDir's data tree and
// plants an asset beside the note, the shape a real workspace has.
func seedPruneWorkspace(t *testing.T, rootDir string) (notePath string, assetPath string) {
	t.Helper()

	homePath := filepath.Join(rootDir, ".flow", workspace.DataDirName, "home.md")
	if err := os.MkdirAll(filepath.Dir(homePath), 0o755); err != nil {
		t.Fatalf("MkdirAll(home): %v", err)
	}
	if err := os.WriteFile(homePath, []byte("---\nid: home\ntype: home\ntitle: Home\n---\n\n# Home\n"), 0o644); err != nil {
		t.Fatalf("WriteFile(home): %v", err)
	}

	note := markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "notes/prunable",
				Type:  markdown.NoteType,
				Graph: "notes/prunable",
				Title: "Prunable",
			},
		},
		Body: "Stored before the tree goes away.\n",
	}
	encoded, err := markdown.SerializeDocument(note)
	if err != nil {
		t.Fatalf("SerializeDocument(): %v", err)
	}
	notePath = filepath.Join(rootDir, ".flow", workspace.DataDirName, "content", "notes", "prunable.md")
	if err := os.MkdirAll(filepath.Dir(notePath), 0o755); err != nil {
		t.Fatalf("MkdirAll(note): %v", err)
	}
	if err := os.WriteFile(notePath, encoded, 0o644); err != nil {
		t.Fatalf("WriteFile(note): %v", err)
	}

	assetPath = filepath.Join(filepath.Dir(notePath), "diagram.png")
	if err := os.WriteFile(assetPath, []byte("fake-png-bytes"), 0o644); err != nil {
		t.Fatalf("WriteFile(asset): %v", err)
	}
	return notePath, assetPath
}

func TestImportPruneFlagsAreRejectedWithoutPrune(t *testing.T) {
	for _, args := range [][]string{
		{"import", "--prefer", "store"},
		{"import", "--dry-run"},
	} {
		rootDir := t.TempDir()
		stderr := runExpectErrorForTest(t, args, rootDir)
		if !strings.Contains(stderr, "--prune") {
			t.Fatalf("%v stderr = %q, want it to name --prune", args, stderr)
		}
	}
}

func TestImportPruneRejectsNoBackup(t *testing.T) {
	rootDir := t.TempDir()
	seedPruneWorkspace(t, rootDir)

	stderr := runExpectErrorForTest(t, []string{"import", "--prune", "--no-backup"}, rootDir)
	if !strings.Contains(stderr, "backup") {
		t.Fatalf("stderr = %q, want it to explain the backup conflict", stderr)
	}
	// The refusal happens before anything is touched.
	if _, err := os.Stat(filepath.Join(rootDir, ".flow", workspace.DataDirName, "home.md")); err != nil {
		t.Fatalf("home.md must survive the refusal: %v", err)
	}
}

func TestImportPruneRejectsUnknownPreferValue(t *testing.T) {
	rootDir := t.TempDir()
	stderr := runExpectErrorForTest(t, []string{"import", "--prune", "--prefer", "maybe"}, rootDir)
	if !strings.Contains(stderr, "store") || !strings.Contains(stderr, "markdown") {
		t.Fatalf("stderr = %q, want it to list the valid values", stderr)
	}
}

func TestImportPruneDryRunWritesNothing(t *testing.T) {
	rootDir := t.TempDir()
	notePath, assetPath := seedPruneWorkspace(t, rootDir)

	stdout, stderr := runForTest(t, []string{"import", "--prune", "--dry-run"}, rootDir)
	if stderr != "" {
		t.Fatalf("dry-run stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "Classification:") || !strings.Contains(stdout, "Dry run:") {
		t.Fatalf("dry-run stdout = %q, want a classification report", stdout)
	}
	for _, path := range []string{notePath, assetPath} {
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("dry run must not delete %s: %v", path, err)
		}
	}
	if _, err := os.Stat(filepath.Join(rootDir, ".flow", workspace.ConfigDirName, "backups")); !os.IsNotExist(err) {
		t.Fatalf("dry run must create no backup, stat err = %v", err)
	}
	// The store may exist (opening it to classify is unavoidable), but the dry
	// run must not have written documents. Assert against the table directly:
	// a `flow search` here would bootstrap-import the still-present markdown via
	// BootstrapWorkspace, which is a different, intentional code path.
	storePath := filepath.Join(rootDir, ".flow", workspace.ConfigDirName, "flow.db")
	if _, err := os.Stat(storePath); err == nil {
		database, err := store.Open(storePath)
		if err != nil {
			t.Fatalf("store.Open() error = %v", err)
		}
		documents, err := database.ListDocuments(store.DocumentFilter{})
		_ = database.Close()
		if err != nil {
			t.Fatalf("ListDocuments() error = %v", err)
		}
		if len(documents) != 0 {
			t.Fatalf("dry run wrote %d documents, want 0", len(documents))
		}
	}
}

func TestImportPruneDeletesMarkdownAndInlinesAssets(t *testing.T) {
	rootDir := t.TempDir()
	notePath, assetPath := seedPruneWorkspace(t, rootDir)
	homePath := filepath.Join(rootDir, ".flow", workspace.DataDirName, "home.md")

	stdout, stderr := runForTest(t, []string{"import", "--prune"}, rootDir)
	if stderr != "" {
		t.Fatalf("prune stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "Deleted 2 markdown file(s)") {
		t.Fatalf("prune stdout = %q, want the deletion count", stdout)
	}
	if !strings.Contains(stdout, "Inlined 1 asset file(s)") {
		t.Fatalf("prune stdout = %q, want the asset inlining line", stdout)
	}
	if !strings.Contains(stdout, "Source backup:") {
		t.Fatalf("prune stdout = %q, want the backup path", stdout)
	}

	// Markdown and the inlined asset are gone; only the data root survives.
	for _, path := range []string{notePath, homePath, assetPath} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("prune should have deleted %s, stat err = %v", path, err)
		}
	}
	if _, err := os.Stat(filepath.Dir(notePath)); !os.IsNotExist(err) {
		t.Fatalf("the emptied notes dir should be pruned, stat err = %v", err)
	}
	if _, err := os.Stat(filepath.Join(rootDir, ".flow", workspace.DataDirName)); err != nil {
		t.Fatalf("data root must survive: %v", err)
	}

	// The asset's bytes are in the store under their `.flow`-relative path.
	database, err := store.Open(filepath.Join(rootDir, ".flow", workspace.ConfigDirName, "flow.db"))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	attachment, err := database.GetAttachment("data/content/notes/diagram.png")
	_ = database.Close()
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if string(attachment.Content) != "fake-png-bytes" {
		t.Fatalf("attachment.Content = %q, want fake-png-bytes", string(attachment.Content))
	}

	// Both documents are still in the store and searchable straight away: this
	// is the index-refresh assertion for the import path.
	out, errOut := runForTest(t, []string{"search", "--title", "Prunable", "--compact"}, rootDir)
	if errOut != "" {
		t.Fatalf("search stderr = %q", errOut)
	}
	if !strings.Contains(out, "notes/prunable") {
		t.Fatalf("search stdout = %q, want the freshly imported document", out)
	}
	homeOut, _ := runForTest(t, []string{"search", "--title", "Home", "--compact"}, rootDir)
	if !strings.Contains(homeOut, "home") {
		t.Fatalf("search stdout = %q, want home to be indexed", homeOut)
	}

	// A second prune is a no-op, reported as such.
	stdout, stderr = runForTest(t, []string{"import", "--prune"}, rootDir)
	if stderr != "" {
		t.Fatalf("second prune stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "Deleted 0 markdown file(s)") {
		t.Fatalf("second prune stdout = %q, want an all-zero report", stdout)
	}
}

func TestImportPlainRefreshesDerivedIndex(t *testing.T) {
	rootDir := t.TempDir()
	seedPruneWorkspace(t, rootDir)

	stdout, stderr := runForTest(t, []string{"import", "--no-backup"}, rootDir)
	if stderr != "" {
		t.Fatalf("import stderr = %q, want empty", stderr)
	}
	// The pre-existing output contract for a plain import is unchanged.
	if !strings.Contains(stdout, "Imported 2 document(s) from") {
		t.Fatalf("import stdout = %q, want the original summary line", stdout)
	}

	out, _ := runForTest(t, []string{"search", "--title", "Prunable", "--compact"}, rootDir)
	if !strings.Contains(out, "notes/prunable") {
		t.Fatalf("search stdout = %q, want plain `flow import` to refresh the index too", out)
	}
}

func TestImportPruneReportsKeptFileAndFails(t *testing.T) {
	rootDir := t.TempDir()
	seedPruneWorkspace(t, rootDir)

	badPath := filepath.Join(rootDir, ".flow", workspace.DataDirName, "content", "notes", "bad.md")
	if err := os.WriteFile(badPath, []byte("---\ntype: note\n---\n\nno id here\n"), 0o644); err != nil {
		t.Fatalf("WriteFile(bad): %v", err)
	}

	// Capture both streams: the report goes to stdout, the failure to stderr.
	stdoutBuffer := &bytes.Buffer{}
	stderrBuffer := &bytes.Buffer{}
	exitCode := run([]string{"import", "--prune"}, commandEnv{
		stdout: stdoutBuffer,
		stderr: stderrBuffer,
		getwd: func() (string, error) {
			return rootDir, nil
		},
		userConfigDir: os.UserConfigDir,
	})
	if exitCode == 0 {
		t.Fatalf("exitCode = 0, want non-zero for a kept file; stdout = %q", stdoutBuffer.String())
	}
	if !strings.Contains(stderrBuffer.String(), "kept 1 file") {
		t.Fatalf("stderr = %q, want the kept-file failure", stderrBuffer.String())
	}
	if !strings.Contains(stdoutBuffer.String(), "kept content/notes/bad.md") {
		t.Fatalf("stdout = %q, want the kept file named with its reason", stdoutBuffer.String())
	}
	if _, err := os.Stat(badPath); err != nil {
		t.Fatalf("the unparseable file must be kept: %v", err)
	}
}
