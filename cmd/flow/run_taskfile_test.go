package main

import (
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"testing"

	"github.com/lex/flow/internal/execution"
	"github.com/lex/flow/internal/markdown"
)

const taskfileCommandBody = "version: '3'\n\ntasks:\n  default:\n    desc: Say hello\n    cmds:\n      - echo hello-from-default\n  build:\n    desc: Build artifact\n    cmds:\n      - echo building-artifact\n"

func writeTaskfileCommandForTest(t *testing.T, rootDir string, relativePath string, document markdown.CommandDocument) {
	t.Helper()

	writeDocumentForTest(t, filepath.Join(rootDir, ".flow", "data", "content", relativePath), document)
}

func TestFlowRunTaskfileDefaultTask(t *testing.T) {
	rootDir := t.TempDir()
	writeTaskfileCommandForTest(t, rootDir, "commands/hello.md", markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-hello", Type: markdown.CommandType, Graph: "commands", Title: "Hello"},
			Name:         "hello",
		},
		Body: taskfileCommandBody,
	})

	stdout, stderr := runForTest(t, []string{"run", "hello"}, rootDir)

	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "Running command Hello (cmd-hello)") {
		t.Fatalf("stdout = %q, want run header", stdout)
	}
	if !strings.Contains(stdout, "hello-from-default") {
		t.Fatalf("stdout = %q, want default task output", stdout)
	}
	if !strings.Contains(stdout, "Completed command Hello (cmd-hello)") {
		t.Fatalf("stdout = %q, want completion header", stdout)
	}
}

func TestFlowRunTaskfileNamedTask(t *testing.T) {
	rootDir := t.TempDir()
	writeTaskfileCommandForTest(t, rootDir, "commands/hello.md", markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-hello", Type: markdown.CommandType, Graph: "commands", Title: "Hello"},
			Name:         "hello",
		},
		Body: taskfileCommandBody,
	})

	stdout, stderr := runForTest(t, []string{"run", "cmd-hello", "build"}, rootDir)

	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "task build") {
		t.Fatalf("stdout = %q, want named task header", stdout)
	}
	if !strings.Contains(stdout, "building-artifact") {
		t.Fatalf("stdout = %q, want named task output", stdout)
	}
	if strings.Contains(stdout, "hello-from-default") {
		t.Fatalf("stdout = %q, want only the named task to run", stdout)
	}
}

func TestFlowRunTaskfileUnknownTaskListsAvailable(t *testing.T) {
	rootDir := t.TempDir()
	writeTaskfileCommandForTest(t, rootDir, "commands/hello.md", markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-hello", Type: markdown.CommandType, Graph: "commands", Title: "Hello"},
			Name:         "hello",
		},
		Body: taskfileCommandBody,
	})

	stderr := runExpectErrorForTest(t, []string{"run", "hello", "missing"}, rootDir)

	if !strings.Contains(stderr, "missing") || !strings.Contains(stderr, "build") {
		t.Fatalf("stderr = %q, want unknown-task error listing available tasks", stderr)
	}
}

func TestFlowRunTaskfileList(t *testing.T) {
	rootDir := t.TempDir()
	writeTaskfileCommandForTest(t, rootDir, "commands/hello.md", markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-hello", Type: markdown.CommandType, Graph: "commands", Title: "Hello"},
			Name:         "hello",
		},
		Body: taskfileCommandBody,
	})

	stdout, stderr := runForTest(t, []string{"run", "hello", "--list"}, rootDir)

	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if !strings.Contains(stdout, "default") || !strings.Contains(stdout, "Say hello") {
		t.Fatalf("stdout = %q, want default task with description", stdout)
	}
	if !strings.Contains(stdout, "build") || !strings.Contains(stdout, "Build artifact") {
		t.Fatalf("stdout = %q, want build task with description", stdout)
	}
}

func TestFlowRunTaskfileListRejectsInvalidTaskfile(t *testing.T) {
	rootDir := t.TempDir()
	writeTaskfileCommandForTest(t, rootDir, "commands/bad.md", markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-bad", Type: markdown.CommandType, Graph: "commands", Title: "Bad"},
			Name:         "bad",
		},
		Body: "version: '3'\n\ntasks:\n  broken:\n  - not: [valid\n",
	})

	runExpectErrorForTest(t, []string{"run", "bad", "--list"}, rootDir)
}

func TestFlowRunLegacyCommandUnchanged(t *testing.T) {
	rootDir := t.TempDir()
	writeTaskfileCommandForTest(t, rootDir, "release/prepare.md", markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-prepare", Type: markdown.CommandType, Graph: "release", Title: "Prepare"},
			Name:         "prepare",
			Run:          "printf prepared-output",
		},
		Body: "Notes about the prepare step.\n",
	})

	var received execution.CommandExecution
	stdout, stderr := runForTest(
		t,
		[]string{"run", "prepare"},
		rootDir,
		withStartCommand(func(commandExecution execution.CommandExecution, stdout io.Writer, stderr io.Writer) error {
			received = commandExecution
			_, err := fmt.Fprintln(stdout, "legacy step executed")
			return err
		}),
	)

	if stderr != "" {
		t.Fatalf("stderr = %q, want empty", stderr)
	}
	if received.ID != "cmd-prepare" || received.Run != "printf prepared-output" {
		t.Fatalf("received = %#v, want legacy shell step prepared", received)
	}
	if !strings.Contains(stdout, "Running command Prepare (cmd-prepare)") || !strings.Contains(stdout, "Completed command Prepare (cmd-prepare)") {
		t.Fatalf("stdout = %q, want legacy run headers", stdout)
	}
	if !strings.Contains(stdout, "legacy step executed") {
		t.Fatalf("stdout = %q, want legacy startCommand output", stdout)
	}
}

func TestFlowRunLegacyCommandRejectsTaskNameAndList(t *testing.T) {
	rootDir := t.TempDir()
	writeTaskfileCommandForTest(t, rootDir, "release/prepare.md", markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-prepare", Type: markdown.CommandType, Graph: "release", Title: "Prepare"},
			Name:         "prepare",
			Run:          "printf prepared-output",
		},
	})

	if stderr := runExpectErrorForTest(t, []string{"run", "prepare", "build"}, rootDir, withStartCommand(func(execution.CommandExecution, io.Writer, io.Writer) error {
		return errors.New("must not run")
	})); !strings.Contains(stderr, "single shell step") {
		t.Fatalf("stderr = %q, want single-step explanation", stderr)
	}

	if stderr := runExpectErrorForTest(t, []string{"run", "prepare", "--list"}, rootDir, withStartCommand(func(execution.CommandExecution, io.Writer, io.Writer) error {
		return errors.New("must not run")
	})); !strings.Contains(stderr, "no task list") {
		t.Fatalf("stderr = %q, want no-task-list explanation", stderr)
	}
}
