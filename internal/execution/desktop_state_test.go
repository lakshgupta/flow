package execution

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/lex/flow/internal/workspace"
)

func TestDesktopStatePathUsesConfigDirectory(t *testing.T) {
	root := workspace.Root{FlowPath: t.TempDir(), ConfigDirPath: filepath.Join(t.TempDir(), "config")}

	want := filepath.Join(root.ConfigDirPath, DesktopStateFileName)
	if got := DesktopStatePath(root); got != want {
		t.Fatalf("DesktopStatePath() = %q, want %q", got, want)
	}
}

func TestDesktopStateRoundTrip(t *testing.T) {
	root := workspace.Root{FlowPath: t.TempDir(), ConfigDirPath: filepath.Join(t.TempDir(), "config")}

	state := DesktopState{PID: 1234, Port: 5757, URL: "http://127.0.0.1:5757"}
	if err := WriteDesktopState(root, state); err != nil {
		t.Fatalf("WriteDesktopState() error = %v", err)
	}

	got, err := ReadDesktopState(root)
	if err != nil {
		t.Fatalf("ReadDesktopState() error = %v", err)
	}

	if got.PID != state.PID || got.Port != state.Port || got.URL != state.URL {
		t.Fatalf("ReadDesktopState() = %+v, want %+v", got, state)
	}
}

func TestReadDesktopStateMissingFile(t *testing.T) {
	root := workspace.Root{FlowPath: t.TempDir(), ConfigDirPath: filepath.Join(t.TempDir(), "config")}

	if _, err := ReadDesktopState(root); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("ReadDesktopState() error = %v, want os.ErrNotExist", err)
	}
}

func TestRemoveDesktopState(t *testing.T) {
	root := workspace.Root{FlowPath: t.TempDir(), ConfigDirPath: filepath.Join(t.TempDir(), "config")}

	// Removing a missing file is not an error.
	if err := RemoveDesktopState(root); err != nil {
		t.Fatalf("RemoveDesktopState(missing) error = %v", err)
	}

	state := DesktopState{PID: 1, Port: 2, URL: "u"}
	if err := WriteDesktopState(root, state); err != nil {
		t.Fatalf("WriteDesktopState() error = %v", err)
	}
	if err := RemoveDesktopState(root); err != nil {
		t.Fatalf("RemoveDesktopState() error = %v", err)
	}
	if _, err := os.Stat(DesktopStatePath(root)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("state file still exists after RemoveDesktopState: %v", err)
	}
}
