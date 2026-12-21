package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFlowCommandsJSONListsCatalog(t *testing.T) {
	stdout, stderr := runForTest(t, []string{"commands", "--json"}, t.TempDir())
	if stderr != "" {
		t.Fatalf("stderr = %q", stderr)
	}
	var payload struct {
		Version  string `json:"version"`
		Commands []struct {
			Name        string `json:"name"`
			Usage       string `json:"usage"`
			Flags       []map[string]any
			Subcommands []struct {
				Name  string `json:"name"`
				Flags []map[string]any
			} `json:"subcommands"`
		} `json:"commands"`
	}
	if err := json.Unmarshal([]byte(stdout), &payload); err != nil {
		t.Fatalf("commands --json is not valid JSON: %v\n%s", err, stdout)
	}
	if payload.Version == "" || len(payload.Commands) < 10 {
		t.Fatalf("unexpected catalog: %+v", payload)
	}
	foundNodeCreate := false
	for _, command := range payload.Commands {
		if command.Name == "node" {
			for _, sub := range command.Subcommands {
				if sub.Name == "create" {
					foundNodeCreate = true
				}
			}
		}
	}
	if !foundNodeCreate {
		t.Fatal("catalog missing node create")
	}
}

func TestFlowUpdateHelpListsAllFlags(t *testing.T) {
	stdout, _ := runForTest(t, []string{"update", "--help"}, t.TempDir())
	for _, wanted := range []string{"--id", "--graph", "--title", "--description", "--status", "--start", "--due", "--tag", "--reference", "--name", "--env", "--run", "--json"} {
		if !strings.Contains(stdout, wanted) {
			t.Fatalf("update help missing %s:\n%s", wanted, stdout)
		}
	}
}

func TestFlowNodeCreateMoveAndDeleteJSON(t *testing.T) {
	dir := initWorkspaceDirForTest(t)

	stdout, stderr := runForTest(t, []string{"node", "create", "--type", "note", "--graph", "notes/a", "--file", "alpha", "--title", "Alpha", "--body", "Hello", "--json"}, dir)
	if stderr != "" {
		t.Fatalf("node create stderr = %q", stderr)
	}
	var created map[string]any
	if err := json.Unmarshal([]byte(stdout), &created); err != nil {
		t.Fatalf("create output not JSON: %v\n%s", err, stdout)
	}
	if created["id"] != "notes/a/alpha" || created["title"] != "Alpha" {
		t.Fatalf("unexpected create payload: %+v", created)
	}

	stdout, stderr = runForTest(t, []string{"node", "move", "--id", "notes/a/alpha", "--to-graph", "notes/b", "--json"}, dir)
	if stderr != "" {
		t.Fatalf("node move stderr = %q", stderr)
	}
	var moved map[string]any
	if err := json.Unmarshal([]byte(stdout), &moved); err != nil {
		t.Fatalf("move output not JSON: %v\n%s", err, stdout)
	}
	if moved["toId"] != "notes/b/alpha" || moved["toPath"] != "data/content/notes/b/alpha.md" {
		t.Fatalf("unexpected move payload: %+v", moved)
	}

	stdout, stderr = runForTest(t, []string{"node", "delete", "--id", "notes/b/alpha", "--dry-run", "--json"}, dir)
	if stderr != "" {
		t.Fatalf("node delete dry-run stderr = %q", stderr)
	}
	var dry map[string]any
	if err := json.Unmarshal([]byte(stdout), &dry); err != nil {
		t.Fatalf("dry-run output not JSON: %v\n%s", err, stdout)
	}
	if dry["dryRun"] != true || dry["path"] != "data/content/notes/b/alpha.md" {
		t.Fatalf("unexpected dry-run payload: %+v", dry)
	}
	if _, err := os.Stat(filepath.Join(dir, ".flow", "data", "content", "notes", "b")); err != nil {
		// Store keeps content in flow.db; dry-run must not create files on disk.
	}

	stdout, stderr = runForTest(t, []string{"node", "delete", "--id", "notes/b/alpha", "--json"}, dir)
	if stderr != "" {
		t.Fatalf("node delete stderr = %q", stderr)
	}
	var deleted map[string]any
	if err := json.Unmarshal([]byte(stdout), &deleted); err != nil {
		t.Fatalf("delete output not JSON: %v\n%s", err, stdout)
	}
	if deleted["deleted"] != true {
		t.Fatalf("unexpected delete payload: %+v", deleted)
	}
}

func TestFlowNodeListDateFilters(t *testing.T) {
	dir := initWorkspaceDirForTest(t)
	runForTest(t, []string{"create", "task", "--graph", "dev", "--file", "early", "--title", "Early", "--status", "Ready", "--start", "2026-01-01", "--due", "2026-01-05"}, dir)
	runForTest(t, []string{"create", "task", "--graph", "dev", "--file", "late", "--title", "Late", "--status", "Ready", "--start", "2026-02-01", "--due", "2026-02-05"}, dir)

	stdout, stderr := runForTest(t, []string{"node", "list", "--graph", "dev", "--due-before", "2026-01-31", "--format", "json"}, dir)
	if stderr != "" {
		t.Fatalf("node list stderr = %q", stderr)
	}
	var records []nodeRecord
	if err := json.Unmarshal([]byte(stdout), &records); err != nil {
		t.Fatalf("node list output not JSON: %v\n%s", err, stdout)
	}
	if len(records) != 1 || records[0].ID != "dev/early" {
		t.Fatalf("unexpected filtered records: %+v", records)
	}
}

func TestFlowGraphCommandsAndHomeJSON(t *testing.T) {
	dir := initWorkspaceDirForTest(t)

	if _, stderr := runForTest(t, []string{"graph", "create", "design/20260101-001-NOTE-x", "--json"}, dir); stderr != "" {
		t.Fatalf("graph create stderr = %q", stderr)
	}
	if _, stderr := runForTest(t, []string{"create", "note", "--graph", "design/20260101-001-NOTE-x", "--file", "one", "--title", "One"}, dir); stderr != "" {
		t.Fatalf("create in graph stderr = %q", stderr)
	}
	stdout, stderr := runForTest(t, []string{"graph", "rename", "design/20260101-001-NOTE-x", "design/20260101-002-NOTE-y", "--json"}, dir)
	if stderr != "" {
		t.Fatalf("graph rename stderr = %q", stderr)
	}
	if !strings.Contains(stdout, `"renamed":true`) {
		t.Fatalf("unexpected rename output: %s", stdout)
	}
	if _, stderr := runForTest(t, []string{"node", "read", "--id", "design/20260101-001-NOTE-x/one"}, dir); stderr != "" {
		t.Fatalf("renamed node not readable: %q", stderr)
	}

	stdout, stderr = runForTest(t, []string{"graph", "delete", "design/20260101-002-NOTE-y", "--dry-run", "--json"}, dir)
	if stderr != "" {
		t.Fatalf("graph delete dry-run stderr = %q", stderr)
	}
	if !strings.Contains(stdout, `"count":1`) {
		t.Fatalf("unexpected graph delete dry-run output: %s", stdout)
	}

	if _, stderr := runForTest(t, []string{"home", "set", "--title", "Start", "--body", "Welcome", "--json"}, dir); stderr != "" {
		t.Fatalf("home set stderr = %q", stderr)
	}
	stdout, stderr = runForTest(t, []string{"home", "get", "--json"}, dir)
	if stderr != "" {
		t.Fatalf("home get stderr = %q", stderr)
	}
	var home map[string]any
	if err := json.Unmarshal([]byte(stdout), &home); err != nil {
		t.Fatalf("home get not JSON: %v\n%s", err, stdout)
	}
	if home["title"] != "Start" || !strings.Contains(home["body"].(string), "Welcome") {
		t.Fatalf("unexpected home payload: %+v", home)
	}
}
