package workspace

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/lex/flow/internal/config"
	"github.com/lex/flow/internal/store"
)

func writeLegacyConfig(t *testing.T, root Root, workspaceConfig config.Workspace) {
	t.Helper()

	if err := os.MkdirAll(root.ConfigDirPath, 0o755); err != nil {
		t.Fatalf("create config dir: %v", err)
	}

	data, err := config.Marshal(workspaceConfig)
	if err != nil {
		t.Fatalf("config.Marshal() error = %v", err)
	}
	if err := os.WriteFile(root.ConfigPath, data, 0o644); err != nil {
		t.Fatalf("write legacy flow.yaml: %v", err)
	}
}

func TestWorkspaceConfigDefaultsWhenUnconfigured(t *testing.T) {
	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	got, err := WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("WorkspaceConfig() error = %v", err)
	}

	if got.GUI.Port != config.DefaultGUIPort {
		t.Fatalf("port = %d, want default %d", got.GUI.Port, config.DefaultGUIPort)
	}
	if got.GUI.Appearance != config.AppearanceSystem {
		t.Fatalf("appearance = %q, want %q", got.GUI.Appearance, config.AppearanceSystem)
	}
	if got.Commands.Timeout != "" {
		t.Fatalf("commands.timeout = %q, want empty (default applies)", got.Commands.Timeout)
	}
	if got.EffectiveCommandTimeout() != config.DefaultCommandTimeout {
		t.Fatalf("effective timeout = %v, want %v", got.EffectiveCommandTimeout(), config.DefaultCommandTimeout)
	}

	// No flow.yaml is ever created for a fresh workspace.
	if _, err := os.Stat(root.ConfigPath); !os.IsNotExist(err) {
		t.Fatalf("flow.yaml exists for a fresh workspace (stat err = %v), want absent", err)
	}
}

func TestLegacyFlowYamlIsImportedAndArchived(t *testing.T) {
	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	legacy := config.DefaultWorkspace()
	legacy.GUI.Port = 5521
	legacy.GUI.Appearance = config.AppearanceDark
	legacy.GUI.PanelWidths = config.PanelWidths{LeftRatio: 0.3, RightRatio: 0.2}
	legacy.Commands.Timeout = "45m"
	legacy.GUI.GraphDirectoryColors = map[string]string{"development": "rose"}
	legacy.GUI.GraphCanvasEnabled = map[string]bool{"development": true}
	legacy.Integrations.SetJiraConfig(config.DefaultServiceAlias, config.JiraConfig{
		Host:     "https://example.atlassian.net",
		Projects: []string{"PROJ"},
	})
	writeLegacyConfig(t, root, legacy)

	imported, err := ImportLegacyWorkspaceConfig(root)
	if err != nil {
		t.Fatalf("ImportLegacyWorkspaceConfig() error = %v", err)
	}
	if !imported {
		t.Fatal("ImportLegacyWorkspaceConfig() imported = false, want true")
	}

	// The legacy file is moved into the backups directory rather than deleted,
	// so an operator can still read the pre-migration settings.
	if _, err := os.Stat(root.ConfigPath); !os.IsNotExist(err) {
		t.Fatalf("flow.yaml still present at %s (stat err = %v), want archived", root.ConfigPath, err)
	}
	backupsDir := filepath.Join(root.ConfigDirPath, BackupsDirName)
	entries, err := os.ReadDir(backupsDir)
	if err != nil {
		t.Fatalf("ReadDir(backups) error = %v", err)
	}
	archived := false
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), "flow.yaml.imported-") {
			archived = true
		}
	}
	if !archived {
		t.Fatalf("no flow.yaml.imported-* archive in %s: %v", backupsDir, entries)
	}

	got, err := WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("WorkspaceConfig() error = %v", err)
	}
	if got.GUI.Port != 5521 || got.GUI.Appearance != config.AppearanceDark {
		t.Fatalf("imported config = %+v, want port 5521 / dark", got.GUI)
	}
	if got.GUI.PanelWidths.LeftRatio != 0.3 || got.GUI.PanelWidths.RightRatio != 0.2 {
		t.Fatalf("imported panel widths = %+v, want 0.3/0.2", got.GUI.PanelWidths)
	}
	if got.Commands.Timeout != "45m" {
		t.Fatalf("imported timeout = %q, want 45m", got.Commands.Timeout)
	}
	if got.GUI.GraphDirectoryColors["development"] != "rose" {
		t.Fatalf("imported directory colors = %v, want development=rose", got.GUI.GraphDirectoryColors)
	}
	if !got.GUI.GraphCanvasEnabled["development"] {
		t.Fatalf("imported canvas flags = %v, want development=true", got.GUI.GraphCanvasEnabled)
	}
	jira, ok := got.Integrations.JiraConfigForAlias(config.DefaultServiceAlias)
	if !ok || jira.Host != "https://example.atlassian.net" || len(jira.Projects) != 1 {
		t.Fatalf("imported jira = %+v ok=%v, want the host and PROJ", jira, ok)
	}

	// Directory colors are imported into the store's own table, not only the
	// config row.
	colors, err := WorkspaceGraphDirectoryColors(root)
	if err != nil {
		t.Fatalf("WorkspaceGraphDirectoryColors() error = %v", err)
	}
	if colors["development"] != "rose" {
		t.Fatalf("store directory colors = %v, want development=rose", colors)
	}
}

func TestLegacyFlowYamlIsNotReimportedWhenStoreHasConfig(t *testing.T) {
	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	legacy := config.DefaultWorkspace()
	legacy.GUI.Port = 5521
	writeLegacyConfig(t, root, legacy)

	if err := SaveWorkspaceConfig(root, config.Workspace{
		GUI: config.GUI{
			Port:        6001,
			Appearance:  config.AppearanceDark,
			PanelWidths: config.PanelWidths{LeftRatio: 0.25, RightRatio: 0.24},
		},
	}); err != nil {
		t.Fatalf("SaveWorkspaceConfig() error = %v", err)
	}

	imported, err := ImportLegacyWorkspaceConfig(root)
	if err != nil {
		t.Fatalf("ImportLegacyWorkspaceConfig() error = %v", err)
	}
	if imported {
		t.Fatal("ImportLegacyWorkspaceConfig() imported = true, want false when the store already has configuration")
	}

	got, err := WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("WorkspaceConfig() error = %v", err)
	}
	if got.GUI.Port != 6001 {
		t.Fatalf("port = %d, want the store value 6001 (the store wins)", got.GUI.Port)
	}

	// The store winning means the stale file is left alone, not silently dropped.
	if _, err := os.Stat(root.ConfigPath); err != nil {
		t.Fatalf("flow.yaml missing (stat err = %v), want it left in place", err)
	}
}

func TestInvalidLegacyFlowYamlIsKeptAndFallsBackToDefaults(t *testing.T) {
	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	if err := os.MkdirAll(root.ConfigDirPath, 0o755); err != nil {
		t.Fatalf("create config dir: %v", err)
	}
	corrupt := "gui:\n  port: not-a-number\n"
	if err := os.WriteFile(root.ConfigPath, []byte(corrupt), 0o644); err != nil {
		t.Fatalf("write corrupt flow.yaml: %v", err)
	}

	if imported, err := ImportLegacyWorkspaceConfig(root); err == nil {
		t.Fatalf("ImportLegacyWorkspaceConfig() error = nil (imported=%v), want a parse failure", imported)
	}

	// The unparseable file is never deleted: an operator must be able to fix it.
	if _, err := os.Stat(root.ConfigPath); err != nil {
		t.Fatalf("corrupt flow.yaml removed (stat err = %v), want it kept", err)
	}

	got, err := WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("WorkspaceConfig() error = %v, want tolerant defaults", err)
	}
	if got.GUI.Port != config.DefaultGUIPort {
		t.Fatalf("port = %d, want default %d", got.GUI.Port, config.DefaultGUIPort)
	}
}

func TestSaveWorkspaceConfigSurvivesIndexRebuild(t *testing.T) {
	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	want := config.DefaultWorkspace()
	want.GUI.Port = 6123
	want.GUI.Appearance = config.AppearanceDark
	want.GUI.PanelWidths = config.PanelWidths{LeftRatio: 0.31, RightRatio: 0.21}
	want.GUI.GraphCanvasEnabled = map[string]bool{"development": true}

	if err := SaveWorkspaceConfig(root, want); err != nil {
		t.Fatalf("SaveWorkspaceConfig() error = %v", err)
	}

	// A derived-index rebuild must not reset or drop store-backed configuration.
	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	got, err := WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("WorkspaceConfig() error = %v", err)
	}
	if got.GUI.Port != 6123 || got.GUI.Appearance != config.AppearanceDark {
		t.Fatalf("config after rebuild = %+v, want port 6123 / dark", got.GUI)
	}
	if got.GUI.PanelWidths.LeftRatio != 0.31 || got.GUI.PanelWidths.RightRatio != 0.21 {
		t.Fatalf("panel widths after rebuild = %+v, want 0.31/0.21", got.GUI.PanelWidths)
	}
	if !got.GUI.GraphCanvasEnabled["development"] {
		t.Fatalf("canvas flags after rebuild = %v, want development=true", got.GUI.GraphCanvasEnabled)
	}
}

func TestGraphLayoutPersistsInStore(t *testing.T) {
	root, err := ResolveLocal(t.TempDir())
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	if positions, err := GraphLayoutPositions(root, "development"); err != nil {
		t.Fatalf("GraphLayoutPositions() error = %v", err)
	} else if len(positions) != 0 {
		t.Fatalf("positions = %v, want none before a write", positions)
	}

	if err := WriteGraphLayoutPositions(root, []store.GraphLayoutPosition{{GraphPath: "development", DocumentID: "doc-a", X: 1, Y: 2}}); err != nil {
		t.Fatalf("WriteGraphLayoutPositions() error = %v", err)
	}
	if err := WriteGraphLayoutViewport(root, store.GraphLayoutViewport{GraphPath: "development", Zoom: 1.25}); err != nil {
		t.Fatalf("WriteGraphLayoutViewport() error = %v", err)
	}

	if err := rebuildIndex(root); err != nil {
		t.Fatalf("rebuildIndex() error = %v", err)
	}

	positions, err := GraphLayoutPositions(root, "development")
	if err != nil {
		t.Fatalf("GraphLayoutPositions() error = %v", err)
	}
	if len(positions) != 1 || positions[0].DocumentID != "doc-a" {
		t.Fatalf("positions after rebuild = %+v, want doc-a", positions)
	}

	viewport, ok, err := GraphLayoutViewport(root, "development")
	if err != nil {
		t.Fatalf("GraphLayoutViewport() error = %v", err)
	}
	if !ok || viewport.Zoom != 1.25 {
		t.Fatalf("viewport after rebuild = %+v ok=%v, want zoom 1.25", viewport, ok)
	}
}
