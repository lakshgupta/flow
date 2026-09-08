package config

import (
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestParseValidWorkspaceConfig(t *testing.T) {
	t.Parallel()

	workspace, err := Parse([]byte("gui:\n  port: 4317\n  panelWidths:\n    leftRatio: 0.28\n    rightRatio: 0.22\n"))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	if workspace.GUI.Port != 4317 {
		t.Fatalf("workspace.GUI.Port = %d, want 4317", workspace.GUI.Port)
	}
	if workspace.GUI.Appearance != AppearanceSystem {
		t.Fatalf("workspace.GUI.Appearance = %q, want %q", workspace.GUI.Appearance, AppearanceSystem)
	}

	if workspace.GUI.PanelWidths.LeftRatio != 0.28 || workspace.GUI.PanelWidths.RightRatio != 0.22 {
		t.Fatalf("workspace.GUI.PanelWidths = %#v, want 0.28/0.22", workspace.GUI.PanelWidths)
	}
}

func TestCommandTimeoutDefaultsWhenUnset(t *testing.T) {
	t.Parallel()

	workspace, err := Parse([]byte("gui:\n  port: 4317\n"))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	if workspace.EffectiveCommandTimeout() != DefaultCommandTimeout {
		t.Fatalf("EffectiveCommandTimeout() = %v, want %v", workspace.EffectiveCommandTimeout(), DefaultCommandTimeout)
	}
}

func TestCommandTimeoutParsesConfiguredDuration(t *testing.T) {
	t.Parallel()

	workspace, err := Parse([]byte("gui:\n  port: 4317\ncommands:\n  timeout: 30m\n"))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	if workspace.EffectiveCommandTimeout() != 30*time.Minute {
		t.Fatalf("EffectiveCommandTimeout() = %v, want 30m", workspace.EffectiveCommandTimeout())
	}
}

func TestParseRejectsInvalidCommandTimeout(t *testing.T) {
	t.Parallel()

	_, err := Parse([]byte("gui:\n  port: 4317\ncommands:\n  timeout: forever\n"))
	if err == nil {
		t.Fatal("Parse() error = nil, want validation error")
	}

	if !strings.Contains(err.Error(), "commands.timeout") {
		t.Fatalf("Parse() error = %v, want commands.timeout validation", err)
	}
}

func TestParseRejectsNonPositiveCommandTimeout(t *testing.T) {
	t.Parallel()

	_, err := Parse([]byte("gui:\n  port: 4317\ncommands:\n  timeout: 0s\n"))
	if err == nil {
		t.Fatal("Parse() error = nil, want validation error")
	}

	if !strings.Contains(err.Error(), "greater than zero") {
		t.Fatalf("Parse() error = %v, want positive-duration validation", err)
	}
}

func TestWriteAndReadRoundTripPreservesCommandTimeout(t *testing.T) {
	t.Parallel()

	path := filepath.Join(t.TempDir(), "flow.yaml")
	workspace := DefaultWorkspace()
	workspace.Commands.Timeout = "45m"

	if err := Write(path, workspace); err != nil {
		t.Fatalf("Write() error = %v", err)
	}

	readBack, err := Read(path)
	if err != nil {
		t.Fatalf("Read() error = %v", err)
	}

	if readBack.Commands.Timeout != "45m" {
		t.Fatalf("readBack.Commands.Timeout = %q, want 45m", readBack.Commands.Timeout)
	}
	if readBack.EffectiveCommandTimeout() != 45*time.Minute {
		t.Fatalf("EffectiveCommandTimeout() = %v, want 45m", readBack.EffectiveCommandTimeout())
	}
}

func TestParseRejectsInvalidPort(t *testing.T) {
	t.Parallel()

	_, err := Parse([]byte("gui:\n  port: 70000\n"))
	if err == nil {
		t.Fatal("Parse() error = nil, want validation error")
	}

	if !strings.Contains(err.Error(), "gui.port") {
		t.Fatalf("Parse() error = %v, want gui.port validation", err)
	}
}

func TestWriteAndReadRoundTrip(t *testing.T) {
	t.Parallel()

	configPath := filepath.Join(t.TempDir(), ".flow", FileName)
	input := Workspace{GUI: GUI{Port: 4317, Appearance: AppearanceDark, PanelWidths: PanelWidths{LeftRatio: 0.27, RightRatio: 0.21}, GraphDirectoryColors: map[string]string{"execution": GraphDirectoryColorSage, "execution/parser": GraphDirectoryColorSky}}}

	if err := Write(configPath, input); err != nil {
		t.Fatalf("Write() error = %v", err)
	}

	loaded, err := Read(configPath)
	if err != nil {
		t.Fatalf("Read() error = %v", err)
	}

	if !reflect.DeepEqual(loaded, input) {
		t.Fatalf("Read() = %#v, want %#v", loaded, input)
	}
}

func TestDefaultWorkspaceUsesDefaultGUIPort(t *testing.T) {
	t.Parallel()

	workspace := DefaultWorkspace()
	if workspace.GUI.Port != DefaultGUIPort {
		t.Fatalf("DefaultWorkspace().GUI.Port = %d, want %d", workspace.GUI.Port, DefaultGUIPort)
	}
	if workspace.GUI.Appearance != AppearanceSystem {
		t.Fatalf("DefaultWorkspace().GUI.Appearance = %q, want %q", workspace.GUI.Appearance, AppearanceSystem)
	}

	if workspace.GUI.PanelWidths.LeftRatio != DefaultLeftPanelRatio || workspace.GUI.PanelWidths.RightRatio != DefaultRightPanelRatio {
		t.Fatalf("DefaultWorkspace().GUI.PanelWidths = %#v, want default ratios", workspace.GUI.PanelWidths)
	}
}

func TestParseDefaultsMissingPanelWidths(t *testing.T) {
	t.Parallel()

	workspace, err := Parse([]byte("gui:\n  port: 4317\n"))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	if workspace.GUI.PanelWidths.LeftRatio != DefaultLeftPanelRatio || workspace.GUI.PanelWidths.RightRatio != DefaultRightPanelRatio {
		t.Fatalf("workspace.GUI.PanelWidths = %#v, want default ratios", workspace.GUI.PanelWidths)
	}
}

func TestParseRejectsInvalidAppearance(t *testing.T) {
	t.Parallel()

	_, err := Parse([]byte("gui:\n  port: 4317\n  appearance: sepia\n"))
	if err == nil {
		t.Fatal("Parse() error = nil, want validation error")
	}

	if !strings.Contains(err.Error(), "gui.appearance") {
		t.Fatalf("Parse() error = %v, want gui.appearance validation", err)
	}
}

func TestParseClampsInvalidPanelWidths(t *testing.T) {
	t.Parallel()

	workspace, err := Parse([]byte("gui:\n  port: 4317\n  panelWidths:\n    leftRatio: 0.95\n    rightRatio: 0.4\n"))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	if workspace.GUI.PanelWidths.LeftRatio != DefaultLeftPanelRatio || workspace.GUI.PanelWidths.RightRatio != DefaultRightPanelRatio {
		t.Fatalf("workspace.GUI.PanelWidths = %#v, want default ratios after clamp", workspace.GUI.PanelWidths)
	}
}

func TestParseValidGraphDirectoryColors(t *testing.T) {
	t.Parallel()

	workspace, err := Parse([]byte("gui:\n  port: 4317\n  graphDirectoryColors:\n    execution: mint\n    execution/parser: sky\n"))
	if err != nil {
		t.Fatalf("Parse() error = %v", err)
	}

	if workspace.GUI.GraphDirectoryColors["execution"] != GraphDirectoryColorMint {
		t.Fatalf("workspace.GUI.GraphDirectoryColors[execution] = %q, want %q", workspace.GUI.GraphDirectoryColors["execution"], GraphDirectoryColorMint)
	}
	if workspace.GUI.GraphDirectoryColors["execution/parser"] != GraphDirectoryColorSky {
		t.Fatalf("workspace.GUI.GraphDirectoryColors[execution/parser] = %q, want %q", workspace.GUI.GraphDirectoryColors["execution/parser"], GraphDirectoryColorSky)
	}
}

func TestParseRejectsInvalidGraphDirectoryColor(t *testing.T) {
	t.Parallel()

	_, err := Parse([]byte("gui:\n  port: 4317\n  graphDirectoryColors:\n    execution: neon\n"))
	if err == nil {
		t.Fatal("Parse() error = nil, want validation error")
	}

	if !strings.Contains(err.Error(), "gui.graphDirectoryColors") {
		t.Fatalf("Parse() error = %v, want gui.graphDirectoryColors validation", err)
	}
}
