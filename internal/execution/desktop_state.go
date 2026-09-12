package execution

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/lex/flow/internal/workspace"
)

// DesktopStateFileName is the transient workspace-local desktop-app process
// metadata file. It is deliberately separate from the web service's
// GUIStateFileName so the desktop app and the browser service can run
// simultaneously for one workspace without interfering with each other.
const DesktopStateFileName = "desktop-app.json"

// DesktopState describes the running desktop app process for one workspace.
type DesktopState struct {
	PID  int    `json:"pid"`
	Port int    `json:"port"`
	URL  string `json:"url"`
}

// DesktopStatePath returns the workspace-local desktop-app state file path.
func DesktopStatePath(root workspace.Root) string {
	return filepath.Join(root.ConfigDirPath, DesktopStateFileName)
}

// ReadDesktopState loads persisted desktop-app process metadata for a
// workspace.
func ReadDesktopState(root workspace.Root) (DesktopState, error) {
	data, err := os.ReadFile(DesktopStatePath(root))
	if err != nil {
		return DesktopState{}, fmt.Errorf("read desktop state: %w", err)
	}

	var state DesktopState
	if err := json.Unmarshal(data, &state); err != nil {
		return DesktopState{}, fmt.Errorf("parse desktop state: %w", err)
	}

	return state, nil
}

// WriteDesktopState persists desktop-app process metadata for a workspace.
func WriteDesktopState(root workspace.Root, state DesktopState) error {
	data, err := json.Marshal(state)
	if err != nil {
		return fmt.Errorf("marshal desktop state: %w", err)
	}

	if err := os.MkdirAll(root.ConfigDirPath, 0o755); err != nil {
		return fmt.Errorf("create desktop state directory: %w", err)
	}

	if err := os.WriteFile(DesktopStatePath(root), data, 0o644); err != nil {
		return fmt.Errorf("write desktop state: %w", err)
	}

	return nil
}

// RemoveDesktopState removes persisted desktop-app process metadata for a
// workspace.
func RemoveDesktopState(root workspace.Root) error {
	if err := os.Remove(DesktopStatePath(root)); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("remove desktop state: %w", err)
	}

	return nil
}
