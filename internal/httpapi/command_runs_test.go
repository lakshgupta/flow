package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/lex/flow/internal/execution"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/workspace"
)

const taskfileEndpointBody = "version: '3'\n\ntasks:\n  default:\n    desc: Say hello\n    cmds:\n      - echo hello-from-endpoint\n  build:\n    desc: Build artifact\n    cmds:\n      - echo building-artifact\n"

func newTaskfileEndpointTestHandler(t *testing.T, documentID string, body string) (http.Handler, workspace.Root) {
	t.Helper()

	root := createHTTPAPITestWorkspace(t)
	writeWorkspaceDocument(t, filepath.Join(root.FlowPath, "data", "content", "commands", "tf.md"), markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: documentID, Type: markdown.CommandType, Graph: "commands", Title: "Endpoint Command"},
			Name:         "tf-command",
		},
		Body: body,
	})

	registry := execution.NewRunRegistry()
	handler, err := NewMux(Options{Root: root, RunRegistry: registry})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}
	// Join any in-flight run goroutine (and its OnComplete output persistence,
	// which rebuilds the derived index) before the test's temp workspace is
	// removed. t.Cleanup runs before t.TempDir's cleanup (LIFO), so the
	// background writer can no longer create files under .flow/config while the
	// directory is being removed.
	t.Cleanup(registry.WaitForIdle)
	return handler, root
}

type taskRunStatusPayload struct {
	RunID     string `json:"runId"`
	CommandID string `json:"commandId"`
	TaskName  string `json:"taskName"`
	Status    string `json:"status"`
	ExitCode  int    `json:"exitCode"`
	Error     string `json:"error"`
	Output    string `json:"output"`
}

func waitForTerminalRunStatus(t *testing.T, handler http.Handler, runID string) taskRunStatusPayload {
	t.Helper()

	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/command-runs/"+runID, nil))
		if recorder.Code != http.StatusOK {
			t.Fatalf("run status status = %d, body = %s", recorder.Code, recorder.Body.String())
		}

		var payload taskRunStatusPayload
		if err := json.NewDecoder(recorder.Body).Decode(&payload); err != nil {
			t.Fatalf("Decode() error = %v", err)
		}
		if payload.Status != "running" {
			return payload
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("run did not reach a terminal state in time")
	return taskRunStatusPayload{}
}

func TestCommandTasksEndpointListsTasks(t *testing.T) {

	handler, _ := newTaskfileEndpointTestHandler(t, "cmd-tf", taskfileEndpointBody)

	response := performJSONRequest[commandTasksResponse](t, handler, http.MethodGet, "/api/commands/cmd-tf/tasks")
	if len(response.Tasks) != 2 {
		t.Fatalf("tasks = %#v, want 2 tasks", response.Tasks)
	}
	if response.Tasks[0].Name != "build" || response.Tasks[0].Desc != "Build artifact" {
		t.Fatalf("tasks[0] = %#v, want build/Build artifact", response.Tasks[0])
	}
	if response.Tasks[1].Name != "default" || response.Tasks[1].Desc != "Say hello" {
		t.Fatalf("tasks[1] = %#v, want default/Say hello", response.Tasks[1])
	}
}

func TestCommandTasksEndpointUnknownCommandReturns404(t *testing.T) {

	handler, _ := newTaskfileEndpointTestHandler(t, "cmd-tf", taskfileEndpointBody)

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/commands/does-not-exist/tasks", nil))
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404, body = %s", recorder.Code, recorder.Body.String())
	}
}

func TestCommandTasksEndpointInvalidTaskfileReturns422(t *testing.T) {

	handler, _ := newTaskfileEndpointTestHandler(t, "cmd-tf-bad", "this is prose, not a taskfile\n")

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/commands/cmd-tf-bad/tasks", nil))
	if recorder.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422, body = %s", recorder.Code, recorder.Body.String())
	}
}

func TestCommandRunStartsAndPersistsOutput(t *testing.T) {

	handler, root := newTaskfileEndpointTestHandler(t, "cmd-tf", taskfileEndpointBody)

	start := performJSONRequestWithBody[commandRunStartResponse](t, handler, http.MethodPost, "/api/commands/cmd-tf/run", map[string]any{"task": ""})
	if strings.TrimSpace(start.RunID) == "" {
		t.Fatalf("runId = %q, want non-empty", start.RunID)
	}

	run := waitForTerminalRunStatus(t, handler, start.RunID)
	if run.Status != "success" || run.ExitCode != 0 {
		t.Fatalf("run = %#v, want success with exit 0", run)
	}
	if run.CommandID != "cmd-tf" || run.TaskName != "default" {
		t.Fatalf("run identity = %#v, want cmd-tf/default", run)
	}
	if !strings.Contains(run.Output, "hello-from-endpoint") {
		t.Fatalf("output = %q, want captured echo output", run.Output)
	}

	// Persistence is asynchronous (OnComplete after the terminal state), so
	// poll the node body until the Output section carries the run output.
	persisted := waitForPersistedOutput(t, root, "hello-from-endpoint")
	if !strings.Contains(persisted, "version: '3'") {
		t.Fatalf("persisted body = %q, want Taskfile part preserved", persisted)
	}
}

// waitForPersistedOutput polls the command node body until the Output
// section contains the expected text.
func waitForPersistedOutput(t *testing.T, root workspace.Root, expected string) string {
	t.Helper()

	relativePath := "data/content/commands/tf.md"
	deadline := time.Now().Add(15 * time.Second)
	var body string
	for time.Now().Before(deadline) {
		documents, err := workspace.LoadDocuments(root.FlowPath)
		if err != nil {
			t.Fatalf("LoadDocuments() error = %v", err)
		}
		body = ""
		for _, item := range documents {
			if item.Path == relativePath {
				body = item.Document.BodyContent()
				break
			}
		}
		if index := strings.Index(body, "## Output"); index >= 0 && strings.Contains(body[index:], expected) {
			return body
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("persisted body = %q, want Output section containing %q", body, expected)
	return body
}

func TestCommandRunNamedTaskAndRerunReplacesOutput(t *testing.T) {

	handler, root := newTaskfileEndpointTestHandler(t, "cmd-tf", taskfileEndpointBody)

	first := performJSONRequestWithBody[commandRunStartResponse](t, handler, http.MethodPost, "/api/commands/cmd-tf/run", map[string]any{"task": "build"})
	firstRun := waitForTerminalRunStatus(t, handler, first.RunID)
	if firstRun.Status != "success" || firstRun.TaskName != "build" {
		t.Fatalf("first run = %#v, want success on build", firstRun)
	}

	second := performJSONRequestWithBody[commandRunStartResponse](t, handler, http.MethodPost, "/api/commands/cmd-tf/run", map[string]any{"task": "default"})
	secondRun := waitForTerminalRunStatus(t, handler, second.RunID)
	if secondRun.Status != "success" || secondRun.TaskName != "default" {
		t.Fatalf("second run = %#v, want success on default", secondRun)
	}

	persisted := waitForPersistedOutput(t, root, "hello-from-endpoint")
	outputSection := persisted[strings.Index(persisted, "## Output"):]
	if strings.Contains(outputSection, "task: [build]") {
		t.Fatalf("output section = %q, want previous run output replaced", outputSection)
	}
	if strings.Count(persisted, "## Output") != 1 {
		t.Fatalf("persisted body = %q, want exactly one Output heading", persisted)
	}
}

func TestCommandRunRejectsSecondRunWhileOneIsActive(t *testing.T) {
	t.Parallel()

	body := "version: '3'\n\ntasks:\n  slow:\n    cmds:\n      - sleep 5\n"
	handler, _ := newTaskfileEndpointTestHandler(t, "commands/tf", body)

	// First run starts.
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/api/commands/commands/tf/run", strings.NewReader(`{"task":"slow"}`)))
	if recorder.Code != http.StatusAccepted {
		t.Fatalf("first run status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var started commandRunStartResponse
	if err := json.NewDecoder(recorder.Body).Decode(&started); err != nil {
		t.Fatalf("decode start response: %v", err)
	}

	// Second run for the same command is rejected with 409 while the first
	// is still active.
	second := httptest.NewRecorder()
	handler.ServeHTTP(second, httptest.NewRequest(http.MethodPost, "/api/commands/commands/tf/run", strings.NewReader(`{"task":"slow"}`)))
	if second.Code != http.StatusConflict {
		t.Fatalf("second run status = %d, body = %s, want 409", second.Code, second.Body.String())
	}

	// Cancelling the first run frees the command for a new run.
	cancelRecorder := httptest.NewRecorder()
	handler.ServeHTTP(cancelRecorder, httptest.NewRequest(http.MethodPost, "/api/command-runs/"+started.RunID+"/cancel", nil))
	if cancelRecorder.Code != http.StatusOK {
		t.Fatalf("cancel status = %d, body = %s", cancelRecorder.Code, cancelRecorder.Body.String())
	}
	var cancelled taskRunStatusPayload
	if err := json.NewDecoder(cancelRecorder.Body).Decode(&cancelled); err != nil {
		t.Fatalf("decode cancel response: %v", err)
	}
	if cancelled.Status != "cancelled" {
		t.Fatalf("cancelled run status = %q, want cancelled", cancelled.Status)
	}

	afterCancel := httptest.NewRecorder()
	handler.ServeHTTP(afterCancel, httptest.NewRequest(http.MethodPost, "/api/commands/commands/tf/run", strings.NewReader(`{"task":"slow"}`)))
	if afterCancel.Code != http.StatusAccepted {
		t.Fatalf("run after cancel status = %d, body = %s, want 202", afterCancel.Code, afterCancel.Body.String())
	}
	var restarted commandRunStartResponse
	if err := json.NewDecoder(afterCancel.Body).Decode(&restarted); err != nil {
		t.Fatalf("decode restart response: %v", err)
	}
	// Cancel the restarted run so the test leaves nothing running.
	cleanup := httptest.NewRecorder()
	handler.ServeHTTP(cleanup, httptest.NewRequest(http.MethodPost, "/api/command-runs/"+restarted.RunID+"/cancel", nil))
	if cleanup.Code != http.StatusOK {
		t.Fatalf("cleanup cancel status = %d, body = %s", cleanup.Code, cleanup.Body.String())
	}
	waitForTerminalRunStatus(t, handler, restarted.RunID)
}

func TestCommandRunCancelUnknownRunReturns409(t *testing.T) {
	t.Parallel()

	handler, _ := newTaskfileEndpointTestHandler(t, "commands/tf", taskfileEndpointBody)

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/api/command-runs/run-unknown/cancel", nil))
	if recorder.Code != http.StatusConflict {
		t.Fatalf("cancel unknown run status = %d, body = %s, want 409", recorder.Code, recorder.Body.String())
	}
}

func TestCommandRunUnknownTaskReturns400WithTaskList(t *testing.T) {

	handler, _ := newTaskfileEndpointTestHandler(t, "cmd-tf", taskfileEndpointBody)

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/api/commands/cmd-tf/run", strings.NewReader(`{"task":"missing"}`)))
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400, body = %s", recorder.Code, recorder.Body.String())
	}
	body := recorder.Body.String()
	if !strings.Contains(body, "missing") || !strings.Contains(body, "build") || !strings.Contains(body, "default") {
		t.Fatalf("body = %q, want error listing available tasks", body)
	}
}

func TestCommandRunNoDefaultReturns400WithTaskList(t *testing.T) {

	body := "version: '3'\n\ntasks:\n  only:\n    cmds:\n      - echo only\n"
	handler, _ := newTaskfileEndpointTestHandler(t, "cmd-tf-nodefault", body)

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/api/commands/cmd-tf-nodefault/run", strings.NewReader(`{}`)))
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400, body = %s", recorder.Code, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "no default task") {
		t.Fatalf("body = %q, want no-default error", recorder.Body.String())
	}
}

func TestCommandRunStatusUnknownRunReturns404(t *testing.T) {

	handler, _ := newTaskfileEndpointTestHandler(t, "cmd-tf", taskfileEndpointBody)

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/command-runs/run-999", nil))
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404, body = %s", recorder.Code, recorder.Body.String())
	}
}
