package main

import (
	"bytes"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/lex/flow/internal/config"
	"github.com/lex/flow/internal/core"
	"github.com/lex/flow/internal/execution"
	"github.com/lex/flow/internal/httpapi"
	"github.com/lex/flow/internal/logging"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/store"
	"github.com/lex/flow/internal/workspace"
	_ "modernc.org/sqlite"
)

func TestFlowInitCreatesWorkspaceFilesWithoutChangingMarkdown(t *testing.T) {
	rootDir := t.TempDir()
	configHome := t.TempDir()
	globalWorkspacePath := filepath.Join(t.TempDir(), "global-workspace")
	if _, stderr := runForTest(t, []string{"-g", "configure", "--workspace", globalWorkspacePath}, t.TempDir(), withConfigHome(configHome)); stderr != "" {
		t.Fatalf("global configure stderr = %q, want empty", stderr)
	}

	markdownPath := filepath.Join(rootDir, ".flow", "features", "demo", "notes", "note.md")
	gitignorePath := filepath.Join(rootDir, ".flow", ".gitignore")
	markdownData, err := markdown.SerializeDocument(markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "notes",
				Title: "Note",
			},
		},
		Body: "# note\n\nbody\n",
	})
	if err != nil {
		t.Fatalf("SerializeDocument() error = %v", err)
	}
	markdownBody := string(markdownData)

	if err := os.MkdirAll(filepath.Dir(markdownPath), 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}

	if err := os.WriteFile(markdownPath, []byte(markdownBody), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	stdout, stderr := runForTest(t, []string{"init"}, rootDir, withConfigHome(configHome))
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "Initialized local workspace") {
		t.Fatalf("stdout = %q", stdout)
	}

	workspaceConfig := readStoredWorkspaceConfigForTest(t, rootDir)

	if workspaceConfig.GUI.Port != defaultGUIPort {
		t.Fatalf("workspaceConfig.GUI.Port = %d, want %d", workspaceConfig.GUI.Port, defaultGUIPort)
	}

	if workspaceConfig.GUI.PanelWidths.LeftRatio != config.DefaultLeftPanelRatio || workspaceConfig.GUI.PanelWidths.RightRatio != config.DefaultRightPanelRatio {
		t.Fatalf("workspaceConfig.GUI.PanelWidths = %#v, want default ratios", workspaceConfig.GUI.PanelWidths)
	}

	indexInfo, err := os.Stat(filepath.Join(rootDir, ".flow", workspace.ConfigDirName, workspace.IndexFileName))
	if err != nil {
		t.Fatalf("Stat(index) error = %v", err)
	}

	if indexInfo.Size() == 0 {
		t.Fatalf("index size = %d, want non-zero SQLite database", indexInfo.Size())
	}

	gitignoreData, err := os.ReadFile(gitignorePath)
	if err != nil {
		t.Fatalf("ReadFile(.gitignore) error = %v", err)
	}

	if string(gitignoreData) != workspace.WorkspaceGitignoreContent {
		t.Fatalf(".gitignore = %q, want %q", string(gitignoreData), workspace.WorkspaceGitignoreContent)
	}

	if _, err := os.Stat(filepath.Join(rootDir, ".flow", workspace.ConfigDirName)); err != nil {
		t.Fatalf("Stat(config dir) error = %v", err)
	}

	if _, err := os.Stat(filepath.Join(rootDir, ".flow", workspace.DataDirName)); err != nil {
		t.Fatalf("Stat(data dir) error = %v", err)
	}

	if _, err := os.Stat(filepath.Join(rootDir, ".flow", workspace.DataDirName, workspace.GraphsDirName)); err != nil {
		t.Fatalf("Stat(graphs dir) error = %v", err)
	}

	homeDocument := loadStoredDocumentForTest(t, rootDir, filepath.ToSlash(filepath.Join(workspace.DataDirName, workspace.HomeFileName)))
	if homeDocument.Kind() != markdown.HomeType {
		t.Fatalf("stored home kind = %q, want %q", homeDocument.Kind(), markdown.HomeType)
	}

	markdownAfter, err := os.ReadFile(markdownPath)
	if err != nil {
		t.Fatalf("ReadFile() error = %v", err)
	}

	if string(markdownAfter) != markdownBody {
		t.Fatalf("markdown changed to %q", string(markdownAfter))
	}

	if _, stderr := runForTest(t, []string{"init"}, rootDir, withConfigHome(configHome)); stderr != "" {
		t.Fatalf("second init stderr = %q, want empty", stderr)
	}

	gitignoreAfter, err := os.ReadFile(gitignorePath)
	if err != nil {
		t.Fatalf("ReadFile(.gitignore) after second init error = %v", err)
	}

	if string(gitignoreAfter) != string(gitignoreData) {
		t.Fatalf(".gitignore changed after second init to %q", string(gitignoreAfter))
	}
}

// readStoredWorkspaceConfigForTest reads the store-backed configuration for a
// workspace directory. Configuration is canonical in flow.db, so tests must not
// depend on a flow.yaml file.
func readStoredWorkspaceConfigForTest(t *testing.T, workspaceDir string) config.Workspace {
	t.Helper()

	root, err := workspace.ResolveLocal(workspaceDir)
	if err != nil {
		t.Fatalf("workspace.ResolveLocal() error = %v", err)
	}
	workspaceConfig, err := workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("workspace.WorkspaceConfig() error = %v", err)
	}
	return workspaceConfig
}

func TestFlowConfigureUpdatesLocalGUIPort(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	_, stderr := runForTest(t, []string{"configure", "--gui-port", "5521"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	workspaceConfig := readStoredWorkspaceConfigForTest(t, rootDir)

	if workspaceConfig.GUI.Port != 5521 {
		t.Fatalf("workspaceConfig.GUI.Port = %d, want 5521", workspaceConfig.GUI.Port)
	}
}

func TestFlowConfigureUpdatesAppearanceAndPanelRatios(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)

	_, stderr := runForTest(t, []string{
		"configure",
		"--appearance", "dark",
		"--panel-left-ratio", "0.31",
		"--panel-right-ratio", "0.22",
	}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	workspaceConfig := readStoredWorkspaceConfigForTest(t, rootDir)
	if workspaceConfig.GUI.Appearance != config.AppearanceDark {
		t.Fatalf("workspaceConfig.GUI.Appearance = %q, want %q", workspaceConfig.GUI.Appearance, config.AppearanceDark)
	}
	if workspaceConfig.GUI.PanelWidths.LeftRatio != 0.31 || workspaceConfig.GUI.PanelWidths.RightRatio != 0.22 {
		t.Fatalf("workspaceConfig.GUI.PanelWidths = %#v, want 0.31/0.22", workspaceConfig.GUI.PanelWidths)
	}
}

func TestFlowConfigureSetsAndClearsGraphColorAndCanvas(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	// Graph-scoped flags require the graph to exist.
	runForTest(t, []string{"create", "note", "--file", "demo", "--graph", "notes", "--title", "Demo", "--body", "Body"}, rootDir)

	if _, stderr := runForTest(t, []string{
		"configure",
		"--graph-color", "notes=rose",
		"--graph-canvas", "notes=on",
	}, rootDir); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	workspaceConfig := readStoredWorkspaceConfigForTest(t, rootDir)
	if workspaceConfig.GUI.GraphDirectoryColors["notes"] != "rose" {
		t.Fatalf("GraphDirectoryColors = %v, want notes=rose", workspaceConfig.GUI.GraphDirectoryColors)
	}
	if !workspaceConfig.GUI.GraphCanvasEnabled["notes"] {
		t.Fatalf("GraphCanvasEnabled = %v, want notes enabled", workspaceConfig.GUI.GraphCanvasEnabled)
	}

	// An empty color and `off` clear the settings.
	if _, stderr := runForTest(t, []string{
		"configure",
		"--graph-color", "notes=",
		"--graph-canvas", "notes=off",
	}, rootDir); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	workspaceConfig = readStoredWorkspaceConfigForTest(t, rootDir)
	if _, ok := workspaceConfig.GUI.GraphDirectoryColors["notes"]; ok {
		t.Fatalf("GraphDirectoryColors = %v, want notes cleared", workspaceConfig.GUI.GraphDirectoryColors)
	}
	if workspaceConfig.GUI.GraphCanvasEnabled["notes"] {
		t.Fatalf("GraphCanvasEnabled = %v, want notes cleared", workspaceConfig.GUI.GraphCanvasEnabled)
	}
}

func TestFlowConfigureRejectsUnknownGraph(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)

	stderr := runExpectErrorForTest(t, []string{"configure", "--graph-color", "missing-graph=rose"}, rootDir)
	if !strings.Contains(stderr, "does not exist") {
		t.Fatalf("stderr = %q, want a graph-does-not-exist error", stderr)
	}

	workspaceConfig := readStoredWorkspaceConfigForTest(t, rootDir)
	if _, ok := workspaceConfig.GUI.GraphDirectoryColors["missing-graph"]; ok {
		t.Fatalf("GraphDirectoryColors = %v, want nothing written for an unknown graph", workspaceConfig.GUI.GraphDirectoryColors)
	}
}

func TestFlowConfigureRejectsInvalidValues(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	runForTest(t, []string{"create", "note", "--file", "demo", "--graph", "notes", "--title", "Demo", "--body", "Body"}, rootDir)

	cases := [][]string{
		{"configure", "--appearance", "neon"},
		{"configure", "--panel-left-ratio", "0.95", "--panel-right-ratio", "0.5"},
		{"configure", "--graph-canvas", "notes=maybe"},
		{"configure", "--graph-color", "notes=notacolor"},
		{"configure", "--graph-color", "=rose"},
	}
	for _, args := range cases {
		stderr := runExpectErrorForTest(t, args, rootDir)
		if strings.TrimSpace(stderr) == "" {
			t.Fatalf("args %v produced no error", args)
		}
	}
}

func TestFlowConfigurePrintsCurrentConfiguration(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	runForTest(t, []string{"configure", "--appearance", "dark"}, rootDir)

	stdout, stderr := runForTest(t, []string{"configure"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	for _, want := range []string{
		"Workspace: ",
		"gui.port: 4317",
		"gui.appearance: dark",
		"gui.panelWidths: left=",
		"commands.timeout:",
		"gui.graphDirectoryColors:",
		"gui.graphCanvasEnabled:",
	} {
		if !strings.Contains(stdout, want) {
			t.Fatalf("stdout = %q, want it to contain %q", stdout, want)
		}
	}
}

func TestFlowGlobalConfigurePrintsCurrentConfiguration(t *testing.T) {
	configHome := t.TempDir()
	globalWorkspacePath := filepath.Join(t.TempDir(), "global-workspace")

	runForTest(t, []string{"-g", "configure", "--workspace", globalWorkspacePath}, t.TempDir(), withConfigHome(configHome))
	if _, stderr := runForTest(t, []string{"-g", "configure", "--appearance", "dark"}, t.TempDir(), withConfigHome(configHome)); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	stdout, stderr := runForTest(t, []string{"-g", "configure"}, t.TempDir(), withConfigHome(configHome))
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "gui.appearance: dark") || !strings.Contains(stdout, "gui.port:") {
		t.Fatalf("stdout = %q, want the global configuration", stdout)
	}

	// A no-flag global configure must not rewrite the locator.
	if !strings.Contains(stdout, globalWorkspacePath) {
		t.Fatalf("stdout = %q, want it to name the global workspace %q", stdout, globalWorkspacePath)
	}
}

func TestFlowVersionPrintsBuildVersion(t *testing.T) {
	originalVersion := version
	version = "1.2.3-test"
	t.Cleanup(func() {
		version = originalVersion
	})

	stdout, stderr := runForTest(t, []string{"version"}, t.TempDir())
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if stdout != "flow 1.2.3-test\n" {
		t.Fatalf("stdout = %q, want flow 1.2.3-test\\n", stdout)
	}
}

func TestFlowRootHelpOption(t *testing.T) {
	stdout, stderr := runForTest(t, []string{"--help"}, t.TempDir())
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "Usage: flow [-g] <command> [options]") {
		t.Fatalf("stdout = %q, want root usage", stdout)
	}

	if !strings.Contains(stdout, "Use `flow <command> --help` for command-specific help.") {
		t.Fatalf("stdout = %q, want command-help guidance", stdout)
	}
}

func TestFlowSubcommandHelpOptions(t *testing.T) {
	testCases := []struct {
		name        string
		args        []string
		wantSnippet string
	}{
		{name: "init", args: []string{"init", "--help"}, wantSnippet: "Usage: flow [-g] init"},
		{name: "configure", args: []string{"configure", "--help"}, wantSnippet: "Usage: flow configure --gui-port <port>"},
		{name: "service", args: []string{"service", "--help"}, wantSnippet: "Usage: flow [-g] service [start|stop]"},
		{name: "desktop", args: []string{"desktop", "--help"}, wantSnippet: "Start the desktop app in the background and return immediately"},
		{name: "create", args: []string{"create", "--help"}, wantSnippet: "Usage: flow create <note|task|command> --file <name> --graph <graph> [options]"},
		{name: "update", args: []string{"update", "--help"}, wantSnippet: "Usage: flow update --path <relative-path> [field options]"},
		{name: "delete", args: []string{"delete", "--help"}, wantSnippet: "Usage: flow delete --path <relative-path>"},
		{name: "skill", args: []string{"skill", "--help"}, wantSnippet: "Usage: flow skill <subcommand> [options]"},
		{name: "skill-content", args: []string{"skill", "content", "--help"}, wantSnippet: "Usage: flow skill content [--skill <name>]"},
		{name: "node", args: []string{"node", "--help"}, wantSnippet: "Usage: flow node <subcommand> [options]"},
		{name: "node-read", args: []string{"node", "read", "--help"}, wantSnippet: "Usage: flow node read --id <node-id> [--graph <graph>] [--format <json|markdown>]"},
		{name: "search", args: []string{"search", "--help"}, wantSnippet: "Usage: flow search [query] [--limit <n>]"},
		{name: "run", args: []string{"run", "--help"}, wantSnippet: "Usage: flow run <command-id-or-short-name>"},
		{name: "workspace", args: []string{"workspace", "--help"}, wantSnippet: "Usage: flow -g workspace list"},
	}

	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			stdout, stderr := runForTest(t, testCase.args, t.TempDir())
			if stderr != "" {
				t.Fatalf("stderr = %q, want empty", stderr)
			}

			if !strings.Contains(stdout, testCase.wantSnippet) {
				t.Fatalf("stdout = %q, want snippet %q", stdout, testCase.wantSnippet)
			}
		})
	}
}

func TestParseGlobalFlag(t *testing.T) {
	t.Parallel()

	testCases := []struct {
		name       string
		args       []string
		wantGlobal bool
		wantArgs   []string
	}{
		{
			name:       "no args",
			args:       []string{},
			wantGlobal: false,
			wantArgs:   []string{},
		},
		{
			name:       "no global flag",
			args:       []string{"search", "parser"},
			wantGlobal: false,
			wantArgs:   []string{"search", "parser"},
		},
		{
			name:       "leading global flag",
			args:       []string{"-g", "search", "parser"},
			wantGlobal: true,
			wantArgs:   []string{"search", "parser"},
		},
	}

	for _, testCase := range testCases {
		testCase := testCase
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()

			gotGlobal, gotArgs := parseGlobalFlag(testCase.args)
			if gotGlobal != testCase.wantGlobal {
				t.Fatalf("parseGlobalFlag(%v) global = %v, want %v", testCase.args, gotGlobal, testCase.wantGlobal)
			}

			if !reflect.DeepEqual(gotArgs, testCase.wantArgs) {
				t.Fatalf("parseGlobalFlag(%v) args = %#v, want %#v", testCase.args, gotArgs, testCase.wantArgs)
			}
		})
	}
}

func TestWriteHelpIfRequested(t *testing.T) {
	t.Parallel()

	testCases := []struct {
		name        string
		args        []string
		wantHandled bool
	}{
		{name: "no args", args: []string{}, wantHandled: false},
		{name: "non-help arg", args: []string{"search"}, wantHandled: false},
		{name: "short help", args: []string{"-h"}, wantHandled: true},
		{name: "long help", args: []string{"--help"}, wantHandled: true},
	}

	for _, testCase := range testCases {
		testCase := testCase
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()

			var output bytes.Buffer
			helped := writeHelpIfRequested(testCase.args, &output, func(writer io.Writer) {
				_, _ = io.WriteString(writer, "help output")
			})

			if helped != testCase.wantHandled {
				t.Fatalf("writeHelpIfRequested(%v) = %v, want %v", testCase.args, helped, testCase.wantHandled)
			}

			if testCase.wantHandled && output.String() != "help output" {
				t.Fatalf("writeHelpIfRequested(%v) output = %q, want %q", testCase.args, output.String(), "help output")
			}

			if !testCase.wantHandled && output.Len() != 0 {
				t.Fatalf("writeHelpIfRequested(%v) output = %q, want empty", testCase.args, output.String())
			}
		})
	}
}

func TestFlowGlobalConfigureAndInit(t *testing.T) {
	configHome := t.TempDir()
	workspacePath := filepath.Join(t.TempDir(), "global-workspace")

	stdout, stderr := runForTest(t, []string{"-g", "configure", "--workspace", workspacePath, "--gui-port", "5522"}, t.TempDir(), withConfigHome(configHome))
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "Configured global workspace at") {
		t.Fatalf("stdout = %q", stdout)
	}

	stdout, stderr = runForTest(t, []string{"-g", "init"}, t.TempDir(), withConfigHome(configHome))
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "Initialized global workspace") {
		t.Fatalf("stdout = %q", stdout)
	}

	workspaceConfig := readStoredWorkspaceConfigForTest(t, workspacePath)

	if workspaceConfig.GUI.Port != 5522 {
		t.Fatalf("workspaceConfig.GUI.Port = %d, want 5522", workspaceConfig.GUI.Port)
	}

	if _, err := os.Stat(filepath.Join(workspacePath, ".flow", workspace.ConfigDirName, workspace.IndexFileName)); err != nil {
		t.Fatalf("Stat(index) error = %v", err)
	}
}

func TestFlowInitRequiresConfiguredGlobalWorkspace(t *testing.T) {
	rootDir := t.TempDir()
	configHome := t.TempDir()

	stderr := runExpectErrorForTest(t, []string{"init"}, rootDir, withConfigHome(configHome))
	if !strings.Contains(stderr, "global workspace is not configured") {
		t.Fatalf("stderr = %q, want global-workspace-configured guidance", stderr)
	}
}

func TestFlowGlobalWorkspaceListIncludesTrackedLocals(t *testing.T) {
	configHome := t.TempDir()
	globalWorkspacePath := filepath.Join(t.TempDir(), "global-workspace")
	localWorkspacePath := filepath.Join(t.TempDir(), "local-workspace")

	if _, stderr := runForTest(t, []string{"-g", "configure", "--workspace", globalWorkspacePath}, t.TempDir(), withConfigHome(configHome)); stderr != "" {
		t.Fatalf("global configure stderr = %q, want empty", stderr)
	}

	if _, stderr := runForTest(t, []string{"init"}, localWorkspacePath, withConfigHome(configHome)); stderr != "" {
		t.Fatalf("local init stderr = %q, want empty", stderr)
	}

	stdout, stderr := runForTest(t, []string{"-g", "workspace", "list"}, t.TempDir(), withConfigHome(configHome))
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "global "+globalWorkspacePath) {
		t.Fatalf("stdout = %q, want global workspace entry", stdout)
	}

	if !strings.Contains(stdout, "local "+localWorkspacePath) {
		t.Fatalf("stdout = %q, want local workspace entry", stdout)
	}
}

func TestFlowCreateTaskWritesMarkdownAndReindexes(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "knowledge", "architecture.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "wrong",
				Title: "Architecture",
			},
		},
	})
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "execution", "foundation", "foundation.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "task-0",
				Type:  markdown.TaskType,
				Graph: "wrong",
				Title: "Foundation",
			},
		},
	})

	stdout, stderr := runForTest(t, []string{
		"create",
		"task",
		"--file", "parser",
		"--graph", "execution/parser",
		"--title", "Build parser",
		"--description", "Parser task description",
		"--status", "Ready",
		"--reference", "note-1",
		"--tag", "backend",
		"--body", "Task body",
	}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "Created task document") {
		t.Fatalf("stdout = %q", stdout)
	}

	stored := loadStoredDocumentForTest(t, rootDir, "data/content/execution/parser/parser.md")
	document, ok := stored.(markdown.TaskDocument)
	if !ok {
		t.Fatalf("stored document = %T, want markdown.TaskDocument", stored)
	}

	if document.Metadata.ID != "execution/parser/parser" || document.Metadata.Graph != "execution/parser" || document.Metadata.Status != "Ready" {
		t.Fatalf("document metadata = %#v", document.Metadata)
	}

	if document.Metadata.Description != "Parser task description" {
		t.Fatalf("document.Metadata.Description = %q, want Parser task description", document.Metadata.Description)
	}

	if strings.TrimSpace(document.Body) != "Task body" {
		t.Fatalf("document.Body = %q, want Task body", document.Body)
	}

	indexDB := openIndexForTest(t, filepath.Join(rootDir, ".flow", workspace.ConfigDirName, workspace.IndexFileName))
	defer indexDB.Close()

	assertIntQuery(t, indexDB, `SELECT COUNT(*) FROM documents`, 4)
	assertIntQuery(t, indexDB, `SELECT COUNT(*) FROM hard_dependencies`, 0)
	assertIntQuery(t, indexDB, `SELECT COUNT(*) FROM soft_references`, 1)

	var taskStatus string
	if err := indexDB.QueryRow(`SELECT task_status FROM documents WHERE id = 'execution/parser/parser'`).Scan(&taskStatus); err != nil {
		t.Fatalf("QueryRow(task_status) error = %v", err)
	}

	if taskStatus != "Ready" {
		t.Fatalf("taskStatus = %q, want Ready", taskStatus)
	}
}

func TestFlowUpdateCommandWritesMarkdownAndReindexes(t *testing.T) {
	rootDir := t.TempDir()
	configHome := t.TempDir()
	globalWorkspacePath := filepath.Join(t.TempDir(), "global-workspace")
	if _, stderr := runForTest(t, []string{"-g", "configure", "--workspace", globalWorkspacePath}, t.TempDir(), withConfigHome(configHome)); stderr != "" {
		t.Fatalf("global configure stderr = %q, want empty", stderr)
	}
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "demo", "notes", "architecture.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "notes",
				Title: "Architecture",
			},
		},
	})
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "release", "prepare.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "cmd-0",
				Type:  markdown.CommandType,
				Graph: "setup",
				Title: "Prepare",
			},
			Name: "prepare",
			Run:  "./prepare.sh",
		},
	})
	documentPath := filepath.Join(rootDir, ".flow", "data", "content", "release", "build.md")
	writeDocumentForTest(t, documentPath, markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "cmd-1",
				Type:  markdown.CommandType,
				Graph: "release",
				Title: "Build",
			},
			Name: "build",
			Env: map[string]string{
				"GOOS": "linux",
			},
			Run: "go build ./cmd/flow",
		},
		Body: "Original body",
	})

	if _, stderr := runForTest(t, []string{"init"}, rootDir, withConfigHome(configHome)); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	stdout, stderr := runForTest(t, []string{
		"update",
		"--path", "data/content/release/build.md",
		"--graph", "delivery/release",
		"--title", "Build binary",
		"--description", "Release build description",
		"--run", "go test ./...",
		"--env", "GOOS=linux",
		"--env", "GOARCH=amd64",
		"--body", "Updated body",
	}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "Updated document") {
		t.Fatalf("stdout = %q", stdout)
	}

	stored := loadStoredDocumentForTest(t, rootDir, "data/content/delivery/release/build.md")
	document, ok := stored.(markdown.CommandDocument)
	if !ok {
		t.Fatalf("stored document = %T, want markdown.CommandDocument", stored)
	}

	if document.Metadata.Title != "Build binary" {
		t.Fatalf("document.Metadata.Title = %q, want Build binary", document.Metadata.Title)
	}

	if document.Metadata.Description != "Release build description" {
		t.Fatalf("document.Metadata.Description = %q, want Release build description", document.Metadata.Description)
	}

	if document.Metadata.Run != "go test ./..." {
		t.Fatalf("document.Metadata.Run = %q, want go test ./...", document.Metadata.Run)
	}

	if document.Metadata.Env["GOARCH"] != "amd64" {
		t.Fatalf("document.Metadata.Env = %#v", document.Metadata.Env)
	}
	if document.Metadata.Graph != "delivery/release" {
		t.Fatalf("document.Metadata.Graph = %q, want delivery/release", document.Metadata.Graph)
	}

	if strings.TrimSpace(document.Body) != "Updated body" {
		t.Fatalf("document.Body = %q, want Updated body", document.Body)
	}

	indexDB := openIndexForTest(t, filepath.Join(rootDir, ".flow", workspace.ConfigDirName, workspace.IndexFileName))
	defer indexDB.Close()

	var title string
	var runValue string
	if err := indexDB.QueryRow(`SELECT title, command_run FROM documents WHERE id = 'cmd-1'`).Scan(&title, &runValue); err != nil {
		t.Fatalf("QueryRow(command document) error = %v", err)
	}

	if title != "Build binary" || runValue != "go test ./..." {
		t.Fatalf("indexed document = %q %q", title, runValue)
	}

	assertIntQuery(t, indexDB, `SELECT COUNT(*) FROM command_env WHERE document_id = 'cmd-1'`, 2)
}

func TestFlowDeleteNoteRemovesMarkdownAndReindexes(t *testing.T) {
	rootDir := t.TempDir()
	configHome := t.TempDir()
	globalWorkspacePath := filepath.Join(t.TempDir(), "global-workspace")
	if _, stderr := runForTest(t, []string{"-g", "configure", "--workspace", globalWorkspacePath}, t.TempDir(), withConfigHome(configHome)); stderr != "" {
		t.Fatalf("global configure stderr = %q, want empty", stderr)
	}
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "demo", "execution", "parser.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "task-1",
				Type:  markdown.TaskType,
				Graph: "execution",
				Title: "Parser",
			},
		},
	})
	documentPath := filepath.Join(rootDir, ".flow", "data", "content", "demo", "notes", "architecture.md")
	writeDocumentForTest(t, documentPath, markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "notes",
				Title: "Architecture",
			},
			Links: []markdown.NodeLink{{Node: "task-1"}},
		},
		Body: "Note body",
	})

	if _, stderr := runForTest(t, []string{"init"}, rootDir, withConfigHome(configHome)); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	stdout, stderr := runForTest(t, []string{"delete", "--path", "data/content/demo/notes/architecture.md"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "Deleted document") {
		t.Fatalf("stdout = %q", stdout)
	}

	assertStoredDocumentAbsentForTest(t, rootDir, "data/content/demo/notes/architecture.md")

	indexDB := openIndexForTest(t, filepath.Join(rootDir, ".flow", workspace.ConfigDirName, workspace.IndexFileName))
	defer indexDB.Close()

	assertIntQuery(t, indexDB, `SELECT COUNT(*) FROM documents`, 2)
	assertIntQuery(t, indexDB, `SELECT COUNT(*) FROM soft_references`, 0)
}

func TestFlowCreateCommandRejectsDuplicateShortName(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "release", "build.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "cmd-1",
				Type:  markdown.CommandType,
				Graph: "release",
				Title: "Build",
			},
			Name: "build",
			Run:  "go build ./cmd/flow",
		},
	})

	stderr := runExpectErrorForTest(t, []string{
		"create",
		"command",
		"--file", "test",
		"--graph", "demo/test",
		"--name", "build",
		"--run", "go test ./...",
	}, rootDir)

	if !strings.Contains(stderr, "duplicate command short name") {
		t.Fatalf("stderr = %q", stderr)
	}
}

func TestFlowUpdateCommandRejectsMissingReference(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "demo", "execution", "parser.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "task-1",
				Type:  markdown.TaskType,
				Graph: "execution",
				Title: "Parser",
			},
		},
	})
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "release", "build.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "cmd-1",
				Type:  markdown.CommandType,
				Graph: "release",
				Title: "Build",
			},
			Name: "build",
			Run:  "go build ./cmd/flow",
		},
	})

	stderr := runExpectErrorForTest(t, []string{
		"update",
		"--path", "data/content/release/build.md",
		"--reference", "missing-note",
	}, rootDir)

	if !strings.Contains(stderr, "reference \"missing-note\" does not exist") {
		t.Fatalf("stderr = %q", stderr)
	}
}

func TestFlowCreateTaskRejectsMissingReference(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "release", "build.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "cmd-1",
				Type:  markdown.CommandType,
				Graph: "release",
				Title: "Build",
			},
			Name: "build",
			Run:  "go build ./cmd/flow",
		},
	})

	stderr := runExpectErrorForTest(t, []string{
		"create",
		"task",
		"--file", "parser",
		"--graph", "execution/parser",
		"--reference", "missing-note",
	}, rootDir)

	if !strings.Contains(stderr, "reference \"missing-note\" does not exist") {
		t.Fatalf("stderr = %q", stderr)
	}
}

func TestFlowSearchRebuildsMissingIndex(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "notes", "architecture.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-1", Type: markdown.NoteType, Graph: "notes", Title: "Architecture"},
		},
		Body: "Build architecture notes.\n",
	})

	stdout, stderr := runForTest(t, []string{"search", "build"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "- note note-1 [notes] data/content/notes/architecture.md") {
		t.Fatalf("stdout = %q", stdout)
	}

	if _, err := os.Stat(filepath.Join(rootDir, ".flow", workspace.ConfigDirName, workspace.IndexFileName)); err != nil {
		t.Fatalf("Stat(index) error = %v", err)
	}

	stdout, stderr = runForTest(t, []string{"search", "missing"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "No indexed matches for \"missing\"") {
		t.Fatalf("stdout = %q", stdout)
	}
}

func TestFlowSearchSupportsFiltersAndCompactOutput(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "notes", "architecture.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "notes",
				Title: "Architecture",
				Tags:  []string{"agent"},
			},
		},
		Body: "Architecture context for planning.\n",
	})
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "notes", "task.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "task-1",
				Type:  markdown.TaskType,
				Graph: "notes",
				Title: "Execution Task",
				Tags:  []string{"agent"},
			},
			Status: "Ready",
		},
		Body: "Task body.\n",
	})

	stdout, stderr := runForTest(t, []string{"search", "--tag", "agent", "--type", "note", "--compact"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "note-1") {
		t.Fatalf("stdout missing note-1, got %q", stdout)
	}
	if strings.Contains(stdout, "task-1") {
		t.Fatalf("stdout unexpectedly includes task-1, got %q", stdout)
	}
	if strings.Contains(stdout, "- note") {
		t.Fatalf("stdout unexpectedly includes verbose list format, got %q", stdout)
	}
}

func TestFlowSearchSupportsQuerySyntax(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "notes", "architecture.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-current",
				Type:  markdown.NoteType,
				Graph: "notes",
				Title: "Architecture",
				Tags:  []string{"design"},
			},
		},
		Body: "Current architecture notes.\n",
	})
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "notes", "archive.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-archived",
				Type:  markdown.NoteType,
				Graph: "notes",
				Title: "Architecture Archive",
				Tags:  []string{"archive"},
			},
		},
		Body: "Old architecture notes.\n",
	})

	stdout, stderr := runForTest(t, []string{"search", "--compact", "title:architecture AND -label:archive"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "note-current") {
		t.Fatalf("stdout missing note-current, got %q", stdout)
	}
	if strings.Contains(stdout, "note-archived") {
		t.Fatalf("stdout unexpectedly includes note-archived, got %q", stdout)
	}

	stderr = runExpectErrorForTest(t, []string{"search", "title:(architecture"}, rootDir)
	if !strings.Contains(stderr, "missing closing parenthesis") {
		t.Fatalf("stderr = %q, want a positioned syntax error", stderr)
	}
}

func TestFlowSearchAppliesGraphFilterBeforeLimit(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "alpha", "zeta.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "alpha-zeta", Type: markdown.NoteType, Graph: "alpha", Title: "Zeta"},
		},
		Body: "Shared keyword.\n",
	})
	for index, title := range []string{"Alpha First", "Alpha Second"} {
		writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "beta", fmt.Sprintf("note-%d.md", index)), markdown.NoteDocument{
			Metadata: markdown.NoteMetadata{
				CommonFields: markdown.CommonFields{ID: fmt.Sprintf("beta-%d", index), Type: markdown.NoteType, Graph: "beta", Title: title},
			},
			Body: "Shared keyword.\n",
		})
	}

	stdout, stderr := runForTest(t, []string{"search", "--graph", "alpha", "--limit", "1", "--compact", "shared"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "alpha-zeta") {
		t.Fatalf("stdout = %q, want the graph filter applied before the limit", stdout)
	}
	if strings.Contains(stdout, "beta-") {
		t.Fatalf("stdout = %q, want no beta results", stdout)
	}
}

func TestFlowSkillContentReturnsEmbeddedSkill(t *testing.T) {
	stdout, stderr := runForTest(t, []string{"skill", "content"}, t.TempDir())
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "# Skill: Flow — Complete Workspace Workflow") {
		t.Fatalf("stdout missing embedded skill title, got %q", stdout)
	}
}

func TestFlowSkillRequiresSubcommand(t *testing.T) {
	stderr := runExpectErrorForTest(t, []string{"skill"}, t.TempDir())
	if !strings.Contains(stderr, "subcommand") {
		t.Fatalf("stderr = %q, want subcommand mention", stderr)
	}
}

func TestFlowSkillUnknownSubcommandReturnsError(t *testing.T) {
	stderr := runExpectErrorForTest(t, []string{"skill", "bogus"}, t.TempDir())
	if !strings.Contains(stderr, "unknown skill subcommand") {
		t.Fatalf("stderr = %q, want unknown-skill-subcommand message", stderr)
	}
	if !strings.Contains(stderr, "flow skill --help") {
		t.Fatalf("stderr = %q, want help guidance", stderr)
	}
}

func TestFlowUnknownCommandReturnsErrorWithHelp(t *testing.T) {
	stderr := runExpectErrorForTest(t, []string{"bogus"}, t.TempDir())
	if !strings.Contains(stderr, "unknown command") {
		t.Fatalf("stderr = %q, want unknown-command message", stderr)
	}
	if !strings.Contains(stderr, "flow --help") {
		t.Fatalf("stderr = %q, want root help guidance", stderr)
	}
}

func TestFlowSkillListListsEmbeddedSkills(t *testing.T) {
	stdout, stderr := runForTest(t, []string{"skill", "list"}, t.TempDir())
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	// The ten-skill set was merged into a single flow skill.
	if !strings.Contains(stdout, "flow") {
		t.Fatalf("stdout missing merged flow skill, got %q", stdout)
	}
	if strings.Contains(stdout, "design") || strings.Contains(stdout, "commit") || strings.Contains(stdout, "graph-engineering") {
		t.Fatalf("stdout unexpectedly lists legacy skills, got %q", stdout)
	}

	if !strings.Contains(stdout, "modes: dev, note, pm") {
		t.Fatalf("stdout missing workspace modes line, got %q", stdout)
	}
}

func TestFlowSkillContentByName(t *testing.T) {
	stdout, stderr := runForTest(t, []string{"skill", "content", "--skill", "flow"}, t.TempDir())
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "name: flow") {
		t.Fatalf("stdout missing flow skill, got %q", stdout)
	}

	stdout, stderr = runForTest(t, []string{"skill", "content", "--skill", "record-keeping"}, t.TempDir())
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "# Skill: Flow — Complete Workspace Workflow") {
		t.Fatalf("stdout missing record-keeping alias content, got %q", stdout)
	}
}

func TestFlowSkillContentUnknownSkillReturnsError(t *testing.T) {
	stderr := runExpectErrorForTest(t, []string{"skill", "content", "--skill", "bogus"}, t.TempDir())
	if !strings.Contains(stderr, "unknown skill") {
		t.Fatalf("stderr = %q, want unknown-skill message", stderr)
	}
}

func TestFlowSkillInitWritesToGlobalSkillsDir(t *testing.T) {
	homeDir := t.TempDir()
	stdout, stderr := runForTest(t, []string{"skill", "init", "--quiet"}, t.TempDir(), withHomeDir(homeDir))
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "1 skill file(s)") {
		t.Fatalf("stdout missing init summary, got %q", stdout)
	}

	target := filepath.Join(homeDir, ".agents", "skills", "flow", "SKILL.md")
	if _, err := os.Stat(target); err != nil {
		t.Fatalf("expected skill file %s: %v", target, err)
	}

	count := initializerCount(t, filepath.Join(homeDir, ".agents", "skills"))
	if count != 1 {
		t.Fatalf("global init wrote %d skill dirs, want 1", count)
	}

	// Rerun is idempotent: no files changed, all skipped.
	stdout, stderr = runForTest(t, []string{"skill", "init"}, t.TempDir(), withHomeDir(homeDir))
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "0 skill file(s), 1 skipped") {
		t.Fatalf("stdout missing idempotent summary, got %q", stdout)
	}
}

func TestFlowSkillInitProjectWritesToWorkspaceAgentsSkills(t *testing.T) {
	projectDir := t.TempDir()
	stdout, stderr := runForTest(t, []string{"skill", "init", "--project", "--skill", "flow"}, projectDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "1 skill file(s), 0 skipped") {
		t.Fatalf("stdout missing init summary, got %q", stdout)
	}

	target := filepath.Join(projectDir, ".agents", "skills", "flow", "SKILL.md")
	if _, err := os.Stat(target); err != nil {
		t.Fatalf("expected project skill file %s: %v", target, err)
	}
}

func TestFlowSkillInitLocalAliasWritesToWorkspaceAgentsSkills(t *testing.T) {
	projectDir := t.TempDir()
	stdout, stderr := runForTest(t, []string{"skill", "init", "--local", "--skill", "flow"}, projectDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "1 skill file(s), 0 skipped") {
		t.Fatalf("stdout missing init summary, got %q", stdout)
	}

	target := filepath.Join(projectDir, ".agents", "skills", "flow", "SKILL.md")
	if _, err := os.Stat(target); err != nil {
		t.Fatalf("expected local skill file %s: %v", target, err)
	}
}

func TestFlowSkillInitUnknownSkillReturnsError(t *testing.T) {
	stderr := runExpectErrorForTest(t, []string{"skill", "init", "--skill", "bogus"}, t.TempDir())
	if !strings.Contains(stderr, "unknown skill") {
		t.Fatalf("stderr = %q, want unknown-skill message", stderr)
	}
}

func TestFlowSkillInitModeComposesSkillContent(t *testing.T) {
	projectDir := t.TempDir()
	stdout, stderr := runForTest(t, []string{"skill", "init", "--project", "--mode", "note", "--quiet"}, projectDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "1 skill file(s)") {
		t.Fatalf("stdout missing init summary, got %q", stdout)
	}

	content, err := os.ReadFile(filepath.Join(projectDir, ".agents", "skills", "flow", "SKILL.md"))
	if err != nil {
		t.Fatalf("read composed skill file: %v", err)
	}
	composed := string(content)

	for _, unwanted := range []string{"## 2.3 Implement", "## 2.8 Commit", "flow:modes:"} {
		if strings.Contains(composed, unwanted) {
			t.Fatalf("note-mode skill file contains development-only content %q", unwanted)
		}
	}
	for _, wanted := range []string{"## 1. Record Keeping Protocol", "## Notes Mode"} {
		if !strings.Contains(composed, wanted) {
			t.Fatalf("note-mode skill file missing expected content %q", wanted)
		}
	}

	// Default dev mode stays canonical: rerun with --force overwrites with
	// the full skill including stage workflows.
	stdout, stderr = runForTest(t, []string{"skill", "init", "--project", "--force", "--quiet"}, projectDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "1 skill file(s)") {
		t.Fatalf("stdout missing dev-mode init summary, got %q", stdout)
	}
	devContent, err := os.ReadFile(filepath.Join(projectDir, ".agents", "skills", "flow", "SKILL.md"))
	if err != nil {
		t.Fatalf("reread dev-mode skill file: %v", err)
	}
	if !strings.Contains(string(devContent), "## 2. Stage Workflows") {
		t.Fatal("dev-mode skill file must be the canonical skill with all stages")
	}
}

func TestFlowSkillInitUnknownModeReturnsError(t *testing.T) {
	stderr := runExpectErrorForTest(t, []string{"skill", "init", "--project", "--mode", "bogus", "--skill", "flow"}, t.TempDir())
	if !strings.Contains(stderr, "unknown mode") {
		t.Fatalf("stderr = %q, want unknown-mode message", stderr)
	}
}

func TestFlowSkillInitMultipleModesComposeTogether(t *testing.T) {
	projectDir := t.TempDir()
	stdout, stderr := runForTest(t, []string{"skill", "init", "--project", "--mode", "note", "--mode", "pm", "--quiet"}, projectDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "1 skill file(s)") {
		t.Fatalf("stdout missing init summary, got %q", stdout)
	}

	content, err := os.ReadFile(filepath.Join(projectDir, ".agents", "skills", "flow", "SKILL.md"))
	if err != nil {
		t.Fatalf("read composed skill file: %v", err)
	}
	composed := string(content)
	for _, wanted := range []string{"## Notes Mode", "## Synced External Nodes — Read-Only Discipline"} {
		if !strings.Contains(composed, wanted) {
			t.Fatalf("note+pm skill file missing %q", wanted)
		}
	}
	if strings.Count(composed, "## 1. Record Keeping Protocol") != 1 {
		t.Fatal("shared record-keeping section duplicated in note+pm composition")
	}

	// Help lists every mode with its purpose.
	stdout, _ = runForTest(t, []string{"skill", "init", "--help"}, t.TempDir())
	for _, wanted := range []string{"dev ", "note ", "pm "} {
		if !strings.Contains(stdout, wanted) {
			t.Fatalf("help output missing mode description %q; got:\n%s", wanted, stdout)
		}
	}
}

func initializerCount(t *testing.T, dir string) int {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read skills dir: %v", err)
	}
	return len(entries)
}

func TestFlowNodeUnknownSubcommandReturnsErrorWithHelp(t *testing.T) {
	stderr := runExpectErrorForTest(t, []string{"node", "bogus"}, t.TempDir())
	if !strings.Contains(stderr, "unknown node subcommand") {
		t.Fatalf("stderr = %q, want unknown-node-subcommand message", stderr)
	}
	if !strings.Contains(stderr, "flow node --help") {
		t.Fatalf("stderr = %q, want node help guidance", stderr)
	}
}

func TestFlowRunExecutesCommandByShortName(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "release", "prepare.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-0", Type: markdown.CommandType, Graph: "release", Title: "Prepare"},
			Name:         "prepare",
			Run:          "printf prepare",
		},
	})
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "release", "build.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-1", Type: markdown.CommandType, Graph: "release", Title: "Build"},
			Name:         "build",
			Env: map[string]string{
				"GOOS": "linux",
			},
			Run: "go build ./cmd/flow",
		},
	})

	var received execution.CommandExecution
	stdout, stderr := runForTest(
		t,
		[]string{"run", "build"},
		rootDir,
		withEnvironment([]string{"PATH=/usr/bin", "GOOS=darwin"}),
		withStartCommand(func(commandExecution execution.CommandExecution, stdout io.Writer, stderr io.Writer) error {
			received = commandExecution
			_, err := fmt.Fprintln(stdout, "simulated command output")
			return err
		}),
	)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if received.ID != "cmd-1" || received.Name != "build" {
		t.Fatalf("received = %#v", received)
	}

	if !strings.Contains(strings.Join(received.Environment, "\n"), "GOOS=linux") {
		t.Fatalf("received.Environment = %#v", received.Environment)
	}

	if !strings.Contains(stdout, "Running command Build (cmd-1)") {
		t.Fatalf("stdout = %q", stdout)
	}

	if !strings.Contains(stdout, "simulated command output") {
		t.Fatalf("stdout = %q", stdout)
	}

	if !strings.Contains(stdout, "Completed command Build (cmd-1)") {
		t.Fatalf("stdout = %q", stdout)
	}
}

func TestFlowRunSurfacesCommandFailure(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "release", "build.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-1", Type: markdown.CommandType, Graph: "release", Title: "Build"},
			Name:         "build",
			Run:          "go build ./cmd/flow",
		},
	})

	stderr := runExpectErrorForTest(
		t,
		[]string{"run", "cmd-1"},
		rootDir,
		withStartCommand(func(commandExecution execution.CommandExecution, stdout io.Writer, stderr io.Writer) error {
			return errors.New("process failed")
		}),
	)

	if !strings.Contains(stderr, "run command Build (cmd-1): process failed") {
		t.Fatalf("stderr = %q", stderr)
	}
}

func TestFlowGUIStartsLocalServerAndOpensBrowser(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	runtime := execution.NewGUIRuntime()
	port := availablePortForTest(t)

	if _, stderr := runForTest(t, []string{"configure", "--gui-port", strconv.Itoa(port)}, rootDir); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	var openedURL string
	root, err := workspace.ResolveLocal(rootDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	stdout, stderr := runForTest(
		t,
		[]string{"service"},
		rootDir,
		withLaunchGUIProcess(func(global bool, launchedRoot workspace.Root) error {
			if global {
				t.Fatal("launchGUIProcess() global = true, want false")
			}

			if launchedRoot.WorkspacePath != root.WorkspacePath {
				t.Fatalf("launchedRoot.WorkspacePath = %q, want %q", launchedRoot.WorkspacePath, root.WorkspacePath)
			}

			return startSimulatedGUIProcess(t, runtime, launchedRoot, port, 1101)
		}),
		withBrowserOpener(func(url string) error {
			openedURL = url
			return nil
		}),
		withWaitForGUI(func(url string) error {
			return assertGUIResponse(url)
		}),
	)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	wantURL := fmt.Sprintf("http://127.0.0.1:%d", port)
	assertBrowserLaunchURL(t, openedURL, wantURL)

	if !strings.Contains(stdout, "Started local service") {
		t.Fatalf("stdout = %q", stdout)
	}

	if !strings.Contains(stdout, wantURL) {
		t.Fatalf("stdout = %q", stdout)
	}

	if err := stopSimulatedGUIProcess(runtime, root); err != nil {
		t.Fatalf("stopSimulatedGUIProcess() error = %v", err)
	}
}

func TestFlowGlobalGUIStartsServerAndOpensBrowser(t *testing.T) {
	configHome := t.TempDir()
	workspacePath := filepath.Join(t.TempDir(), "global-workspace")
	runtime := execution.NewGUIRuntime()
	port := availablePortForTest(t)

	if _, stderr := runForTest(
		t,
		[]string{"-g", "configure", "--workspace", workspacePath, "--gui-port", strconv.Itoa(port)},
		t.TempDir(),
		withConfigHome(configHome),
	); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	var openedURL string
	root, err := workspace.ResolveGlobal(workspace.DefaultGlobalLocatorPath(configHome))
	if err != nil {
		t.Fatalf("ResolveGlobal() error = %v", err)
	}

	stdout, stderr := runForTest(
		t,
		[]string{"-g", "service"},
		t.TempDir(),
		withConfigHome(configHome),
		withLaunchGUIProcess(func(global bool, launchedRoot workspace.Root) error {
			if !global {
				t.Fatal("launchGUIProcess() global = false, want true")
			}

			if launchedRoot.WorkspacePath != root.WorkspacePath {
				t.Fatalf("launchedRoot.WorkspacePath = %q, want %q", launchedRoot.WorkspacePath, root.WorkspacePath)
			}

			return startSimulatedGUIProcess(t, runtime, launchedRoot, port, 2202)
		}),
		withBrowserOpener(func(url string) error {
			openedURL = url
			return nil
		}),
		withWaitForGUI(func(url string) error {
			return assertGUIResponse(url)
		}),
	)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	wantURL := fmt.Sprintf("http://127.0.0.1:%d", port)
	assertBrowserLaunchURL(t, openedURL, wantURL)

	if !strings.Contains(stdout, "Started global service") {
		t.Fatalf("stdout = %q", stdout)
	}

	if !strings.Contains(stdout, workspacePath) {
		t.Fatalf("stdout = %q", stdout)
	}

	if err := stopSimulatedGUIProcess(runtime, root); err != nil {
		t.Fatalf("stopSimulatedGUIProcess() error = %v", err)
	}
}

func TestFlowGUINonLocalCWDDefaultsToGlobalWorkspace(t *testing.T) {
	configHome := t.TempDir()
	workspacePath := filepath.Join(t.TempDir(), "global-workspace")
	runtime := execution.NewGUIRuntime()
	port := availablePortForTest(t)
	nonWorkspaceDir := t.TempDir()

	if _, stderr := runForTest(
		t,
		[]string{"-g", "configure", "--workspace", workspacePath, "--gui-port", strconv.Itoa(port)},
		t.TempDir(),
		withConfigHome(configHome),
	); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	root, err := workspace.ResolveGlobal(workspace.DefaultGlobalLocatorPath(configHome))
	if err != nil {
		t.Fatalf("ResolveGlobal() error = %v", err)
	}

	stdout, stderr := runForTest(
		t,
		[]string{"service"},
		nonWorkspaceDir,
		withConfigHome(configHome),
		withLaunchGUIProcess(func(global bool, launchedRoot workspace.Root) error {
			if !global {
				t.Fatal("launchGUIProcess() global = false, want true")
			}

			if launchedRoot.WorkspacePath != root.WorkspacePath {
				t.Fatalf("launchedRoot.WorkspacePath = %q, want %q", launchedRoot.WorkspacePath, root.WorkspacePath)
			}

			return startSimulatedGUIProcess(t, runtime, launchedRoot, port, 2255)
		}),
		withBrowserOpener(func(string) error { return nil }),
		withWaitForGUI(func(url string) error { return assertGUIResponse(url) }),
	)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "Started global service") {
		t.Fatalf("stdout = %q, want global service startup", stdout)
	}

	if err := stopSimulatedGUIProcess(runtime, root); err != nil {
		t.Fatalf("stopSimulatedGUIProcess() error = %v", err)
	}
}

func TestFlowGUICleansUpWhenBrowserOpenFails(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	runtime := execution.NewGUIRuntime()
	port := availablePortForTest(t)

	if _, stderr := runForTest(t, []string{"configure", "--gui-port", strconv.Itoa(port)}, rootDir); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	stderr := runExpectErrorForTest(
		t,
		[]string{"service"},
		rootDir,
		withLaunchGUIProcess(func(global bool, root workspace.Root) error {
			return startSimulatedGUIProcess(t, runtime, root, port, 3303)
		}),
		withSignalProcess(func(pid int, signal syscall.Signal) error {
			if pid != 3303 {
				t.Fatalf("signal pid = %d, want 3303", pid)
			}

			if signal == syscall.Signal(0) {
				return nil
			}

			if signal != syscall.SIGTERM {
				t.Fatalf("signal = %v, want SIGTERM", signal)
			}

			root, err := workspace.ResolveLocal(rootDir)
			if err != nil {
				return err
			}

			return stopSimulatedGUIProcess(runtime, root)
		}),
		withBrowserOpener(func(string) error {
			return errors.New("browser launch failed")
		}),
		withWaitForGUI(func(url string) error {
			return assertGUIResponse(url)
		}),
	)

	if !strings.Contains(stderr, "open browser: browser launch failed") {
		t.Fatalf("stderr = %q", stderr)
	}

	root, err := workspace.ResolveLocal(rootDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	if err := runtime.Stop(root); !errors.Is(err, execution.ErrGUIServerNotRunning) {
		t.Fatalf("runtime.Stop() error = %v, want ErrGUIServerNotRunning", err)
	}
}

func assertBrowserLaunchURL(t *testing.T, openedURL string, wantBaseURL string) {
	t.Helper()

	if openedURL != wantBaseURL {
		t.Fatalf("openedURL = %q, want %q", openedURL, wantBaseURL)
	}
}

func TestFlowGUIReportsChildStartupErrorWhenStateFileIsMissing(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	root := mustResolveLocalRootForTest(t, rootDir)

	stderr := runExpectErrorForTest(
		t,
		[]string{"service"},
		rootDir,
		withLaunchGUIProcess(func(global bool, launchedRoot workspace.Root) error {
			if global {
				t.Fatal("launchGUIProcess() global = true, want false")
			}

			if launchedRoot.WorkspacePath != root.WorkspacePath {
				t.Fatalf("launchedRoot.WorkspacePath = %q, want %q", launchedRoot.WorkspacePath, root.WorkspacePath)
			}

			if err := os.MkdirAll(filepath.Dir(guiStartupLogPath(launchedRoot)), 0o755); err != nil {
				return err
			}

			return os.WriteFile(
				guiStartupLogPath(launchedRoot),
				[]byte("error: gui port 4317 is unavailable: listen tcp 127.0.0.1:4317: bind: address already in use\n"),
				0o644,
			)
		}),
		withWaitForGUIState(func(path string, wantExists bool) error {
			if !wantExists {
				t.Fatalf("wantExists = false, want true")
			}

			if path != execution.GUIStatePath(root) {
				t.Fatalf("path = %q, want %q", path, execution.GUIStatePath(root))
			}

			return errors.New("gui state file was not created")
		}),
	)

	if strings.Contains(stderr, "gui state file was not created") {
		t.Fatalf("stderr = %q, want child startup error instead of generic timeout", stderr)
	}

	if !strings.Contains(stderr, "wait for gui state: gui port 4317 is unavailable") {
		t.Fatalf("stderr = %q", stderr)
	}
}

func TestReadGUIStartupLogIgnoresNonErrorEntries(t *testing.T) {
	root := mustResolveLocalRootForTest(t, t.TempDir())
	if err := os.MkdirAll(filepath.Dir(guiStartupLogPath(root)), 0o755); err != nil {
		t.Fatalf("MkdirAll(logs) error = %v", err)
	}

	content := "2026-05-02T18:33:00Z starting GUI process in /tmp/workspace\n2026-05-02T18:33:00Z started GUI child process pid=1234\n"
	if err := os.WriteFile(guiStartupLogPath(root), []byte(content), 0o644); err != nil {
		t.Fatalf("WriteFile(startup log) error = %v", err)
	}

	message, err := readGUIStartupLog(root)
	if err != nil {
		t.Fatalf("readGUIStartupLog() error = %v", err)
	}

	if message != "" {
		t.Fatalf("readGUIStartupLog() = %q, want empty when no error entries exist", message)
	}
}

func TestGUIStartupLogPathUsesWorkspaceFlowLogsDirectory(t *testing.T) {
	localRoot := mustResolveLocalRootForTest(t, t.TempDir())
	localLogPath := guiStartupLogPath(localRoot)
	if !strings.HasPrefix(localLogPath, filepath.Join(localRoot.FlowPath, "logs")+string(os.PathSeparator)) {
		t.Fatalf("local log path = %q, want under %q", localLogPath, filepath.Join(localRoot.FlowPath, "logs"))
	}

	globalRootDir := t.TempDir()
	globalRoot, err := workspace.ResolveLocal(globalRootDir)
	if err != nil {
		t.Fatalf("ResolveLocal(globalRootDir) error = %v", err)
	}
	globalRoot.Scope = workspace.GlobalScope

	globalLogPath := guiStartupLogPath(globalRoot)
	if !strings.HasPrefix(globalLogPath, filepath.Join(globalRoot.FlowPath, "logs")+string(os.PathSeparator)) {
		t.Fatalf("global log path = %q, want under %q", globalLogPath, filepath.Join(globalRoot.FlowPath, "logs"))
	}
}

func TestPruneFlowLogsRemovesOnlyEntriesOlderThanCutoff(t *testing.T) {
	logsDir := filepath.Join(t.TempDir(), "logs")
	if err := os.MkdirAll(logsDir, 0o755); err != nil {
		t.Fatalf("MkdirAll(logs) error = %v", err)
	}

	oldLogPath := filepath.Join(logsDir, "old.log")
	newLogPath := filepath.Join(logsDir, "new.log")
	otherPath := filepath.Join(logsDir, "notes.txt")

	if err := os.WriteFile(oldLogPath, []byte("old"), 0o644); err != nil {
		t.Fatalf("WriteFile(old.log) error = %v", err)
	}
	if err := os.WriteFile(newLogPath, []byte("new"), 0o644); err != nil {
		t.Fatalf("WriteFile(new.log) error = %v", err)
	}
	if err := os.WriteFile(otherPath, []byte("keep"), 0o644); err != nil {
		t.Fatalf("WriteFile(notes.txt) error = %v", err)
	}

	now := time.Now()
	if err := os.Chtimes(oldLogPath, now.Add(-8*24*time.Hour), now.Add(-8*24*time.Hour)); err != nil {
		t.Fatalf("Chtimes(old.log) error = %v", err)
	}
	if err := os.Chtimes(newLogPath, now.Add(-24*time.Hour), now.Add(-24*time.Hour)); err != nil {
		t.Fatalf("Chtimes(new.log) error = %v", err)
	}

	if err := logging.Prune(logsDir, now.Add(-7*24*time.Hour)); err != nil {
		t.Fatalf("logging.Prune() error = %v", err)
	}

	if _, err := os.Stat(oldLogPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("Stat(old.log) error = %v, want not exists", err)
	}
	if _, err := os.Stat(newLogPath); err != nil {
		t.Fatalf("Stat(new.log) error = %v", err)
	}
	if _, err := os.Stat(otherPath); err != nil {
		t.Fatalf("Stat(notes.txt) error = %v", err)
	}
}

func TestFlowGUIStopStopsLocalServer(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	runtime := execution.NewGUIRuntime()
	port := availablePortForTest(t)
	root := mustResolveLocalRootForTest(t, rootDir)

	if _, stderr := runForTest(t, []string{"configure", "--gui-port", strconv.Itoa(port)}, rootDir); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if err := startSimulatedGUIProcess(t, runtime, root, port, 4404); err != nil {
		t.Fatalf("startSimulatedGUIProcess() error = %v", err)
	}

	stdout, stderr := runForTest(
		t,
		[]string{"service", "stop"},
		rootDir,
		withSignalProcess(func(pid int, signal syscall.Signal) error {
			if pid != 4404 {
				t.Fatalf("signal pid = %d, want 4404", pid)
			}

			if signal == syscall.Signal(0) {
				return nil
			}

			if signal != syscall.SIGTERM {
				t.Fatalf("signal = %v, want SIGTERM", signal)
			}

			return stopSimulatedGUIProcess(runtime, root)
		}),
	)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "Stopped local service") {
		t.Fatalf("stdout = %q", stdout)
	}

	if _, err := os.Stat(execution.GUIStatePath(root)); !os.IsNotExist(err) {
		t.Fatalf("Stat(guiState) error = %v, want not exist", err)
	}
}

func TestFlowGlobalGUIStopStopsServer(t *testing.T) {
	configHome := t.TempDir()
	workspacePath := filepath.Join(t.TempDir(), "global-workspace")
	runtime := execution.NewGUIRuntime()
	port := availablePortForTest(t)

	if _, stderr := runForTest(
		t,
		[]string{"-g", "configure", "--workspace", workspacePath, "--gui-port", strconv.Itoa(port)},
		t.TempDir(),
		withConfigHome(configHome),
	); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	root, err := workspace.ResolveGlobal(workspace.DefaultGlobalLocatorPath(configHome))
	if err != nil {
		t.Fatalf("ResolveGlobal() error = %v", err)
	}

	if err := startSimulatedGUIProcess(t, runtime, root, port, 5505); err != nil {
		t.Fatalf("startSimulatedGUIProcess() error = %v", err)
	}

	stdout, stderr := runForTest(
		t,
		[]string{"-g", "service", "stop"},
		t.TempDir(),
		withConfigHome(configHome),
		withSignalProcess(func(pid int, signal syscall.Signal) error {
			if pid != 5505 {
				t.Fatalf("signal pid = %d, want 5505", pid)
			}

			if signal == syscall.Signal(0) {
				return nil
			}

			if signal != syscall.SIGTERM {
				t.Fatalf("signal = %v, want SIGTERM", signal)
			}

			return stopSimulatedGUIProcess(runtime, root)
		}),
	)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "Stopped global service") {
		t.Fatalf("stdout = %q", stdout)
	}
}

func TestFlowNodeReadReturnsMarkdownForNote(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "arch", "overview.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "arch",
				Title: "Overview",
			},
		},
		Body: "Overview body text.\n",
	})

	stdout, stderr := runForTest(t, []string{"node", "read", "--id", "note-1", "--graph", "arch"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "# Overview") {
		t.Fatalf("stdout missing title, got %q", stdout)
	}
	if !strings.Contains(stdout, "ID: note-1") {
		t.Fatalf("stdout missing ID, got %q", stdout)
	}
	if !strings.Contains(stdout, "Type: note") {
		t.Fatalf("stdout missing type, got %q", stdout)
	}
	if !strings.Contains(stdout, "Role: context") {
		t.Fatalf("stdout missing role, got %q", stdout)
	}
	if !strings.Contains(stdout, "Overview body text.") {
		t.Fatalf("stdout missing body, got %q", stdout)
	}
}

func TestFlowNodeReadReturnsJSONFormat(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "arch", "overview.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "arch",
				Title: "Overview",
			},
		},
		Body: "Overview body.\n",
	})

	stdout, stderr := runForTest(t, []string{"node", "read", "--id", "note-1", "--format", "json"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, `"id":"note-1"`) {
		t.Fatalf("stdout missing id field, got %q", stdout)
	}
	if !strings.Contains(stdout, `"type":"note"`) {
		t.Fatalf("stdout missing type field, got %q", stdout)
	}
	if !strings.Contains(stdout, `"role":"context"`) {
		t.Fatalf("stdout missing role field, got %q", stdout)
	}
}

func TestFlowNodeReadRequiresID(t *testing.T) {
	rootDir := t.TempDir()
	stderr := runExpectErrorForTest(t, []string{"node", "read", "--graph", "arch"}, rootDir)
	if !strings.Contains(stderr, "--id") {
		t.Fatalf("stderr = %q, want --id mention", stderr)
	}
}

func TestFlowNodeContentReturnsRequestedLineRange(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "arch", "overview.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "arch",
				Title: "Overview",
			},
		},
		Body: "line one\nline two\nline three\n",
	})

	stdout, stderr := runForTest(t, []string{"node", "content", "--id", "note-1", "--line-start", "2", "--line-end", "3"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "line two\nline three") {
		t.Fatalf("stdout missing selected lines, got %q", stdout)
	}
	if strings.Contains(stdout, "line one") {
		t.Fatalf("stdout includes out-of-range content, got %q", stdout)
	}
}

func TestFlowNodeContentReturnsJSONFormat(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "arch", "overview.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "arch",
				Title: "Overview",
			},
		},
		Body: "line one\nline two\nline three\n",
	})

	stdout, stderr := runForTest(t, []string{"node", "content", "--id", "note-1", "--line-start", "2", "--line-end", "2", "--format", "json"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, `"id":"note-1"`) {
		t.Fatalf("stdout missing id field, got %q", stdout)
	}
	if !strings.Contains(stdout, `"lineStart":2`) {
		t.Fatalf("stdout missing lineStart field, got %q", stdout)
	}
	if !strings.Contains(stdout, `"lineEnd":2`) {
		t.Fatalf("stdout missing lineEnd field, got %q", stdout)
	}
	if !strings.Contains(stdout, `"content":"line two"`) {
		t.Fatalf("stdout missing selected content, got %q", stdout)
	}
}

func TestFlowNodeReadUnknownIDReturnsError(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "arch", "overview.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "arch",
				Title: "Overview",
			},
		},
	})

	stderr := runExpectErrorForTest(t, []string{"node", "read", "--id", "does-not-exist"}, rootDir)
	if !strings.Contains(stderr, "not found") {
		t.Fatalf("stderr = %q, want not found message", stderr)
	}
}

func TestFlowNodeListReturnsMarkdownForGraph(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "proj", "note.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "proj",
				Title: "Note",
			},
		},
	})
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "proj", "task.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "task-1",
				Type:  markdown.TaskType,
				Graph: "proj",
				Title: "Task",
			},
			Status: "Ready",
		},
	})

	stdout, stderr := runForTest(t, []string{"node", "list", "--graph", "proj"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "note-1") {
		t.Fatalf("stdout missing note-1, got %q", stdout)
	}
	if !strings.Contains(stdout, "task-1") {
		t.Fatalf("stdout missing task-1, got %q", stdout)
	}
}

func TestFlowNodeListReturnsJSONFormat(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "proj", "note.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "proj",
				Title: "Note",
			},
		},
	})

	stdout, stderr := runForTest(t, []string{"node", "list", "--graph", "proj", "--format", "json"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, `"id":"note-1"`) {
		t.Fatalf("stdout missing id field, got %q", stdout)
	}
	if !strings.Contains(stdout, `"graph":"proj"`) {
		t.Fatalf("stdout missing graph field, got %q", stdout)
	}
}

func TestFlowNodeListEmptyGraphReturnsNoNodesMessage(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)

	stdout, stderr := runForTest(t, []string{"node", "list", "--graph", "empty"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "No nodes") {
		t.Fatalf("stdout = %q, want no-nodes message", stdout)
	}
}

func TestFlowNodeListRequiresGraph(t *testing.T) {
	rootDir := t.TempDir()
	stderr := runExpectErrorForTest(t, []string{"node", "list"}, rootDir)
	if !strings.Contains(stderr, "--graph") {
		t.Fatalf("stderr = %q, want --graph mention", stderr)
	}
}

func TestFlowNodeListFiltersByFeatureTagAndStatus(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "feat-a", "work", "note.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "feat-a/work",
				Title: "Feature A Note",
				Tags:  []string{"agent"},
			},
		},
	})
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "feat-a", "work", "task.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "task-1",
				Type:  markdown.TaskType,
				Graph: "feat-a/work",
				Title: "Feature A Task",
				Tags:  []string{"agent", "backend"},
			},
			Status: "Ready",
		},
	})
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "feat-b", "work", "task.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "task-2",
				Type:  markdown.TaskType,
				Graph: "feat-b/work",
				Title: "Feature B Task",
				Tags:  []string{"frontend"},
			},
			Status: "Done",
		},
	})

	stdout, stderr := runForTest(t, []string{"node", "list", "--feature", "feat-a", "--tag", "agent", "--status", "Ready", "--compact"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "task-1") {
		t.Fatalf("stdout missing task-1, got %q", stdout)
	}
	if strings.Contains(stdout, "note-1") {
		t.Fatalf("stdout unexpectedly includes note-1, got %q", stdout)
	}
	if strings.Contains(stdout, "task-2") {
		t.Fatalf("stdout unexpectedly includes task-2, got %q", stdout)
	}
}

func TestFlowNodeUnknownSubcommandReturnsError(t *testing.T) {
	rootDir := t.TempDir()
	stderr := runExpectErrorForTest(t, []string{"node", "bogus"}, rootDir)
	if !strings.Contains(stderr, "bogus") {
		t.Fatalf("stderr = %q, want subcommand name in error", stderr)
	}
}

func TestFlowNodeEdgesRequiresID(t *testing.T) {
	rootDir := t.TempDir()
	stderr := runExpectErrorForTest(t, []string{"node", "edges"}, rootDir)
	if !strings.Contains(stderr, "--id") {
		t.Fatalf("stderr = %q, want --id mention", stderr)
	}
}

func TestFlowNodeNeighborsReturnsNeighborSummaries(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "proj", "source.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-src", Type: markdown.NoteType, Graph: "proj", Title: "Source"},
			Links:        []markdown.NodeLink{{Node: "note-ref"}},
		},
	})
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "proj", "ref.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-ref", Type: markdown.NoteType, Graph: "proj", Title: "Ref"},
		},
	})

	stdout, stderr := runForTest(t, []string{"node", "neighbors", "--id", "note-src", "--graph", "proj"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "note-ref") {
		t.Fatalf("stdout missing note-ref neighbor, got %q", stdout)
	}
}

func TestFlowNodeNeighborsRequiresID(t *testing.T) {
	rootDir := t.TempDir()
	stderr := runExpectErrorForTest(t, []string{"node", "neighbors"}, rootDir)
	if !strings.Contains(stderr, "--id") {
		t.Fatalf("stderr = %q, want --id mention", stderr)
	}
}

func TestFlowNodeUpdateChangesTitle(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "proj", "note.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "proj",
				Title: "Original Title",
			},
		},
		Body: "Original body.\n",
	})

	stdout, stderr := runForTest(t, []string{"node", "update", "--id", "note-1", "--title", "Updated Title"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "Updated node note-1") {
		t.Fatalf("stdout = %q, want updated message", stdout)
	}

	stored := loadStoredDocumentForTest(t, rootDir, "data/content/proj/note.md")
	if stored.Title() != "Updated Title" {
		t.Fatalf("stored title = %q, want Updated Title", stored.Title())
	}
}

func TestFlowNodeUpdateChangesDescription(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "proj", "note.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:          "note-1",
				Type:        markdown.NoteType,
				Graph:       "proj",
				Title:       "Original Title",
				Description: "Original description",
			},
		},
		Body: "Original body.\n",
	})

	stdout, stderr := runForTest(t, []string{"node", "update", "--id", "note-1", "--description", "Updated description"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "Updated node note-1") {
		t.Fatalf("stdout = %q, want updated message", stdout)
	}

	stored := loadStoredDocumentForTest(t, rootDir, "data/content/proj/note.md")
	if stored.Description() != "Updated description" {
		t.Fatalf("stored description = %q, want Updated description", stored.Description())
	}
}

func TestFlowNodeUpdateRequiresID(t *testing.T) {
	rootDir := t.TempDir()
	stderr := runExpectErrorForTest(t, []string{"node", "update", "--title", "New"}, rootDir)
	if !strings.Contains(stderr, "--id") {
		t.Fatalf("stderr = %q, want --id mention", stderr)
	}
}

func TestFlowNodeUpdateRequiresAtLeastOneField(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "proj", "note.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-1", Type: markdown.NoteType, Graph: "proj", Title: "Note"},
		},
	})

	stderr := runExpectErrorForTest(t, []string{"node", "update", "--id", "note-1"}, rootDir)
	if !strings.Contains(stderr, "at least one field") {
		t.Fatalf("stderr = %q, want at-least-one-field message", stderr)
	}
}

func TestFlowNodeConnectCreatesEdge(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "proj", "a.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-a", Type: markdown.NoteType, Graph: "proj", Title: "A"},
		},
	})
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "proj", "b.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{ID: "note-b", Type: markdown.NoteType, Graph: "proj", Title: "B"},
		},
	})

	stdout, stderr := runForTest(t, []string{"node", "connect", "--from", "note-a", "--to", "note-b", "--graph", "proj"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "Connected note-a") {
		t.Fatalf("stdout = %q, want Connected message", stdout)
	}
	if !strings.Contains(stdout, "note-b") {
		t.Fatalf("stdout = %q, want note-b in message", stdout)
	}
}

func TestFlowNodeConnectRequiresFrom(t *testing.T) {
	rootDir := t.TempDir()
	stderr := runExpectErrorForTest(t, []string{"node", "connect", "--to", "note-b", "--graph", "proj"}, rootDir)
	if !strings.Contains(stderr, "--from") {
		t.Fatalf("stderr = %q, want --from mention", stderr)
	}
}

func TestFlowNodeConnectRequiresTo(t *testing.T) {
	rootDir := t.TempDir()
	stderr := runExpectErrorForTest(t, []string{"node", "connect", "--from", "note-a", "--graph", "proj"}, rootDir)
	if !strings.Contains(stderr, "--to") {
		t.Fatalf("stderr = %q, want --to mention", stderr)
	}
}

func TestFlowNodeConnectRequiresGraph(t *testing.T) {
	rootDir := t.TempDir()
	stderr := runExpectErrorForTest(t, []string{"node", "connect", "--from", "note-a", "--to", "note-b"}, rootDir)
	if !strings.Contains(stderr, "--graph") {
		t.Fatalf("stderr = %q, want --graph mention", stderr)
	}
}

func TestFlowNodeDisconnectRequiresFrom(t *testing.T) {
	rootDir := t.TempDir()
	stderr := runExpectErrorForTest(t, []string{"node", "disconnect", "--to", "note-b", "--graph", "proj"}, rootDir)
	if !strings.Contains(stderr, "--from") {
		t.Fatalf("stderr = %q, want --from mention", stderr)
	}
}

func TestFlowGraphPathReturnsMarkdownShortestPath(t *testing.T) {
	rootDir := t.TempDir()
	writeGraphPathWorkspaceForTest(t, rootDir, false)

	stdout, stderr := runForTest(t, []string{"graph", "path", "--from", "note-1", "--to", "note-2"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "Shortest path from note-1 to note-2 (2 hops, any-direction):") {
		t.Fatalf("stdout missing header, got %q", stdout)
	}
	if !strings.Contains(stdout, "- note note-1 [context/demo] :: Note One") {
		t.Fatalf("stdout missing note-1 line, got %q", stdout)
	}
	if !strings.Contains(stdout, "- task task-1 [work/demo] :: Task One (Ready)") {
		t.Fatalf("stdout missing task-1 line, got %q", stdout)
	}
	if !strings.Contains(stdout, "- note note-2 [context/demo] :: Note Two") {
		t.Fatalf("stdout missing note-2 line, got %q", stdout)
	}
	if !strings.Contains(stdout, "- note-1 -> task-1 [link]") {
		t.Fatalf("stdout missing first edge, got %q", stdout)
	}
	if !strings.Contains(stdout, "- task-1 -> note-2 [link]") {
		t.Fatalf("stdout missing second edge, got %q", stdout)
	}
}

func TestFlowGraphPathReturnsJSONOutput(t *testing.T) {
	rootDir := t.TempDir()
	writeGraphPathWorkspaceForTest(t, rootDir, false)

	stdout, stderr := runForTest(t, []string{"graph", "path", "--from", "note-1", "--to", "note-2", "--format", "json"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, `"from":"note-1"`) {
		t.Fatalf("stdout missing from field, got %q", stdout)
	}
	if !strings.Contains(stdout, `"to":"note-2"`) {
		t.Fatalf("stdout missing to field, got %q", stdout)
	}
	if !strings.Contains(stdout, `"found":true`) {
		t.Fatalf("stdout missing found field, got %q", stdout)
	}
	if !strings.Contains(stdout, `"distance":2`) {
		t.Fatalf("stdout missing distance field, got %q", stdout)
	}
	if !strings.Contains(stdout, `"kind":"link"`) {
		t.Fatalf("stdout missing edge kind, got %q", stdout)
	}

	directedOut, stderr := runForTest(t, []string{"graph", "path", "--from", "note-1", "--to", "note-2", "--format", "json", "--directed"}, rootDir)
	if stderr != "" {
		t.Fatalf("directed stderr = %q, want empty", stderr)
	}
	if !strings.Contains(directedOut, `"directed":true`) {
		t.Fatalf("directed stdout missing directed field, got %q", directedOut)
	}
}

func TestFlowGraphPathFindsPathViaInlineReferences(t *testing.T) {
	rootDir := t.TempDir()
	writeGraphPathWorkspaceForTest(t, rootDir, true)

	stdout, stderr := runForTest(t, []string{"graph", "path", "--from", "note-1", "--to", "note-2"}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.Contains(stdout, "Shortest path from note-1 to note-2 (2 hops, any-direction):") {
		t.Fatalf("stdout missing header, got %q", stdout)
	}
	if !strings.Contains(stdout, "- note-1 -> task-1 [reference") {
		t.Fatalf("stdout missing first reference edge, got %q", stdout)
	}
	if !strings.Contains(stdout, "- task-1 -> note-2 [reference") {
		t.Fatalf("stdout missing second reference edge, got %q", stdout)
	}
	if strings.Contains(stdout, "[link]") {
		t.Fatalf("stdout unexpectedly contains a link edge, got %q", stdout)
	}

	jsonOut, stderr := runForTest(t, []string{"graph", "path", "--from", "note-1", "--to", "note-2", "--format", "json"}, rootDir)
	if stderr != "" {
		t.Fatalf("json stderr = %q, want empty", stderr)
	}
	if !strings.Contains(jsonOut, `"kind":"reference"`) {
		t.Fatalf("json stdout missing reference kind, got %q", jsonOut)
	}
	if strings.Contains(jsonOut, `"kind":"link"`) {
		t.Fatalf("json stdout unexpectedly contains a link edge, got %q", jsonOut)
	}
}

// writeGraphPathWorkspaceForTest seeds a demo workspace with the chain
// note-1 -> task-1 -> note-2. When useReferences is true the connections are
// inline [[...]] references in the document bodies; otherwise they are
// declared frontmatter links.
func writeGraphPathWorkspaceForTest(t *testing.T, rootDir string, useReferences bool) {
	t.Helper()

	noteOne := markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "demo",
				Title: "Note One",
			},
		},
	}
	taskOne := markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "task-1",
				Type:  markdown.TaskType,
				Graph: "demo",
				Title: "Task One",
			},
			Status: "Ready",
		},
	}
	if useReferences {
		noteOne.Body = "See [[task-1]] for the plan.\n"
		taskOne.Body = "Depends on [[note-2]].\n"
	} else {
		noteOne.Metadata.Links = []markdown.NodeLink{{Node: "task-1"}}
		taskOne.Metadata.Links = []markdown.NodeLink{{Node: "note-2"}}
	}

	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "demo", "one.md"), noteOne)
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "demo", "task.md"), taskOne)
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "demo", "two.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-2",
				Type:  markdown.NoteType,
				Graph: "demo",
				Title: "Note Two",
			},
		},
	})
}

func TestFlowGraphPathUnknownNodeReturnsError(t *testing.T) {
	rootDir := t.TempDir()
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "demo", "one.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-1",
				Type:  markdown.NoteType,
				Graph: "demo",
				Title: "Note One",
			},
		},
	})

	stderr := runExpectErrorForTest(t, []string{"graph", "path", "--from", "note-1", "--to", "missing-node"}, rootDir)
	if !strings.Contains(stderr, `node "missing-node" not found`) {
		t.Fatalf("stderr = %q, want unknown-node error", stderr)
	}
}

type testOption func(*commandEnv)

func withConfigHome(configHome string) testOption {
	return func(env *commandEnv) {
		env.userConfigDir = func() (string, error) {
			return configHome, nil
		}
	}
}

func withHomeDir(homeDir string) testOption {
	return func(env *commandEnv) {
		env.userHomeDir = func() (string, error) {
			return homeDir, nil
		}
	}
}

func withStdin(input string) testOption {
	return func(env *commandEnv) {
		env.stdin = strings.NewReader(input)
		env.stdinIsTerminal = true
	}
}

func withBrowserOpener(openBrowser func(string) error) testOption {
	return func(env *commandEnv) {
		env.openBrowser = openBrowser
	}
}

func withEnvironment(values []string) testOption {
	return func(env *commandEnv) {
		env.environ = func() []string {
			return append([]string(nil), values...)
		}
	}
}

func withStartCommand(start func(execution.CommandExecution, io.Writer, io.Writer) error) testOption {
	return func(env *commandEnv) {
		env.startCommand = start
	}
}

func withLaunchGUIProcess(launch func(bool, workspace.Root) error) testOption {
	return func(env *commandEnv) {
		env.launchGUIProcess = launch
	}
}

func withSignalProcess(signal func(int, syscall.Signal) error) testOption {
	return func(env *commandEnv) {
		env.signalProcess = signal
	}
}

func withWaitForGUI(wait func(string) error) testOption {
	return func(env *commandEnv) {
		env.waitForGUI = wait
	}
}

func withWaitForGUIState(wait func(string, bool) error) testOption {
	return func(env *commandEnv) {
		env.waitForGUIState = wait
	}
}

func withShutdownWait(waitForShutdown func(string) error) testOption {
	return func(env *commandEnv) {
		env.waitForShutdown = waitForShutdown
	}
}

func runForTest(t *testing.T, args []string, workingDirectory string, options ...testOption) (string, string) {
	t.Helper()

	stdout := &bytes.Buffer{}
	stderr := &bytes.Buffer{}
	env := commandEnv{
		stdout: stdout,
		stderr: stderr,
		getwd: func() (string, error) {
			return workingDirectory, nil
		},
		userConfigDir: os.UserConfigDir,
	}

	for _, option := range options {
		option(&env)
	}

	if exitCode := run(args, env); exitCode != 0 {
		t.Fatalf("run() exitCode = %d, stdout = %q, stderr = %q", exitCode, stdout.String(), stderr.String())
	}

	return stdout.String(), stderr.String()
}

func runExpectErrorForTest(t *testing.T, args []string, workingDirectory string, options ...testOption) string {
	t.Helper()

	stdout := &bytes.Buffer{}
	stderr := &bytes.Buffer{}
	env := commandEnv{
		stdout: stdout,
		stderr: stderr,
		getwd: func() (string, error) {
			return workingDirectory, nil
		},
		userConfigDir: os.UserConfigDir,
	}

	for _, option := range options {
		option(&env)
	}

	if exitCode := run(args, env); exitCode == 0 {
		t.Fatalf("run() exitCode = 0, want non-zero, stdout = %q, stderr = %q", stdout.String(), stderr.String())
	}

	return stderr.String()
}

// writeDocumentForTest upserts a document into the canonical store at the given
// absolute `.flow`-relative path. CLI tests seed the store because content lives
// there, not in markdown files.
func writeDocumentForTest(t *testing.T, path string, document markdown.Document) {
	t.Helper()

	flowPath, storeRelativePath := flowPathAndStoreRelativePathForTest(t, path)
	record, err := core.StoreDocumentFromMarkdown(storeRelativePath, document)
	if err != nil {
		t.Fatalf("StoreDocumentFromMarkdown() error = %v", err)
	}

	database, err := store.Open(core.StorePathForFlowPath(flowPath))
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	defer func() { _ = database.Close() }()

	if _, err := database.GetDocument(record.ID); err == nil {
		if _, err := database.UpdateDocument(record); err != nil {
			t.Fatalf("UpdateDocument(%s) error = %v", record.ID, err)
		}
		return
	} else if !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("GetDocument(%s) error = %v", record.ID, err)
	}

	if _, err := database.CreateDocument(record); err != nil {
		t.Fatalf("CreateDocument(%s) error = %v", record.ID, err)
	}
}

// flowPathAndStoreRelativePathForTest splits a test document path of the form
// `<flowPath>/data/content/...` into the `.flow` directory and the data-relative
// store path.
func flowPathAndStoreRelativePathForTest(t *testing.T, path string) (string, string) {
	t.Helper()

	slash := filepath.ToSlash(path)
	marker := "/" + workspace.DataDirName + "/"
	markerIndex := strings.Index(slash, marker)
	if markerIndex < 0 {
		t.Fatalf("test document path %q is not inside the workspace data directory", path)
	}
	return slash[:markerIndex], slash[markerIndex+len(marker):]
}

// loadStoredDocumentForTest reads a document from the canonical store by its
// `.flow`-relative path. Content lives in the store, so CLI tests assert against
// the store rather than markdown files.
func loadStoredDocumentForTest(t *testing.T, rootDir string, relativePath string) markdown.Document {
	t.Helper()

	root, err := workspace.ResolveLocal(rootDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	documents, err := workspace.LoadDocuments(root.FlowPath)
	if err != nil {
		t.Fatalf("LoadDocuments() error = %v", err)
	}
	for _, item := range documents {
		if item.Path == relativePath {
			return item.Document
		}
	}

	t.Fatalf("document %q not found in store", relativePath)
	return nil
}

// assertStoredDocumentAbsentForTest fails when a document is still stored at
// the given `.flow`-relative path.
func assertStoredDocumentAbsentForTest(t *testing.T, rootDir string, relativePath string) {
	t.Helper()

	root, err := workspace.ResolveLocal(rootDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	documents, err := workspace.LoadDocuments(root.FlowPath)
	if err != nil {
		t.Fatalf("LoadDocuments() error = %v", err)
	}
	for _, item := range documents {
		if item.Path == relativePath {
			t.Fatalf("document %q is still present in the store", relativePath)
		}
	}
}

func openIndexForTest(t *testing.T, path string) *sql.DB {
	t.Helper()

	database, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatalf("sql.Open() error = %v", err)
	}

	return database
}

func assertIntQuery(t *testing.T, database *sql.DB, query string, want int) {
	t.Helper()

	var got int
	if err := database.QueryRow(query).Scan(&got); err != nil {
		t.Fatalf("QueryRow(%q) error = %v", query, err)
	}

	if got != want {
		t.Fatalf("QueryRow(%q) = %d, want %d", query, got, want)
	}
}

func availablePortForTest(t *testing.T) int {
	t.Helper()

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen() error = %v", err)
	}
	defer listener.Close()

	return listener.Addr().(*net.TCPAddr).Port
}

func assertGUIResponse(url string) error {
	client := &http.Client{Timeout: 2 * time.Second}
	var lastErr error
	for range 20 {
		response, err := client.Get(url)
		if err != nil {
			lastErr = err
			time.Sleep(10 * time.Millisecond)
			continue
		}

		body, err := io.ReadAll(response.Body)
		response.Body.Close()
		if err != nil {
			return fmt.Errorf("read GUI response: %w", err)
		}

		if response.StatusCode != http.StatusOK {
			return fmt.Errorf("unexpected GUI status: %d", response.StatusCode)
		}

		if !strings.Contains(string(body), "<div id=\"root\"></div>") {
			return fmt.Errorf("GUI response missing root element")
		}

		return nil
	}

	return fmt.Errorf("GET %s did not succeed: %w", url, lastErr)
}

func mustResolveLocalRootForTest(t *testing.T, rootDir string) workspace.Root {
	t.Helper()

	root, err := workspace.ResolveLocal(rootDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	return root
}

func mustInitializeLocalWorkspaceForTest(t *testing.T, rootDir string) workspace.Root {
	t.Helper()

	root := mustResolveLocalRootForTest(t, rootDir)
	if err := initializeWorkspace(root); err != nil {
		t.Fatalf("initializeWorkspace() error = %v", err)
	}

	return root
}

func startSimulatedGUIProcess(t *testing.T, runtime *execution.GUIRuntime, root workspace.Root, port int, pid int) error {
	t.Helper()

	handler, err := httpapi.NewMux(httpapi.Options{Root: root})
	if err != nil {
		return err
	}

	result, err := runtime.Start(root, port, handler)
	if err != nil {
		return err
	}

	return execution.WriteGUIState(root, execution.GUIState{PID: pid, Port: result.Port, URL: result.URL})
}

// A document's declared frontmatter links are projected into the derived index,
// so the CLI edge surfaces report them: `flow node edges` and `flow node
// neighbors` list the projected rows, and `flow graph validate` reports a
// deliberately incompatible relationship instead of passing vacuously. The
// workspace holds no markdown files, so the projection can only come from the
// store.
func TestNodeEdgesAndGraphValidateReadStoreProjectedEdges(t *testing.T) {
	t.Parallel()

	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)

	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "proj", "task-a.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "task-a",
				Type:  markdown.TaskType,
				Graph: "proj",
				Title: "Task A",
			},
			Status: "Ready",
			Links: []markdown.NodeLink{
				{Node: "task-b", Context: "needs the parser", Relationships: []string{"depends-on"}},
			},
		},
		Body: "# Task A\n",
	})
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "proj", "task-b.md"), markdown.TaskDocument{
		Metadata: markdown.TaskMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "task-b",
				Type:  markdown.TaskType,
				Graph: "proj",
				Title: "Task B",
			},
			Status: "Ready",
		},
		Body: "# Task B\n",
	})
	// A note cannot declare an execution dependency, so this link must surface as
	// an error violation.
	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", "proj", "note-a.md"), markdown.NoteDocument{
		Metadata: markdown.NoteMetadata{
			CommonFields: markdown.CommonFields{
				ID:    "note-a",
				Type:  markdown.NoteType,
				Graph: "proj",
				Title: "Note A",
			},
			Links: []markdown.NodeLink{
				{Node: "task-a", Relationships: []string{"depends-on"}},
			},
		},
		Body: "# Note A\n",
	})

	stdout, _ := runForTest(t, []string{"node", "edges", "--id", "task-a"}, rootDir)
	for _, want := range []string{"link:task-a:task-b", "task-a → task-b", "[depends-on] (proj)"} {
		if !strings.Contains(stdout, want) {
			t.Fatalf("node edges stdout = %q, want it to contain %q", stdout, want)
		}
	}

	// The link context is carried in the edge body, which only the JSON form
	// exposes.
	edgesJSON, _ := runForTest(t, []string{"node", "edges", "--id", "task-a", "--format", "json"}, rootDir)
	if !strings.Contains(edgesJSON, "needs the parser") {
		t.Fatalf("node edges --format json = %q, want the link context in body", edgesJSON)
	}

	neighbors, _ := runForTest(t, []string{"node", "neighbors", "--id", "task-a"}, rootDir)
	for _, want := range []string{"task-b", "note-a"} {
		if !strings.Contains(neighbors, want) {
			t.Fatalf("node neighbors stdout = %q, want it to contain %q", neighbors, want)
		}
	}

	// `graph validate` lists the violations on stdout and reports the error
	// summary on stderr, so capture both: the deliberate note --depends-on--> task
	// link must be reported instead of the run passing vacuously.
	validationStdout := &bytes.Buffer{}
	validationStderr := &bytes.Buffer{}
	validationEnv := commandEnv{
		stdout: validationStdout,
		stderr: validationStderr,
		getwd: func() (string, error) {
			return rootDir, nil
		},
		userConfigDir: os.UserConfigDir,
	}
	if exitCode := run([]string{"graph", "validate"}, validationEnv); exitCode == 0 {
		t.Fatalf("graph validate exitCode = 0, want non-zero; stdout = %q", validationStdout.String())
	}
	if !strings.Contains(validationStdout.String(), "depends-on requires a task or command source") {
		t.Fatalf("graph validate stdout = %q, want the depends-on source violation", validationStdout.String())
	}
	if !strings.Contains(validationStderr.String(), "1 error(s)") {
		t.Fatalf("graph validate stderr = %q, want a one-error summary", validationStderr.String())
	}
}

func TestFlowUploadStoresAssetForAnEditorBlock(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	runForTest(t, []string{"create", "note", "--file", "demo", "--graph", "notes", "--title", "Demo", "--body", "Body"}, rootDir)

	sourcePath := filepath.Join(t.TempDir(), "diagram.png")
	if err := os.WriteFile(sourcePath, []byte("png bytes"), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	stdout, stderr := runForTest(t, []string{
		"upload", "--file", sourcePath, "--document", "notes/demo", "--format", "markdown",
	}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	if !strings.HasPrefix(stdout, "![diagram](/api/files?path=") {
		t.Fatalf("upload stdout = %q, want an image block markdown line", stdout)
	}

	// The bytes live in the store beside the document, and no file is written.
	root := mustResolveLocalRootForTest(t, rootDir)
	content, _, err := workspace.ReadAsset(root, "data/content/notes/diagram.png")
	if err != nil {
		t.Fatalf("ReadAsset() error = %v", err)
	}
	if string(content) != "png bytes" {
		t.Fatalf("stored asset = %q, want the uploaded bytes", content)
	}
	if _, err := os.Stat(filepath.Join(rootDir, ".flow", "data", "content", "notes", "diagram.png")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("upload wrote a file to disk: %v", err)
	}

	// The printed snippet is exactly what the editor renders as an image block.
	runForTest(t, []string{
		"update", "--path", "data/content/notes/demo.md", "--body", strings.TrimSpace(stdout),
	}, rootDir)
	document, _, found, err := workspace.LoadDocumentReadModel(root.FlowPath, "notes/demo")
	if err != nil {
		t.Fatalf("LoadDocumentReadModel() error = %v", err)
	}
	if !found {
		t.Fatal("LoadDocumentReadModel() found = false, want the created note")
	}
	for _, want := range []string{`"type":"image"`, `data%2Fcontent%2Fnotes%2Fdiagram.png`} {
		if !strings.Contains(document.BlocksJSON, want) {
			t.Fatalf("stored blocks = %q, want it to contain %q", document.BlocksJSON, want)
		}
	}
}

func TestFlowUploadClassifiesPDFAndAttachmentBlocks(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	runForTest(t, []string{"create", "note", "--file", "demo", "--graph", "notes", "--title", "Demo", "--body", "Body"}, rootDir)

	sourceDir := t.TempDir()
	pdfPath := filepath.Join(sourceDir, "spec.pdf")
	if err := os.WriteFile(pdfPath, []byte("pdf bytes"), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}
	csvPath := filepath.Join(sourceDir, "data.csv")
	if err := os.WriteFile(csvPath, []byte("a,b\n"), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	// A PDF and any other asset become embed links, not image embeds.
	pdfStdout, stderr := runForTest(t, []string{
		"upload", "--file", pdfPath, "--document", "notes/demo", "--format", "markdown",
	}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.HasPrefix(pdfStdout, "[spec.pdf](/api/files?path=") {
		t.Fatalf("pdf upload stdout = %q, want a PDF link line", pdfStdout)
	}

	csvStdout, stderr := runForTest(t, []string{
		"upload", "--file", csvPath, "--document", "notes/demo", "--format", "markdown",
	}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.HasPrefix(csvStdout, "[data.csv](/api/files?path=") {
		t.Fatalf("attachment upload stdout = %q, want an attachment link line", csvStdout)
	}

	jsonStdout, stderr := runForTest(t, []string{
		"upload", "--file", pdfPath, "--document", "notes/demo", "--format", "json",
	}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	for _, want := range []string{`"block":"pdf"`, `"url":"/api/files?path=`, `"path":"data/content/notes/`} {
		if !strings.Contains(jsonStdout, want) {
			t.Fatalf("upload --format json = %q, want it to contain %q", jsonStdout, want)
		}
	}
}

func TestFlowUploadDefaultsToTheUploadsDirectory(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)

	sourcePath := filepath.Join(t.TempDir(), "scratch.txt")
	if err := os.WriteFile(sourcePath, []byte("scratch"), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	stdout, stderr := runForTest(t, []string{"upload", "--file", sourcePath}, rootDir)
	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.HasPrefix(stdout, "/api/files?path=data%2Fuploads%2Fscratch") {
		t.Fatalf("upload stdout = %q, want a data/uploads URL", stdout)
	}
}

func TestFlowUploadRejectsInvalidInput(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)

	sourcePath := filepath.Join(t.TempDir(), "diagram.png")
	if err := os.WriteFile(sourcePath, []byte("png bytes"), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	cases := [][]string{
		{"upload"},
		{"upload", "--file", sourcePath, "--format", "bogus"},
		// A document that resolves to neither an id nor a Markdown path is a
		// typo, not a request to scatter the asset.
		{"upload", "--file", sourcePath, "--document", "missing/doc"},
		{"upload", "--file", filepath.Join(t.TempDir(), "absent.png")},
	}
	for _, args := range cases {
		if stderr := runExpectErrorForTest(t, args, rootDir); strings.TrimSpace(stderr) == "" {
			t.Fatalf("args %v produced no error", args)
		}
	}
}

func TestFlowBodyFileReadsMultiLineBlockBodies(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)

	bodyPath := filepath.Join(t.TempDir(), "body.md")
	if err := os.WriteFile(bodyPath, []byte("## Diagram\n\n```mermaid\ngraph TD;\n```\n"), 0o644); err != nil {
		t.Fatalf("WriteFile() error = %v", err)
	}

	// Create reads the body from a file, so a multi-line fence never passes
	// through the shell.
	if _, stderr := runForTest(t, []string{
		"create", "note", "--file", "demo", "--graph", "notes", "--title", "Demo", "--body-file", bodyPath,
	}, rootDir); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}

	root := mustResolveLocalRootForTest(t, rootDir)
	document, _, found, err := workspace.LoadDocumentReadModel(root.FlowPath, "notes/demo")
	if err != nil {
		t.Fatalf("LoadDocumentReadModel() error = %v", err)
	}
	if !found {
		t.Fatal("LoadDocumentReadModel() found = false, want the created note")
	}
	if !strings.Contains(document.BlocksJSON, `"type":"mermaid"`) {
		t.Fatalf("stored blocks = %q, want a mermaid block", document.BlocksJSON)
	}

	// Update and node update accept stdin (`-`).
	if _, stderr := runForTest(t, []string{
		"update", "--path", "data/content/notes/demo.md", "--body-file", "-",
	}, rootDir, withStdin("```math\nx^2\n```\n")); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	document, _, found, err = workspace.LoadDocumentReadModel(root.FlowPath, "notes/demo")
	if err != nil || !found {
		t.Fatalf("LoadDocumentReadModel() error = %v, found = %v", err, found)
	}
	if !strings.Contains(document.BlocksJSON, `"type":"math"`) {
		t.Fatalf("stored blocks = %q, want a math block", document.BlocksJSON)
	}

	if _, stderr := runForTest(t, []string{
		"node", "update", "--id", "notes/demo", "--body-file", "-",
	}, rootDir, withStdin("- [x] done\n")); stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	document, _, found, err = workspace.LoadDocumentReadModel(root.FlowPath, "notes/demo")
	if err != nil || !found {
		t.Fatalf("LoadDocumentReadModel() error = %v, found = %v", err, found)
	}
	if !strings.Contains(document.BlocksJSON, `"type":"list-item"`) || !strings.Contains(document.BlocksJSON, `"marker":"check"`) {
		t.Fatalf("stored blocks = %q, want a checklist list-item block", document.BlocksJSON)
	}

	// Passing both body flags is ambiguous and must be rejected.
	for _, args := range [][]string{
		{"update", "--path", "data/content/notes/demo.md", "--body", "x", "--body-file", bodyPath},
		{"node", "update", "--id", "notes/demo", "--body", "x", "--body-file", bodyPath},
	} {
		stderr := runExpectErrorForTest(t, args, rootDir)
		if !strings.Contains(stderr, "cannot be used together") {
			t.Fatalf("args %v stderr = %q, want the ambiguity error", args, stderr)
		}
	}
}

func stopSimulatedGUIProcess(runtime *execution.GUIRuntime, root workspace.Root) error {
	if err := runtime.Stop(root); err != nil && !errors.Is(err, execution.ErrGUIServerNotRunning) {
		return err
	}

	return execution.RemoveGUIState(root)
}
