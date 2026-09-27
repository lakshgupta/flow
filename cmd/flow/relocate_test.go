package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestCLIRelocatesLegacyDatabaseOnUse recreates the pre-relocation layout by
// hand and proves a normal command migrates it: the database ends up at
// `.flow/flow.db`, the legacy file is gone, and the content is still served.
func TestCLIRelocatesLegacyDatabaseOnUse(t *testing.T) {
	rootDir := initWorkspaceDirForTest(t)

	runForTest(t, []string{
		"create", "note",
		"--graph", "test/20260101-001-FEAT-demo",
		"--file", "hello",
		"--title", "Hello",
		"--description", "relocation probe",
		"--body", "A body.",
	}, rootDir)

	flowPath := filepath.Join(rootDir, ".flow")
	canonical := filepath.Join(flowPath, "flow.db")
	legacy := filepath.Join(flowPath, "config", "flow.db")

	if err := os.MkdirAll(filepath.Dir(legacy), 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		source := canonical + suffix
		if _, err := os.Stat(source); err != nil {
			continue
		}
		if err := os.Rename(source, legacy+suffix); err != nil {
			t.Fatalf("Rename(%s) error = %v", suffix, err)
		}
	}

	stdout, stderr := runForTest(
		t,
		[]string{"node", "list", "--graph", "test/20260101-001-FEAT-demo", "--compact"},
		rootDir,
	)
	if stderr != "" {
		t.Fatalf("node list stderr = %q", stderr)
	}
	if !strings.Contains(stdout, "test/20260101-001-FEAT-demo/hello") {
		t.Fatalf("node list stdout = %q, want the relocated note", stdout)
	}

	if _, err := os.Stat(canonical); err != nil {
		t.Fatalf("canonical database missing after the command: %v", err)
	}
	if _, err := os.Stat(legacy); !os.IsNotExist(err) {
		t.Fatalf("legacy database survived the command: %v", err)
	}
}
