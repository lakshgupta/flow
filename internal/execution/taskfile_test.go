package execution

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/workspace"
)

const sampleTaskfileBody = "version: '3'\n\ntasks:\n  default:\n    desc: Say hello\n    cmds:\n      - echo hello\n"

func writeCommandDocument(t *testing.T, root workspace.Root, relativePath string, document markdown.CommandDocument) markdown.CommandDocument {
	t.Helper()

	path := filepath.Join(root.FlowPath, "data", "content", relativePath)
	writeExecutionDocument(t, path, document)

	return document
}

func newTestCommand(id string, body string) markdown.CommandDocument {
	return markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: id, Type: markdown.CommandType, Graph: "commands", Title: "Test command"},
			Name:         id,
		},
		Body: body,
	}
}

func waitForTerminalRun(t *testing.T, registry *RunRegistry, runID string) TaskRun {
	t.Helper()

	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		snapshot, ok := registry.Snapshot(runID)
		if !ok {
			t.Fatalf("run %s not found in registry", runID)
		}
		if snapshot.Status != TaskRunStatusRunning {
			return snapshot
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("run did not reach a terminal state in time")
	return TaskRun{}
}

func assertTempTaskfilesCleaned(t *testing.T, root workspace.Root) {
	t.Helper()

	entries, err := os.ReadDir(filepath.Join(root.FlowPath, "tmp", "taskfiles"))
	if err != nil {
		t.Fatalf("ReadDir() error = %v", err)
	}
	if len(entries) != 0 {
		names := make([]string, 0, len(entries))
		for _, entry := range entries {
			names = append(names, entry.Name())
		}
		t.Fatalf("temp taskfiles not cleaned: %v", names)
	}
}

func TestBuildTaskfileSourceSynthesizesLegacyTask(t *testing.T) {
	t.Parallel()

	document := markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-legacy", Type: markdown.CommandType, Graph: "release", Title: "Legacy"},
			Name:         "legacy",
			Run:          "echo one\necho two",
			Env:          map[string]string{"GOOS": "linux"},
		},
	}

	source, err := BuildTaskfileSource(document)
	if err != nil {
		t.Fatalf("BuildTaskfileSource() error = %v", err)
	}

	if !strings.Contains(source, "version: '3'") || !strings.Contains(source, "default:") {
		t.Fatalf("source missing synthesized default task: %s", source)
	}
	if !strings.Contains(source, `"echo one"`) || !strings.Contains(source, `"echo two"`) {
		t.Fatalf("source missing run lines: %s", source)
	}
	if !strings.Contains(source, "GOOS: \"linux\"") {
		t.Fatalf("source missing env: %s", source)
	}
}

func TestBuildTaskfileSourceRejectsEmptyCommand(t *testing.T) {
	t.Parallel()

	if _, err := BuildTaskfileSource(newTestCommand("cmd-empty", "   \n")); err == nil {
		t.Fatal("BuildTaskfileSource() error = nil, want error for empty body and no run")
	}
}

func TestBuildTaskfileSourceAcceptsRawYAML(t *testing.T) {
	t.Parallel()

	source, err := BuildTaskfileSource(newTestCommand("cmd-raw", sampleTaskfileBody))
	if err != nil {
		t.Fatalf("BuildTaskfileSource() error = %v", err)
	}
	if source != strings.TrimSpace(sampleTaskfileBody) {
		t.Fatalf("source = %q, want raw body preserved", source)
	}
}

func TestBuildTaskfileSourceExtractsFencedYAML(t *testing.T) {
	t.Parallel()

	body := "```yaml\n" + sampleTaskfileBody + "```\n"

	source, err := BuildTaskfileSource(newTestCommand("cmd-fenced", body))
	if err != nil {
		t.Fatalf("BuildTaskfileSource() error = %v", err)
	}
	if source != strings.TrimSpace(sampleTaskfileBody) {
		t.Fatalf("source = %q, want fenced inner YAML", source)
	}
}

func TestBuildTaskfileSourceRejectsProseWithFence(t *testing.T) {
	t.Parallel()

	body := "My commands:\n\n```yaml\n" + sampleTaskfileBody + "```\n"

	if _, err := BuildTaskfileSource(newTestCommand("cmd-mixed", body)); err == nil {
		t.Fatal("BuildTaskfileSource() error = nil, want prose/fence mix error")
	}
}

func TestBuildTaskfileSourceLegacyRunWinsOverProseBody(t *testing.T) {
	t.Parallel()

	document := markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-prose-legacy", Type: markdown.CommandType, Graph: "release", Title: "Prose legacy"},
			Name:         "prose-legacy",
			Run:          "echo legacy",
		},
		Body: "Notes about this command.\n",
	}

	source, err := BuildTaskfileSource(document)
	if err != nil {
		t.Fatalf("BuildTaskfileSource() error = %v", err)
	}
	if !strings.Contains(source, `"echo legacy"`) {
		t.Fatalf("source = %q, want legacy synthesis from run frontmatter", source)
	}
}

func TestBuildTaskfileSourceRejectsProseWithoutFence(t *testing.T) {
	t.Parallel()

	if _, err := BuildTaskfileSource(newTestCommand("cmd-prose", "Just some notes about commands.\n")); err == nil {
		t.Fatal("BuildTaskfileSource() error = nil, want not-a-taskfile error")
	}
}

func TestSplitOutputSectionExcludesOutputFromExecution(t *testing.T) {
	t.Parallel()

	body := sampleTaskfileBody + "\n" + OutputSectionHeading + "\n\nprevious run output\nwith: weird yaml chars\n"

	source, err := BuildTaskfileSource(newTestCommand("cmd-output", body))
	if err != nil {
		t.Fatalf("BuildTaskfileSource() error = %v", err)
	}
	if !strings.Contains(source, "echo hello") || strings.Contains(source, "previous run output") {
		t.Fatalf("source must keep taskfile and exclude output section: %s", source)
	}

	_, outputPart, hasOutput := SplitOutputSection(body)
	if !hasOutput || !strings.Contains(outputPart, "previous run output") {
		t.Fatalf("output part = %q, hasOutput = %v", outputPart, hasOutput)
	}
}

func TestListTaskfileTasksReturnsTasksAndDescriptions(t *testing.T) {
	t.Parallel()

	root := createExecutionTestWorkspace(t)
	body := "version: '3'\n\ntasks:\n  build:\n    desc: Build binary\n    cmds:\n      - echo building\n  internal-step:\n    internal: true\n    cmds:\n      - echo hidden\n  zebra:\n    cmds:\n      - echo z\n"
	writeCommandDocument(t, root, "commands/list.md", newTestCommand("cmd-list", body))

	document, err := ResolveCommandDocument(root, "cmd-list")
	if err != nil {
		t.Fatalf("ResolveCommandDocument() error = %v", err)
	}

	tasks, err := ListTaskfileTasks(root, document)
	if err != nil {
		t.Fatalf("ListTaskfileTasks() error = %v", err)
	}

	names := make([]string, 0, len(tasks))
	for _, info := range tasks {
		names = append(names, info.Name)
	}
	if len(tasks) != 2 || strings.Join(names, ",") != "build,zebra" {
		t.Fatalf("tasks = %#v, want build and zebra sorted (internal filtered)", tasks)
	}
	if tasks[0].Desc != "Build binary" {
		t.Fatalf("desc = %q, want Build binary", tasks[0].Desc)
	}

	assertTempTaskfilesCleaned(t, root)
}

func TestListTaskfileTasksRejectsInvalidBody(t *testing.T) {
	t.Parallel()

	root := createExecutionTestWorkspace(t)
	writeCommandDocument(t, root, "commands/bad.md", newTestCommand("cmd-bad", "not a taskfile"))

	document, err := ResolveCommandDocument(root, "cmd-bad")
	if err != nil {
		t.Fatalf("ResolveCommandDocument() error = %v", err)
	}

	if _, err := ListTaskfileTasks(root, document); err == nil {
		t.Fatal("ListTaskfileTasks() error = nil, want parse error")
	}
}

func TestRunTaskfileTaskSuccessCapturesOutput(t *testing.T) {
	t.Parallel()

	root := createExecutionTestWorkspace(t)
	registry := NewRunRegistry()
	writeCommandDocument(t, root, "commands/hello.md", newTestCommand("cmd-hello", sampleTaskfileBody))

	document, err := ResolveCommandDocument(root, "cmd-hello")
	if err != nil {
		t.Fatalf("ResolveCommandDocument() error = %v", err)
	}

	started, err := registry.RunTaskfileTask(root, document, "", TaskRunOptions{})
	if err != nil {
		t.Fatalf("RunTaskfileTask() error = %v", err)
	}
	if started.Status != TaskRunStatusRunning {
		t.Fatalf("initial status = %q, want running", started.Status)
	}

	run := waitForTerminalRun(t, registry, started.ID)
	if run.Status != TaskRunStatusSuccess || run.ExitCode != 0 {
		t.Fatalf("run = %#v, want success with exit 0 (error: %s)", run, run.Error)
	}
	if !strings.Contains(run.Output, "hello") {
		t.Fatalf("output = %q, want hello captured", run.Output)
	}
	if run.TaskName != "default" || run.Duration <= 0 {
		t.Fatalf("run metadata = %#v", run)
	}

	assertTempTaskfilesCleaned(t, root)
}

// TestRunTaskfileTaskLiveOutputAcceptsPlainBuffer pins the LiveOutput contract:
// a caller may pass a writer that is not safe for concurrent use. A run's
// stdout and stderr are copied by separate goroutines, so a plain bytes.Buffer
// is written concurrently while the command runs.
func TestRunTaskfileTaskLiveOutputAcceptsPlainBuffer(t *testing.T) {
	t.Parallel()

	root := createExecutionTestWorkspace(t)
	registry := NewRunRegistry()
	// An external child writes both pipes at once, so the run's stdout and
	// stderr copy goroutines reach LiveOutput concurrently. A shell builtin
	// would not: the interpreter writes both streams from one goroutine.
	body := "version: '3'\n\ntasks:\n  noisy:\n    cmds:\n      - |\n        sh -c 'i=0; while [ $i -lt 200 ]; do echo out-$i; echo err-$i >&2; i=$((i+1)); done'\n"
	writeCommandDocument(t, root, "commands/noisy.md", newTestCommand("cmd-noisy", body))

	document, err := ResolveCommandDocument(root, "cmd-noisy")
	if err != nil {
		t.Fatalf("ResolveCommandDocument() error = %v", err)
	}

	var live bytes.Buffer
	started, err := registry.RunTaskfileTask(root, document, "noisy", TaskRunOptions{LiveOutput: &live})
	if err != nil {
		t.Fatalf("RunTaskfileTask() error = %v", err)
	}

	run := waitForTerminalRun(t, registry, started.ID)
	if run.Status != TaskRunStatusSuccess {
		t.Fatalf("status = %q, want success (error: %s)", run.Status, run.Error)
	}

	liveOutput := live.String()
	if !strings.Contains(liveOutput, "out-1") || !strings.Contains(liveOutput, "err-5") {
		t.Fatalf("LiveOutput = %q, want output from both streams", liveOutput)
	}
}

func TestRunTaskfileTaskReportsFailureAndExitCode(t *testing.T) {
	t.Parallel()

	root := createExecutionTestWorkspace(t)
	registry := NewRunRegistry()
	body := "version: '3'\n\ntasks:\n  fail:\n    cmds:\n      - echo before failure\n      - exit 3\n"
	writeCommandDocument(t, root, "commands/fail.md", newTestCommand("cmd-fail", body))

	document, err := ResolveCommandDocument(root, "cmd-fail")
	if err != nil {
		t.Fatalf("ResolveCommandDocument() error = %v", err)
	}

	started, err := registry.RunTaskfileTask(root, document, "fail", TaskRunOptions{})
	if err != nil {
		t.Fatalf("RunTaskfileTask() error = %v", err)
	}

	run := waitForTerminalRun(t, registry, started.ID)
	if run.Status != TaskRunStatusFailed {
		t.Fatalf("status = %q, want failed", run.Status)
	}
	if run.ExitCode != 3 {
		t.Fatalf("exit code = %d, want 3 (error: %s)", run.ExitCode, run.Error)
	}
	if !strings.Contains(run.Output, "before failure") {
		t.Fatalf("output = %q, want captured stdout before failure", run.Output)
	}
}

func TestRunTaskfileTaskUnknownTaskListsAvailable(t *testing.T) {
	t.Parallel()

	root := createExecutionTestWorkspace(t)
	registry := NewRunRegistry()
	body := "version: '3'\n\ntasks:\n  alpha:\n    cmds:\n      - echo a\n  beta:\n    cmds:\n      - echo b\n"
	writeCommandDocument(t, root, "commands/multi.md", newTestCommand("cmd-multi", body))

	document, err := ResolveCommandDocument(root, "cmd-multi")
	if err != nil {
		t.Fatalf("ResolveCommandDocument() error = %v", err)
	}

	started, err := registry.RunTaskfileTask(root, document, "missing", TaskRunOptions{})
	if err != nil {
		t.Fatalf("RunTaskfileTask() error = %v", err)
	}

	run := waitForTerminalRun(t, registry, started.ID)
	if run.Status != TaskRunStatusFailed || !strings.Contains(run.Error, "alpha") || !strings.Contains(run.Error, "beta") {
		t.Fatalf("run = %#v, want failure listing available tasks", run)
	}
}

func TestRunTaskfileTaskNoDefaultListsAvailable(t *testing.T) {
	t.Parallel()

	root := createExecutionTestWorkspace(t)
	registry := NewRunRegistry()
	body := "version: '3'\n\ntasks:\n  only:\n    cmds:\n      - echo only\n"
	writeCommandDocument(t, root, "commands/nodefault.md", newTestCommand("cmd-nodefault", body))

	document, err := ResolveCommandDocument(root, "cmd-nodefault")
	if err != nil {
		t.Fatalf("ResolveCommandDocument() error = %v", err)
	}

	started, err := registry.RunTaskfileTask(root, document, "", TaskRunOptions{})
	if err != nil {
		t.Fatalf("RunTaskfileTask() error = %v", err)
	}

	run := waitForTerminalRun(t, registry, started.ID)
	if run.Status != TaskRunStatusFailed || !strings.Contains(run.Error, "no default task") {
		t.Fatalf("run = %#v, want no-default failure listing tasks", run)
	}
}

func TestRunTaskfileTaskTimesOutPerWorkspaceConfig(t *testing.T) {
	t.Parallel()

	root := createExecutionTestWorkspace(t)
	registry := NewRunRegistry()
	body := "version: '3'\n\ntasks:\n  slow:\n    cmds:\n      - sleep 5\n"
	writeCommandDocument(t, root, "commands/slow.md", newTestCommand("cmd-slow", body))

	document, err := ResolveCommandDocument(root, "cmd-slow")
	if err != nil {
		t.Fatalf("ResolveCommandDocument() error = %v", err)
	}

	started, err := registry.RunTaskfileTask(root, document, "slow", TaskRunOptions{Timeout: 200 * time.Millisecond})
	if err != nil {
		t.Fatalf("RunTaskfileTask() error = %v", err)
	}

	run := waitForTerminalRun(t, registry, started.ID)
	if run.Status != TaskRunStatusTimeout {
		t.Fatalf("status = %q, want timeout", run.Status)
	}
}

func TestCancelRunTerminatesTaskWithCancelledStatus(t *testing.T) {
	t.Parallel()

	root := createExecutionTestWorkspace(t)
	registry := NewRunRegistry()
	body := "version: '3'\n\ntasks:\n  slow:\n    cmds:\n      - sleep 5\n"
	writeCommandDocument(t, root, "commands/cancel.md", newTestCommand("cmd-cancel", body))

	document, err := ResolveCommandDocument(root, "cmd-cancel")
	if err != nil {
		t.Fatalf("ResolveCommandDocument() error = %v", err)
	}

	started, err := registry.RunTaskfileTask(root, document, "slow", TaskRunOptions{})
	if err != nil {
		t.Fatalf("RunTaskfileTask() error = %v", err)
	}

	run, ok := registry.CancelRun(started.ID)
	if !ok {
		t.Fatalf("CancelRun() ok = false, want true")
	}
	if run.Status != TaskRunStatusCancelled {
		t.Fatalf("status = %q, want cancelled (error: %s)", run.Status, run.Error)
	}
	if run.Error != "task cancelled" {
		t.Fatalf("error = %q, want task cancelled", run.Error)
	}
	if run.FinishedAt.IsZero() {
		t.Fatalf("FinishedAt not set on cancelled run")
	}

	// Terminal runs cannot be cancelled again.
	if _, ok := registry.CancelRun(started.ID); ok {
		t.Fatalf("CancelRun() on terminal run ok = true, want false")
	}
	assertTempTaskfilesCleaned(t, root)
}

func TestCancelRunUnknownRunIsNoOp(t *testing.T) {
	t.Parallel()

	registry := NewRunRegistry()
	if _, ok := registry.CancelRun("run-does-not-exist"); ok {
		t.Fatalf("CancelRun() on unknown run ok = true, want false")
	}
}

func TestActiveRunForCommandTracksRunningTask(t *testing.T) {
	t.Parallel()

	root := createExecutionTestWorkspace(t)
	registry := NewRunRegistry()
	body := "version: '3'\n\ntasks:\n  slow:\n    cmds:\n      - sleep 5\n"
	writeCommandDocument(t, root, "commands/active.md", newTestCommand("cmd-active", body))

	document, err := ResolveCommandDocument(root, "cmd-active")
	if err != nil {
		t.Fatalf("ResolveCommandDocument() error = %v", err)
	}

	started, err := registry.RunTaskfileTask(root, document, "slow", TaskRunOptions{})
	if err != nil {
		t.Fatalf("RunTaskfileTask() error = %v", err)
	}

	active, ok := registry.ActiveRunForCommand("cmd-active")
	if !ok || active.ID != started.ID {
		t.Fatalf("ActiveRunForCommand() = %#v, %v; want running run %s", active, ok, started.ID)
	}
	if _, ok := registry.ActiveRunForCommand("cmd-other"); ok {
		t.Fatalf("ActiveRunForCommand() for unrelated command ok = true, want false")
	}

	registry.CancelRun(started.ID)
	waitForTerminalRun(t, registry, started.ID)
	if _, ok := registry.ActiveRunForCommand("cmd-active"); ok {
		t.Fatalf("ActiveRunForCommand() after terminal run ok = true, want false")
	}
}

func TestRunRegistryPrunesOldTerminalRuns(t *testing.T) {
	t.Parallel()

	registry := NewRunRegistry()
	var newest string
	for index := 0; index < maxTerminalRunsRetained+8; index++ {
		record, id := registry.start("cmd-retention", "default", 0)
		registry.finish(record, TaskRunStatusSuccess, 0, nil, TaskRunOptions{})
		newest = id
	}

	registry.mu.Lock()
	retained := len(registry.runs)
	registry.mu.Unlock()
	if retained != maxTerminalRunsRetained {
		t.Fatalf("retained runs = %d, want %d", retained, maxTerminalRunsRetained)
	}
	if _, ok := registry.Snapshot(newest); !ok {
		t.Fatalf("newest terminal run %s was pruned", newest)
	}
}

func TestCappedBufferKeepsOnlyTailWithBoundedStorage(t *testing.T) {
	t.Parallel()

	buffer := &cappedBuffer{limit: 1024}
	if _, err := buffer.Write(bytes.Repeat([]byte("a"), 1100)); err != nil {
		t.Fatalf("Write() error = %v", err)
	}
	if _, err := buffer.Write([]byte("TAIL")); err != nil {
		t.Fatalf("Write() error = %v", err)
	}
	want := strings.Repeat("a", 1020) + "TAIL"
	if got := buffer.String(); got != want {
		t.Fatalf("String() = %q, want the last 1024 bytes", got)
	}
	if cap(buffer.buf) > buffer.limit {
		t.Fatalf("cap(buffer.buf) = %d, want <= %d", cap(buffer.buf), buffer.limit)
	}

	big := bytes.Repeat([]byte("Z"), 1<<20)
	if _, err := buffer.Write(big); err != nil {
		t.Fatalf("Write(big) error = %v", err)
	}
	if cap(buffer.buf) > buffer.limit {
		t.Fatalf("cap(buffer.buf) after big write = %d, want <= %d", cap(buffer.buf), buffer.limit)
	}
	if got := buffer.String(); got != strings.Repeat("Z", buffer.limit) {
		t.Fatal("String() after big write did not keep the bounded tail")
	}

	small := &cappedBuffer{limit: 10}
	for _, chunk := range []string{"abc", "def", "ghij", "k"} {
		if _, err := small.Write([]byte(chunk)); err != nil {
			t.Fatalf("Write(%q) error = %v", chunk, err)
		}
	}
	if got := small.String(); got != "bcdefghijk" {
		t.Fatalf("String() after wraparound = %q, want bcdefghijk", got)
	}
}

func TestRunRegistryTerminalRunReleasesBufferAndCancels(t *testing.T) {
	t.Parallel()

	registry := NewRunRegistry()
	record, runID := registry.start("cmd-release", "default", 0)
	runCtx := record.ctx

	if _, err := record.buf.Write([]byte("captured output")); err != nil {
		t.Fatalf("Write() error = %v", err)
	}
	registry.finish(record, TaskRunStatusSuccess, 0, nil, TaskRunOptions{})

	if record.buf != nil {
		t.Fatal("terminal run kept its capped buffer; want it released after the snapshot")
	}
	if runCtx == nil || runCtx.Err() == nil {
		t.Fatal("terminal run context was not cancelled")
	}
	snapshot, ok := registry.Snapshot(runID)
	if !ok || snapshot.Output != "captured output" {
		t.Fatalf("Snapshot() = %#v, %v; want captured output", snapshot, ok)
	}
}

func TestRunTaskfileTaskInvokesOnComplete(t *testing.T) {
	t.Parallel()

	root := createExecutionTestWorkspace(t)
	registry := NewRunRegistry()
	writeCommandDocument(t, root, "commands/notify.md", newTestCommand("cmd-notify", sampleTaskfileBody))

	document, err := ResolveCommandDocument(root, "cmd-notify")
	if err != nil {
		t.Fatalf("ResolveCommandDocument() error = %v", err)
	}

	completed := make(chan TaskRun, 1)
	_, err = registry.RunTaskfileTask(root, document, "default", TaskRunOptions{
		OnComplete: func(run TaskRun) { completed <- run },
	})
	if err != nil {
		t.Fatalf("RunTaskfileTask() error = %v", err)
	}

	select {
	case run := <-completed:
		if run.Status != TaskRunStatusSuccess {
			t.Fatalf("OnComplete run status = %q, want success", run.Status)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("OnComplete was not invoked")
	}
}

func TestWriteOutputSectionReplacesPreviousOutput(t *testing.T) {
	t.Parallel()

	body := sampleTaskfileBody + "\n" + OutputSectionHeading + "\n\nold output\n"
	updated := WriteOutputSection(body, "new output")

	if !strings.Contains(updated, "new output") || strings.Contains(updated, "old output") {
		t.Fatalf("updated body = %q, want old output replaced", updated)
	}
	if !strings.Contains(updated, sampleTaskfileBody) {
		t.Fatalf("updated body = %q, want taskfile part preserved", updated)
	}
}

func TestWriteOutputSectionAppendsWhenMissing(t *testing.T) {
	t.Parallel()

	updated := WriteOutputSection(sampleTaskfileBody, "first output")

	if !strings.Contains(updated, OutputSectionHeading) || !strings.Contains(updated, "first output") {
		t.Fatalf("updated body = %q, want appended Output section", updated)
	}
	source, err := BuildTaskfileSource(markdown.CommandDocument{
		Metadata: markdown.CommandMetadata{
			CommonFields: markdown.CommonFields{ID: "cmd-roundtrip", Type: markdown.CommandType, Graph: "commands", Title: "Roundtrip"},
			Name:         "roundtrip",
		},
		Body: updated,
	})
	if err != nil {
		t.Fatalf("BuildTaskfileSource() after output write error = %v", err)
	}
	if !strings.Contains(source, "echo hello") {
		t.Fatalf("source after output write = %q, want taskfile intact", source)
	}
}

func TestWriteOutputSectionCapsPersistedOutput(t *testing.T) {
	t.Parallel()

	huge := strings.Repeat("x", PersistedOutputLimit+4096)
	updated := WriteOutputSection(sampleTaskfileBody, huge)

	outputIndex := strings.Index(updated, OutputSectionHeading)
	output := updated[outputIndex:]
	if len(output) > PersistedOutputLimit+len(OutputSectionHeading)+64 {
		t.Fatalf("persisted output section too large: %d bytes", len(output))
	}
	if strings.Count(updated, OutputSectionHeading) != 1 {
		t.Fatalf("updated body must contain exactly one Output heading")
	}
}

func TestRegistrySnapshotIsConcurrencySafe(t *testing.T) {
	t.Parallel()

	registry := NewRunRegistry()
	record, id := registry.start("cmd-concurrent", "default", 1024)

	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 200; i++ {
			record.buf.Write([]byte("line\n"))
			registry.Snapshot(id)
		}
	}()

	for i := 0; i < 200; i++ {
		registry.Snapshot(id)
	}
	<-done
	registry.finish(record, TaskRunStatusSuccess, 0, nil, TaskRunOptions{})

	snapshot, ok := registry.Snapshot(id)
	if !ok || snapshot.Status != TaskRunStatusSuccess {
		t.Fatalf("snapshot = %#v, ok = %v", snapshot, ok)
	}
	if !strings.Contains(snapshot.Output, "line") {
		t.Fatalf("output = %q, want captured lines", snapshot.Output)
	}
}
