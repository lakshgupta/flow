package workspace

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/lex/flow/internal/config"
	"github.com/lex/flow/internal/store"
)

// WorkspaceConfig returns the persisted workspace configuration for root,
// falling back to defaults when the workspace has never been configured.
//
// Configuration is canonical in the store. A legacy `flow.yaml` is imported
// once (see ImportLegacyWorkspaceConfig); a legacy file that cannot be parsed is
// left in place and tolerated here so the workspace still opens, while the
// explicit import API reports the failure.
func WorkspaceConfig(root Root) (config.Workspace, error) {
	_, _ = ImportLegacyWorkspaceConfig(root)

	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return config.Workspace{}, err
	}
	defer func() { _ = database.Close() }()

	record, ok, err := database.GetWorkspaceConfig()
	if err != nil {
		return config.Workspace{}, err
	}
	if !ok {
		return config.DefaultWorkspace(), nil
	}

	workspaceConfig, err := workspaceConfigFromRecord(record)
	if err != nil {
		return config.Workspace{}, err
	}

	// Directory colors are keyed by graph path, so they live in their own table
	// rather than in the config row; merge them back into the model.
	colors, err := database.ReadWorkspaceGraphDirectoryColors()
	if err != nil {
		return config.Workspace{}, err
	}
	if len(colors) > 0 {
		workspaceConfig.GUI.GraphDirectoryColors = colors
	}

	return workspaceConfig, nil
}

// SaveWorkspaceConfig validates and persists a workspace configuration in the
// store, then refreshes the derived index so projections observe the change.
// The store write happens first, so a failed index refresh cannot lose the
// committed configuration.
func SaveWorkspaceConfig(root Root, workspaceConfig config.Workspace) error {
	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return err
	}

	if err := saveWorkspaceConfig(database, workspaceConfig); err != nil {
		_ = database.Close()
		return err
	}
	if err := database.Close(); err != nil {
		return err
	}

	return rebuildIndex(root)
}

// saveWorkspaceConfig writes the config row and the graph directory colors
// through one open store handle.
func saveWorkspaceConfig(database *store.Store, workspaceConfig config.Workspace) error {
	record, err := recordFromWorkspaceConfig(workspaceConfig)
	if err != nil {
		return err
	}

	if err := database.SaveWorkspaceConfig(record); err != nil {
		return err
	}

	return database.ReplaceWorkspaceGraphDirectoryColors(workspaceConfig.GUI.GraphDirectoryColors)
}

// ImportLegacyWorkspaceConfig imports a legacy `.flow/config/flow.yaml` into the
// store once and archives it under `config/backups/`. It reports whether an
// import ran.
//
// The import is skipped when the store already holds configuration (the store
// always wins) or when no legacy file exists. A legacy file the store cannot
// accept is left untouched so an operator can fix it, and the parse or write
// failure is returned.
func ImportLegacyWorkspaceConfig(root Root) (bool, error) {
	legacyPath := root.ConfigPath
	if strings.TrimSpace(legacyPath) == "" {
		legacyPath = filepath.Join(root.ConfigDirPath, ConfigFileName)
	}

	if _, err := os.Stat(legacyPath); err != nil {
		if os.IsNotExist(err) {
			return false, nil
		}
		return false, fmt.Errorf("inspect legacy workspace config: %w", err)
	}

	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return false, err
	}

	if _, ok, err := database.GetWorkspaceConfig(); err != nil {
		_ = database.Close()
		return false, err
	} else if ok {
		// The store is authoritative; a leftover legacy file is ignored rather
		// than re-imported.
		_ = database.Close()
		return false, nil
	}

	legacyConfig, err := config.Read(legacyPath)
	if err != nil {
		_ = database.Close()
		return false, fmt.Errorf("import legacy workspace config %s: %w", legacyPath, err)
	}

	if err := saveWorkspaceConfig(database, legacyConfig); err != nil {
		_ = database.Close()
		return false, err
	}
	if err := database.Close(); err != nil {
		return false, err
	}

	// Archive only after the import is committed, so a crash mid-import leaves
	// the legacy file readable for a retry.
	if err := archiveLegacyConfig(root, legacyPath); err != nil {
		return true, err
	}

	return true, nil
}

// archiveLegacyConfig moves an imported legacy config into the workspace
// backups directory. Nothing is deleted: the file stays readable as an audit of
// the pre-migration settings.
func archiveLegacyConfig(root Root, legacyPath string) error {
	backupsDir := filepath.Join(root.ConfigDirPath, BackupsDirName)
	if err := os.MkdirAll(backupsDir, 0o755); err != nil {
		return fmt.Errorf("create backups directory: %w", err)
	}

	timestamp := time.Now().UTC().Format("20060102T150405.000000000Z")
	target := filepath.Join(backupsDir, fmt.Sprintf("flow.yaml.imported-%s", timestamp))

	if err := os.Rename(legacyPath, target); err != nil {
		return fmt.Errorf("archive legacy workspace config: %w", err)
	}

	return nil
}

// WorkspaceGraphDirectoryColors returns persisted graph directory colors.
func WorkspaceGraphDirectoryColors(root Root) (map[string]string, error) {
	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = database.Close() }()

	return database.ReadWorkspaceGraphDirectoryColors()
}

// ReplaceWorkspaceGraphDirectoryColors replaces persisted graph directory
// colors and refreshes the derived index.
func ReplaceWorkspaceGraphDirectoryColors(root Root, colors map[string]string) error {
	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return err
	}

	if err := database.ReplaceWorkspaceGraphDirectoryColors(colors); err != nil {
		_ = database.Close()
		return err
	}
	if err := database.Close(); err != nil {
		return err
	}

	return rebuildIndex(root)
}

// GraphLayoutPositions returns persisted canvas positions for one graph.
func GraphLayoutPositions(root Root, graphPath string) ([]store.GraphLayoutPosition, error) {
	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = database.Close() }()

	return database.ReadGraphLayoutPositions(graphPath)
}

// WriteGraphLayoutPositions persists canvas positions for one or more nodes.
func WriteGraphLayoutPositions(root Root, positions []store.GraphLayoutPosition) error {
	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return err
	}
	defer func() { _ = database.Close() }()

	return database.WriteGraphLayoutPositions(positions)
}

// GraphLayoutViewport returns the persisted canvas viewport for one graph.
func GraphLayoutViewport(root Root, graphPath string) (store.GraphLayoutViewport, bool, error) {
	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return store.GraphLayoutViewport{}, false, err
	}
	defer func() { _ = database.Close() }()

	return database.ReadGraphLayoutViewport(graphPath)
}

// WriteGraphLayoutViewport persists the canvas viewport for one graph.
func WriteGraphLayoutViewport(root Root, viewport store.GraphLayoutViewport) error {
	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return err
	}
	defer func() { _ = database.Close() }()

	return database.WriteGraphLayoutViewport(viewport)
}

// GraphCanvasSections returns the persisted manual canvas sections for one graph.
func GraphCanvasSections(root Root, graphPath string) ([]store.GraphCanvasSection, error) {
	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return nil, err
	}
	defer func() { _ = database.Close() }()

	return database.ReadGraphCanvasSections(graphPath)
}

// ReplaceGraphCanvasSections makes sections the complete persisted set for one graph.
func ReplaceGraphCanvasSections(root Root, graphPath string, sections []store.GraphCanvasSection) error {
	database, err := openFlowStore(root.FlowPath)
	if err != nil {
		return err
	}
	defer func() { _ = database.Close() }()

	return database.ReplaceGraphCanvasSections(graphPath, sections)
}

// recordFromWorkspaceConfig validates and converts the config model into its
// stored form.
func recordFromWorkspaceConfig(workspaceConfig config.Workspace) (store.WorkspaceConfig, error) {
	// Apply the model's normalization (defaults for unset fields) and validation
	// before persisting, so a partially-specified config is stored exactly as a
	// read-back would report it.
	normalized, err := normalizeWorkspaceConfig(workspaceConfig)
	if err != nil {
		return store.WorkspaceConfig{}, err
	}
	workspaceConfig = normalized

	canvasJSON, err := encodeJSONMap(workspaceConfig.GUI.GraphCanvasEnabled)
	if err != nil {
		return store.WorkspaceConfig{}, fmt.Errorf("encode graph canvas flags: %w", err)
	}

	jiraJSON, err := encodeJSONMap(workspaceConfig.Integrations.Jira)
	if err != nil {
		return store.WorkspaceConfig{}, fmt.Errorf("encode jira integrations: %w", err)
	}

	ahaJSON, err := encodeJSONMap(workspaceConfig.Integrations.Aha)
	if err != nil {
		return store.WorkspaceConfig{}, fmt.Errorf("encode aha integrations: %w", err)
	}

	return store.WorkspaceConfig{
		Port:                   workspaceConfig.GUI.Port,
		Appearance:             workspaceConfig.GUI.Appearance,
		PanelLeftRatio:         workspaceConfig.GUI.PanelWidths.LeftRatio,
		PanelRightRatio:        workspaceConfig.GUI.PanelWidths.RightRatio,
		CommandTimeout:         workspaceConfig.Commands.Timeout,
		GraphCanvasEnabledJSON: canvasJSON,
		JiraJSON:               jiraJSON,
		AhaJSON:                ahaJSON,
	}, nil
}

// normalizeWorkspaceConfig runs a workspace config through the model's own
// normalization and validation by marshaling and re-parsing it, so the caller
// observes the same defaults a persisted-then-read config would.
func normalizeWorkspaceConfig(workspaceConfig config.Workspace) (config.Workspace, error) {
	data, err := config.Marshal(workspaceConfig)
	if err != nil {
		return config.Workspace{}, err
	}

	return config.Parse(data)
}

// workspaceConfigFromRecord converts a stored record back into the config model
// and re-applies defaults and normalization.
func workspaceConfigFromRecord(record store.WorkspaceConfig) (config.Workspace, error) {
	workspaceConfig := config.Workspace{
		GUI: config.GUI{
			Port:       record.Port,
			Appearance: record.Appearance,
			PanelWidths: config.PanelWidths{
				LeftRatio:  record.PanelLeftRatio,
				RightRatio: record.PanelRightRatio,
			},
		},
		Commands: config.Commands{Timeout: record.CommandTimeout},
	}

	if err := decodeJSONMap(record.GraphCanvasEnabledJSON, &workspaceConfig.GUI.GraphCanvasEnabled); err != nil {
		return config.Workspace{}, fmt.Errorf("decode graph canvas flags: %w", err)
	}
	if err := decodeJSONMap(record.JiraJSON, &workspaceConfig.Integrations.Jira); err != nil {
		return config.Workspace{}, fmt.Errorf("decode jira integrations: %w", err)
	}
	if err := decodeJSONMap(record.AhaJSON, &workspaceConfig.Integrations.Aha); err != nil {
		return config.Workspace{}, fmt.Errorf("decode aha integrations: %w", err)
	}

	marshaled, err := config.Marshal(workspaceConfig)
	if err != nil {
		return config.Workspace{}, err
	}
	return config.Parse(marshaled)
}

// encodeJSONMap encodes a map, rendering a nil or empty map as `{}` so the
// stored column is always valid JSON.
func encodeJSONMap[V any](value map[string]V) (string, error) {
	if len(value) == 0 {
		return "{}", nil
	}

	encoded, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return string(encoded), nil
}

// decodeJSONMap decodes a stored JSON column into a map, treating empty input
// as absent.
func decodeJSONMap[V any](encoded string, target *map[string]V) error {
	trimmed := strings.TrimSpace(encoded)
	if trimmed == "" || trimmed == "{}" || trimmed == "null" {
		*target = nil
		return nil
	}
	return json.Unmarshal([]byte(trimmed), target)
}
