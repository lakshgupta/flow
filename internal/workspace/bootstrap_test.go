package workspace

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/lex/flow/internal/buildinfo"
	"github.com/lex/flow/internal/config"
	"github.com/lex/flow/internal/markdown"
)

func TestEnsureInitializedCreatesWorkspaceBaseline(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	if err := EnsureInitialized(root); err != nil {
		t.Fatalf("EnsureInitialized() error = %v", err)
	}

	gitignorePath := filepath.Join(root.FlowPath, ".gitignore")
	gitignoreData, err := os.ReadFile(gitignorePath)
	if err != nil {
		t.Fatalf("ReadFile(.gitignore) error = %v", err)
	}
	if string(gitignoreData) != WorkspaceGitignoreContent {
		t.Fatalf(".gitignore = %q, want %q", string(gitignoreData), WorkspaceGitignoreContent)
	}

	// Configuration is canonical in the store: initializing a workspace must not
	// create a flow.yaml file.
	if _, err := os.Stat(root.ConfigPath); !os.IsNotExist(err) {
		t.Fatalf("Stat(config) err = %v, want flow.yaml absent", err)
	}
	if _, err := os.Stat(FlowDatabasePath(root.FlowPath)); err != nil {
		t.Fatalf("Stat(flow.db) error = %v", err)
	}
	workspaceConfig, err := WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("WorkspaceConfig() error = %v", err)
	}
	if workspaceConfig.GUI.Port != config.DefaultGUIPort {
		t.Fatalf("configured port = %d, want default %d", workspaceConfig.GUI.Port, config.DefaultGUIPort)
	}

	homePath := filepath.ToSlash(filepath.Join(DataDirName, HomeFileName))
	home := mustLoadDocument(t, root, homePath)
	if home.Kind() != markdown.HomeType {
		t.Fatalf("stored home kind = %q, want %q", home.Kind(), markdown.HomeType)
	}
}

func TestEnsureInitializedSnapshotsBeforeVersionUpgrade(t *testing.T) {
	t.Parallel()

	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	if err := EnsureInitialized(root); err != nil {
		t.Fatalf("EnsureInitialized() error = %v", err)
	}

	// Simulate the workspace having last been opened by an older binary.
	markerPath := filepath.Join(root.ConfigDirPath, VersionFileName)
	if err := os.WriteFile(markerPath, []byte("0.0.1\n"), 0o644); err != nil {
		t.Fatalf("WriteFile(version marker) error = %v", err)
	}

	if err := EnsureInitialized(root); err != nil {
		t.Fatalf("EnsureInitialized() second run error = %v", err)
	}

	backupsDir := filepath.Join(root.ConfigDirPath, BackupsDirName)
	entries, err := os.ReadDir(backupsDir)
	if err != nil {
		t.Fatalf("ReadDir(backups) error = %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("snapshot count = %d, want 1", len(entries))
	}
	if !strings.HasPrefix(entries[0].Name(), "0.0.1-") {
		t.Fatalf("snapshot dir = %q, want a 0.0.1- prefix", entries[0].Name())
	}

	snapshotDir := filepath.Join(backupsDir, entries[0].Name())
	if _, err := os.Stat(filepath.Join(snapshotDir, "flow.db")); err != nil {
		t.Fatalf("snapshot database missing: %v", err)
	}

	// The version marker advances only after a successful initialization.
	markerData, err := os.ReadFile(markerPath)
	if err != nil {
		t.Fatalf("ReadFile(version marker) error = %v", err)
	}
	if strings.TrimSpace(string(markerData)) != buildinfo.ProjectVersion() {
		t.Fatalf("version marker = %q, want %q", strings.TrimSpace(string(markerData)), buildinfo.ProjectVersion())
	}
}
