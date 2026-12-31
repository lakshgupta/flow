// Taskfile execution: command nodes whose body is a taskfile.dev Taskfile are
// executed with the embedded go-task engine (github.com/go-task/task/v3).
// Legacy command nodes (frontmatter run:/env:, no Taskfile body) synthesize a
// one-task Taskfile so every command flows through the same engine.
package execution

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/go-task/task/v3"
	taskErrors "github.com/go-task/task/v3/errors"
	"github.com/lex/flow/internal/config"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/workspace"
)

// OutputSectionHeading is the reserved Markdown delimiter that separates the
// Taskfile YAML from the persisted run output in a command-node body. A line
// whose trimmed content equals this heading starts the Output section; the
// section never affects execution.
const OutputSectionHeading = "## Output"

// DefaultRunOutputLimit caps the in-memory captured output per run.
const DefaultRunOutputLimit = 256 * 1024

// PersistedOutputLimit caps the tail of output written into the node body.
const PersistedOutputLimit = 64 * 1024

// maxTerminalRunsRetained bounds the finished runs kept for status polling and
// late SSE connections. Each record retains up to DefaultRunOutputLimit of
// output (256 KiB), so an unbounded registry would grow with every run for the
// lifetime of the long-running GUI server.
const maxTerminalRunsRetained = 32

// TaskRunStatus is the lifecycle state of one command-node task run.
type TaskRunStatus string

// Supported task run statuses.
const (
	TaskRunStatusRunning   TaskRunStatus = "running"
	TaskRunStatusSuccess   TaskRunStatus = "success"
	TaskRunStatusFailed    TaskRunStatus = "failed"
	TaskRunStatusTimeout   TaskRunStatus = "timeout"
	TaskRunStatusCancelled TaskRunStatus = "cancelled"
)

// TaskRun is a snapshot of one command-node task run.
type TaskRun struct {
	ID         string
	CommandID  string
	TaskName   string
	Status     TaskRunStatus
	ExitCode   int
	Error      string
	Output     string
	StartedAt  time.Time
	FinishedAt time.Time
	Duration   time.Duration
}

// TaskInfo describes one runnable task inside a command node's Taskfile.
type TaskInfo struct {
	Name string `json:"name"`
	Desc string `json:"desc"`
}

// TaskRunOptions tunes a single task run.
type TaskRunOptions struct {
	// Timeout bounds the run; <= 0 means DefaultCommandTimeout.
	Timeout time.Duration
	// OutputLimit caps the in-memory captured output tail.
	OutputLimit int
	// LiveOutput, when non-nil, additionally receives the captured
	// stdout/stderr as the run progresses (used by the CLI). Writes are
	// serialized by the run, so any writer is accepted, including one that is
	// not safe for concurrent use such as a plain bytes.Buffer.
	LiveOutput io.Writer
	// OnComplete, when non-nil, runs after the run reaches a terminal state
	// with the final snapshot (used by transports to persist the Output
	// section through the normal Markdown-first mutation path).
	OnComplete func(run TaskRun)
}

// RunRegistry tracks command-node task runs for the lifetime of the process.
type RunRegistry struct {
	mu     sync.Mutex
	nextID int
	runs   map[string]*taskRunRecord
	// subscribers are notified after every registry mutation of a run
	// (output appended, status change). They back the SSE run stream.
	subscribers []chan string
	// activeRuns counts run goroutines that have not fully finished yet,
	// including their OnComplete persistence hook. WaitForIdle joins them.
	activeRuns sync.WaitGroup
}

type taskRunRecord struct {
	run   TaskRun
	buf   *cappedBuffer
	limit int
	// ctx is the run's cancelable context; cancel aborts it. Set in start
	// when the run is created; ctx is nil and cancel is nil once the run is
	// terminal.
	ctx    context.Context
	cancel context.CancelFunc
}

// NewRunRegistry creates an empty run registry.
func NewRunRegistry() *RunRegistry {
	return &RunRegistry{runs: map[string]*taskRunRecord{}}
}

// Subscribe registers a run-change notification channel. It receives the run
// id after every mutation of any run (output chunk, status transition);
// notifications are best-effort signals only — the channel is buffered and a
// full channel drops the signal, since the subscriber re-snapshots run state
// from the registry anyway.
// WaitForIdle blocks until every task run started through this registry has
// fully finished — including its OnComplete persistence hook and the derived
// index rebuild that hook triggers. Tests use it to join the background writer
// before tearing down the workspace the run writes into. It must not be called
// concurrently with starting new runs (a WaitGroup cannot be Add-ed while it is
// being waited on).
func (registry *RunRegistry) WaitForIdle() {
	registry.activeRuns.Wait()
}

func (registry *RunRegistry) Subscribe() <-chan string {
	channel := make(chan string, 32)
	registry.mu.Lock()
	defer registry.mu.Unlock()
	registry.subscribers = append(registry.subscribers, channel)
	return channel
}

// Unsubscribe removes a previously registered notification channel.
func (registry *RunRegistry) Unsubscribe(channel <-chan string) {
	registry.mu.Lock()
	defer registry.mu.Unlock()
	for index, existing := range registry.subscribers {
		if existing == channel {
			copy(registry.subscribers[index:], registry.subscribers[index+1:])
			registry.subscribers[len(registry.subscribers)-1] = nil
			registry.subscribers = registry.subscribers[:len(registry.subscribers)-1]
			return
		}
	}
}

// notify signals every subscriber that a run changed. It takes the registry
// mutex so a stream disconnecting (Unsubscribe) cannot race the iteration;
// non-blocking sends keep the executor goroutine unaffected by slow consumers.
func (registry *RunRegistry) notify(runID string) {
	registry.mu.Lock()
	defer registry.mu.Unlock()
	for _, channel := range registry.subscribers {
		select {
		case channel <- runID:
		default:
		}
	}
}

func (registry *RunRegistry) start(commandID, taskName string, outputLimit int) (*taskRunRecord, string) {
	if outputLimit <= 0 {
		outputLimit = DefaultRunOutputLimit
	}
	registry.mu.Lock()
	registry.nextID++
	id := fmt.Sprintf("run-%d", registry.nextID)
	ctx, cancel := context.WithCancel(context.Background())
	record := &taskRunRecord{
		run: TaskRun{
			ID:        id,
			CommandID: commandID,
			TaskName:  taskName,
			Status:    TaskRunStatusRunning,
		},
		buf:    &cappedBuffer{limit: outputLimit},
		limit:  outputLimit,
		ctx:    ctx,
		cancel: cancel,
	}
	registry.runs[id] = record
	registry.mu.Unlock()
	// Notify after releasing the lock: notify takes it to read the subscriber
	// list safely.
	registry.notify(id)
	return record, id
}

// finish transitions a run to its terminal state and then runs the run's
// OnComplete callback (output persistence). The terminal state is committed to
// the registry before OnComplete so the callback can observe it, but
// subscribers are notified only afterwards, so a client that sees a terminal
// snapshot can rely on the output already having been persisted.
func (registry *RunRegistry) finish(record *taskRunRecord, status TaskRunStatus, exitCode int, runErr error, options TaskRunOptions) {
	registry.mu.Lock()
	now := time.Now()
	record.run.FinishedAt = now
	record.run.Duration = now.Sub(record.run.StartedAt)
	record.run.Status = status
	record.run.ExitCode = exitCode
	if record.buf != nil {
		record.run.Output = record.buf.String()
	}
	if runErr != nil {
		record.run.Error = runErr.Error()
	}
	cancel := record.cancel
	record.buf = nil
	record.ctx = nil
	record.cancel = nil
	terminal := record.run
	registry.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if options.OnComplete != nil {
		options.OnComplete(terminal)
	}

	registry.notify(terminal.ID)

	registry.mu.Lock()
	registry.pruneTerminalRunsLocked()
	registry.mu.Unlock()
}

// pruneTerminalRunsLocked drops the oldest finished runs beyond
// maxTerminalRunsRetained. Running runs and their output are never touched.
// Callers must hold registry.mu.
func (registry *RunRegistry) pruneTerminalRunsLocked() {
	terminal := make([]*taskRunRecord, 0, len(registry.runs))
	for _, record := range registry.runs {
		if record.run.Status != TaskRunStatusRunning {
			terminal = append(terminal, record)
		}
	}
	if len(terminal) <= maxTerminalRunsRetained {
		return
	}
	sort.Slice(terminal, func(left, right int) bool {
		return terminal[left].run.FinishedAt.Before(terminal[right].run.FinishedAt)
	})
	for _, record := range terminal[:len(terminal)-maxTerminalRunsRetained] {
		delete(registry.runs, record.run.ID)
	}
}

// snapshot returns the record's current state. The caller must hold registry.mu.
func (record *taskRunRecord) snapshot() TaskRun {
	snapshot := record.run
	if record.buf != nil {
		snapshot.Output = record.buf.String()
	}
	return snapshot
}

// Snapshot returns the current state of a run by id.
func (registry *RunRegistry) Snapshot(runID string) (TaskRun, bool) {
	registry.mu.Lock()
	defer registry.mu.Unlock()
	record, ok := registry.runs[runID]
	if !ok {
		return TaskRun{}, false
	}
	return record.snapshot(), true
}

// ActiveRunForCommand returns the currently running run of a command node, if
// any. The single-active-run guarantee is enforced by callers: the HTTP run
// endpoint refuses to start a second run while this returns a run.
func (registry *RunRegistry) ActiveRunForCommand(commandID string) (TaskRun, bool) {
	registry.mu.Lock()
	defer registry.mu.Unlock()
	var latestID string
	for id, record := range registry.runs {
		if record.run.CommandID != commandID || record.run.Status != TaskRunStatusRunning {
			continue
		}
		if latestID == "" || id > latestID {
			latestID = id
		}
	}
	if latestID == "" {
		return TaskRun{}, false
	}
	return registry.runs[latestID].snapshot(), true
}

// CancelRun aborts a running task: it cancels the run's context (the executor
// goroutine observes the cancellation, marks the run cancelled, and releases
// resources) and returns the resulting snapshot. Cancelling an unknown or
// already-terminal run is a no-op reported by the returned bool.
func (registry *RunRegistry) CancelRun(runID string) (TaskRun, bool) {
	registry.mu.Lock()
	record, ok := registry.runs[runID]
	if !ok || record.run.Status != TaskRunStatusRunning {
		registry.mu.Unlock()
		return TaskRun{}, false
	}
	cancel := record.cancel
	registry.mu.Unlock()

	if cancel != nil {
		cancel()
	}

	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		snapshot, ok := registry.Snapshot(runID)
		if !ok {
			return TaskRun{}, false
		}
		if snapshot.Status != TaskRunStatusRunning {
			return snapshot, true
		}
		time.Sleep(10 * time.Millisecond)
	}
	snapshot, _ := registry.Snapshot(runID)
	return snapshot, true
}

// LatestTerminalRunForCommand returns the most recently finished run of a
// command node, regardless of completion order. Concurrent runs of the same
// node finish in unpredictable order; only the last terminal run may rewrite
// the persisted Output section.
func (registry *RunRegistry) LatestTerminalRunForCommand(commandID string) (TaskRun, bool) {
	registry.mu.Lock()
	defer registry.mu.Unlock()

	var latest *taskRunRecord
	for _, record := range registry.runs {
		if record.run.CommandID != commandID || record.run.Status == TaskRunStatusRunning {
			continue
		}
		if latest == nil || record.run.FinishedAt.After(latest.run.FinishedAt) {
			latest = record
		}
	}
	if latest == nil {
		return TaskRun{}, false
	}
	return latest.snapshot(), true
}

// synchronizedWriter serializes writes to a caller-supplied writer. A run's
// stdout and stderr are copied by separate goroutines, so LiveOutput receives
// concurrent writes even though the command writes to one stream at a time;
// serializing them here lets a caller pass any io.Writer, including one that is
// not safe for concurrent use, and keeps each write whole.
type synchronizedWriter struct {
	mu    sync.Mutex
	inner io.Writer
}

func (writer *synchronizedWriter) Write(p []byte) (int, error) {
	writer.mu.Lock()
	defer writer.mu.Unlock()
	return writer.inner.Write(p)
}

// notifyingWriter wraps an io.Writer and notifies registry subscribers after
// each successful write, driving the SSE run stream without polling.
type notifyingWriter struct {
	inner    io.Writer
	registry *RunRegistry
	runID    string
}

func (writer *notifyingWriter) Write(p []byte) (int, error) {
	n, err := writer.inner.Write(p)
	if n > 0 {
		writer.registry.notify(writer.runID)
	}
	return n, err
}

// cappedBuffer is a concurrency-safe writer that keeps the output tail up to
// limit bytes. It stores the tail in a ring so a large output chunk never
// leaves an oversized backing array attached to the run.
type cappedBuffer struct {
	mu    sync.Mutex
	buf   []byte
	start int
	size  int
	limit int
}

func (buffer *cappedBuffer) Write(p []byte) (int, error) {
	buffer.mu.Lock()
	defer buffer.mu.Unlock()

	limit := buffer.limit
	if limit <= 0 || len(p) == 0 {
		return len(p), nil
	}

	if len(p) >= limit {
		buffer.buf = make([]byte, limit)
		copy(buffer.buf, p[len(p)-limit:])
		buffer.start = 0
		buffer.size = limit
		return len(p), nil
	}

	needed := buffer.size + len(p)
	if needed > limit {
		needed = limit
	}
	if len(buffer.buf) < needed {
		newCapacity := len(buffer.buf) * 2
		if newCapacity < needed {
			newCapacity = needed
		}
		if newCapacity < 4096 {
			newCapacity = 4096
		}
		if newCapacity > limit {
			newCapacity = limit
		}
		grown := make([]byte, newCapacity)
		if buffer.size > 0 {
			first := min(buffer.size, len(buffer.buf)-buffer.start)
			copy(grown, buffer.buf[buffer.start:buffer.start+first])
			if first < buffer.size {
				copy(grown[first:], buffer.buf[:buffer.size-first])
			}
		}
		buffer.buf = grown
		buffer.start = 0
	}

	capacity := len(buffer.buf)
	if buffer.size+len(p) > capacity {
		overflow := buffer.size + len(p) - capacity
		buffer.start = (buffer.start + overflow) % capacity
		buffer.size -= overflow
	}

	writeAt := (buffer.start + buffer.size) % capacity
	first := min(len(p), capacity-writeAt)
	copy(buffer.buf[writeAt:], p[:first])
	if first < len(p) {
		copy(buffer.buf, p[first:])
	}
	buffer.size += len(p)
	return len(p), nil
}

func (buffer *cappedBuffer) String() string {
	buffer.mu.Lock()
	defer buffer.mu.Unlock()

	if buffer.size == 0 {
		return ""
	}
	out := make([]byte, buffer.size)
	first := min(buffer.size, len(buffer.buf)-buffer.start)
	copy(out, buffer.buf[buffer.start:buffer.start+first])
	if first < buffer.size {
		copy(out[first:], buffer.buf[:buffer.size-first])
	}
	return string(out)
}

// SplitOutputSection splits a command-node body at the reserved
// OutputSectionHeading. The taskfile part is everything before the heading;
// the output part (heading excluded) is the persisted run output.
func SplitOutputSection(body string) (taskfilePart string, outputPart string, hasOutput bool) {
	for _, line := range strings.SplitAfter(body, "\n") {
		if strings.TrimSpace(line) == OutputSectionHeading {
			index := strings.Index(body, line)
			return strings.TrimSuffix(body[:index], "\n"), body[index+len(line):], true
		}
	}
	return body, "", false
}

var fencePattern = regexp.MustCompile("(?m)^```[a-zA-Z0-9_-]*[ \\t]*$")

// ExtractTaskfileYAML resolves the Taskfile YAML from the taskfile part of a
// command-node body. Raw YAML must start (after comments/blank lines) with a
// version declaration; alternatively the body may contain a single fenced
// block whose inner YAML is used.
func ExtractTaskfileYAML(taskfilePart string) (string, error) {
	trimmed := strings.TrimSpace(taskfilePart)
	if trimmed == "" {
		return "", nil
	}

	if fencePattern.MatchString(trimmed) {
		lines := strings.Split(trimmed, "\n")
		var inner []string
		opened := false
		closed := false
		for _, line := range lines {
			switch {
			case !opened && fencePattern.MatchString(line):
				opened = true
			case opened && !closed && fencePattern.MatchString(line):
				closed = true
			case opened && !closed:
				inner = append(inner, line)
			case closed && strings.TrimSpace(line) != "":
				return "", fmt.Errorf("command node body must contain exactly one yaml fenced block")
			case !opened && strings.TrimSpace(line) != "":
				return "", fmt.Errorf("command node body mixes prose and a yaml fenced block; remove the prose or fence the whole Taskfile")
			}
		}
		if !closed {
			return "", fmt.Errorf("command node body has an unterminated yaml fenced block")
		}
		return strings.TrimSpace(strings.Join(inner, "\n")), nil
	}

	for _, line := range strings.Split(trimmed, "\n") {
		content := strings.TrimSpace(line)
		if content == "" || strings.HasPrefix(content, "#") {
			continue
		}
		if !strings.HasPrefix(content, "version:") {
			return "", fmt.Errorf("command node body must be a Taskfile starting with version: '3' or a single yaml fenced block")
		}
		break
	}
	return trimmed, nil
}

// BuildTaskfileSource builds the Taskfile YAML source for a command node:
// the Output section is stripped, the remaining body is resolved to YAML, and
// legacy nodes (no Taskfile body) synthesize a default task from frontmatter
// run:/env:.
func BuildTaskfileSource(document markdown.CommandDocument) (string, error) {
	taskfilePart, _, _ := SplitOutputSection(document.Body)
	source, err := ExtractTaskfileYAML(taskfilePart)
	if err != nil {
		if strings.TrimSpace(document.Metadata.Run) == "" {
			return "", err
		}
		// Legacy node: a non-empty run frontmatter wins over a body that is
		// not a Taskfile (prose notes describing the command, for example).
		source = ""
	}

	if strings.TrimSpace(source) == "" {
		if strings.TrimSpace(document.Metadata.Run) == "" {
			return "", fmt.Errorf("command node has neither a Taskfile body nor a run frontmatter field")
		}
		source = synthesizeLegacyTaskfile(document.Metadata.Run, document.Metadata.Env)
	}
	return source, nil
}

func synthesizeLegacyTaskfile(run string, env map[string]string) string {
	var builder strings.Builder
	builder.WriteString("version: '3'\n\n")
	if len(env) > 0 {
		builder.WriteString("env:\n")
		keys := make([]string, 0, len(env))
		for key := range env {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			builder.WriteString(fmt.Sprintf("  %s: %q\n", key, env[key]))
		}
		builder.WriteString("\n")
	}
	builder.WriteString("tasks:\n  default:\n    cmds:\n")
	for _, line := range strings.Split(strings.ReplaceAll(run, "\r\n", "\n"), "\n") {
		builder.WriteString(fmt.Sprintf("      - %q\n", line))
	}
	return builder.String()
}

// ResolveCommandDocument resolves a command selector (document id or short
// name) to its parsed command document.
func ResolveCommandDocument(root workspace.Root, selector string) (markdown.CommandDocument, error) {
	trimmedSelector := strings.TrimSpace(selector)
	if trimmedSelector == "" {
		return markdown.CommandDocument{}, fmt.Errorf("command selector must not be empty")
	}

	documents, err := workspace.LoadDocuments(root.FlowPath)
	if err != nil {
		return markdown.CommandDocument{}, err
	}

	if err := markdown.ValidateWorkspaceDocuments(documents); err != nil {
		return markdown.CommandDocument{}, fmt.Errorf("validate workspace commands: %w", err)
	}

	byID := map[string]markdown.CommandDocument{}
	byName := map[string]markdown.CommandDocument{}
	for _, item := range documents {
		commandDocument, ok := item.Document.(markdown.CommandDocument)
		if !ok {
			continue
		}
		byID[commandDocument.Metadata.ID] = commandDocument
		byName[commandDocument.Metadata.Name] = commandDocument
	}

	if document, ok := byID[trimmedSelector]; ok {
		return document, nil
	}
	if document, ok := byName[trimmedSelector]; ok {
		return document, nil
	}
	return markdown.CommandDocument{}, fmt.Errorf("command %q not found", trimmedSelector)
}

// effectiveCommandTimeout resolves the per-workspace command timeout from
// the workspace config, falling back to config.DefaultCommandTimeout.
func effectiveCommandTimeout(root workspace.Root) time.Duration {
	workspaceConfig, err := workspace.WorkspaceConfig(root)
	if err != nil {
		return config.DefaultCommandTimeout
	}
	return workspaceConfig.EffectiveCommandTimeout()
}

// noStdin is the stdin every task run gets: an immediate EOF with no state of
// its own. A stateful reader cannot be used here because go-task copies the
// executor's stdin on a goroutine per command and does not join that copy
// before starting the next command, so a reader that records its position (a
// *strings.Reader writes its cursor in WriteTo) has two writers as soon as a
// task has more than one command — a data race the detector reports between
// overlapping runs.
type noStdin struct{}

func (noStdin) Read([]byte) (int, error) { return 0, io.EOF }

func taskfileExecutor(root workspace.Root, taskfilePath string, stdout, stderr io.Writer) *task.Executor {
	return task.NewExecutor(
		task.WithDir(root.WorkspacePath),
		task.WithEntrypoint(taskfilePath),
		task.WithStdout(stdout),
		task.WithStderr(stderr),
		task.WithStdin(noStdin{}),
		task.WithVersionCheck(false),
		task.WithOffline(true),
	)
}

func writeTempTaskfile(root workspace.Root, source string) (string, error) {
	tempDir := taskfileTempDir(root)
	if err := os.MkdirAll(tempDir, 0o755); err != nil {
		return "", fmt.Errorf("create taskfile temp dir: %w", err)
	}

	// A run killed between writing its Taskfile and removing it leaves an
	// orphan behind, so every write also reclaims the ones no live process can
	// still own. This is the path a long-lived GUI or desktop process takes on
	// its first command, so the sweep does not depend on a cold start.
	sweepStaleTaskfiles(tempDir)

	// The pid in the name is what lets a later sweep distinguish an orphan from
	// a Taskfile another process is still executing.
	file, err := os.CreateTemp(tempDir, fmt.Sprintf("%s%d-*.yml", taskfilePrefix, os.Getpid()))
	if err != nil {
		return "", fmt.Errorf("create temp taskfile: %w", err)
	}
	if _, err := file.WriteString(source); err != nil {
		file.Close()
		os.Remove(file.Name())
		return "", fmt.Errorf("write temp taskfile: %w", err)
	}
	if err := file.Close(); err != nil {
		os.Remove(file.Name())
		return "", fmt.Errorf("close temp taskfile: %w", err)
	}
	return file.Name(), nil
}

// ListTaskfileTasks parses a command node's Taskfile and returns its runnable
// tasks (internal tasks excluded).
func ListTaskfileTasks(root workspace.Root, document markdown.CommandDocument) ([]TaskInfo, error) {
	source, err := BuildTaskfileSource(document)
	if err != nil {
		return nil, err
	}

	taskfilePath, err := writeTempTaskfile(root, source)
	if err != nil {
		return nil, err
	}
	defer os.Remove(taskfilePath)

	executor := taskfileExecutor(root, taskfilePath, io.Discard, io.Discard)
	if err := executor.Setup(); err != nil {
		return nil, fmt.Errorf("parse taskfile: %w", err)
	}

	tasks, err := executor.GetTaskList(task.FilterOutInternal)
	if err != nil {
		return nil, fmt.Errorf("list taskfile tasks: %w", err)
	}

	infos := make([]TaskInfo, 0, len(tasks))
	for _, item := range tasks {
		infos = append(infos, TaskInfo{Name: item.Task, Desc: item.Desc})
	}
	sort.Slice(infos, func(i, j int) bool { return infos[i].Name < infos[j].Name })
	return infos, nil
}

// findTaskfileTask resolves the task to run: an empty name selects the
// default task; otherwise the name must match exactly.
func findTaskfileTask(executor *task.Executor, taskName string) (string, error) {
	tasks, err := executor.GetTaskList()
	if err != nil {
		return "", fmt.Errorf("list taskfile tasks: %w", err)
	}
	available := make([]string, 0, len(tasks))
	for _, item := range tasks {
		available = append(available, item.Task)
	}
	sort.Strings(available)

	selector := strings.TrimSpace(taskName)
	if selector == "" {
		for _, name := range available {
			if name == "default" {
				return name, nil
			}
		}
		return "", fmt.Errorf("command node has no default task; available tasks: %s", strings.Join(available, ", "))
	}

	for _, name := range available {
		if name == selector {
			return name, nil
		}
	}
	return "", fmt.Errorf("task %q not found in command node; available tasks: %s", selector, strings.Join(available, ", "))
}

func exitCodeFromError(runErr error) int {
	var taskRunError *taskErrors.TaskRunError
	if errors.As(runErr, &taskRunError) {
		return taskRunError.TaskExitCode()
	}
	var exitErr *exec.ExitError
	if errors.As(runErr, &exitErr) {
		return exitErr.ExitCode()
	}
	return 1
}

// RunTaskfileTask runs one task from a command node's Taskfile through the
// embedded go-task engine and records it in the registry.
func (registry *RunRegistry) RunTaskfileTask(root workspace.Root, document markdown.CommandDocument, taskName string, options TaskRunOptions) (TaskRun, error) {
	source, err := BuildTaskfileSource(document)
	if err != nil {
		return TaskRun{}, err
	}

	timeout := options.Timeout
	if timeout <= 0 {
		timeout = effectiveCommandTimeout(root)
	}
	outputLimit := options.OutputLimit
	if outputLimit <= 0 {
		outputLimit = DefaultRunOutputLimit
	}

	record, runID := registry.start(document.Metadata.ID, strings.TrimSpace(taskName), outputLimit)
	taskfilePath, err := writeTempTaskfile(root, source)
	if err != nil {
		registry.finish(record, TaskRunStatusFailed, 1, err, options)
		snapshot, _ := registry.Snapshot(runID)
		return snapshot, err
	}

	// notifyWriter signals SSE subscribers after every output chunk so the
	// stream pushes fresh output without polling. It is a pass-through writer.
	notifyWriter := &notifyingWriter{inner: record.buf, registry: registry, runID: runID}
	var stdout io.Writer = notifyWriter
	var stderr io.Writer = notifyWriter
	if options.LiveOutput != nil {
		// Both streams share one serializer: a child process's stdout and
		// stderr are copied by separate goroutines, and LiveOutput is a writer
		// the caller may not have made concurrency-safe.
		liveOutput := &synchronizedWriter{inner: options.LiveOutput}
		stdout = io.MultiWriter(notifyWriter, liveOutput)
		stderr = io.MultiWriter(notifyWriter, liveOutput)
	}

	executor := taskfileExecutor(root, taskfilePath, stdout, stderr)

	// Count the run goroutine so a caller can join it (and its OnComplete
	// persistence, which rebuilds the derived index) before removing the
	// workspace it writes into. Done runs after the temp-taskfile cleanup, so
	// WaitForIdle also implies no taskfile removal is still in flight.
	registry.activeRuns.Add(1)
	go func() {
		defer registry.activeRuns.Done()
		defer os.Remove(taskfilePath)
		registry.mu.Lock()
		record.run.StartedAt = time.Now()
		runCtx := record.ctx
		registry.mu.Unlock()
		if runCtx == nil {
			// The run reached a terminal state before the executor started
			// (e.g. cancelled pre-run); nothing to execute.
			return
		}

		if err := executor.Setup(); err != nil {
			registry.finish(record, TaskRunStatusFailed, 1, fmt.Errorf("parse taskfile: %w", err), options)
			return
		}

		resolvedName, err := findTaskfileTask(executor, taskName)
		if err != nil {
			registry.finish(record, TaskRunStatusFailed, 1, err, options)
			return
		}

		registry.mu.Lock()
		record.run.TaskName = resolvedName
		registry.mu.Unlock()

		ctx, cancel := context.WithTimeout(runCtx, timeout)
		defer cancel()

		runErr := executor.Run(ctx, &task.Call{Task: resolvedName})
		status := TaskRunStatusSuccess
		exitCode := 0
		if runErr != nil {
			switch {
			case errors.Is(ctx.Err(), context.DeadlineExceeded):
				status = TaskRunStatusTimeout
				runErr = fmt.Errorf("task timed out after %s", timeout)
				exitCode = 1
			case errors.Is(ctx.Err(), context.Canceled):
				status = TaskRunStatusCancelled
				runErr = fmt.Errorf("task cancelled")
				exitCode = 1
			default:
				status = TaskRunStatusFailed
				exitCode = exitCodeFromError(runErr)
			}
		}
		registry.finish(record, status, exitCode, runErr, options)
	}()

	snapshot, _ := registry.Snapshot(runID)
	return snapshot, nil
}

// HasTaskfileBody reports whether the command node body carries Taskfile
// YAML (a raw version declaration or a single fenced block). Legacy nodes
// (frontmatter run, prose body) return false.
func HasTaskfileBody(document markdown.CommandDocument) bool {
	taskfilePart, _, _ := SplitOutputSection(document.Body)
	source, err := ExtractTaskfileYAML(taskfilePart)
	return err == nil && strings.TrimSpace(source) != ""
}

// WaitForTaskRun polls the registry until the run reaches a terminal state.
func (registry *RunRegistry) WaitForTaskRun(runID string, pollInterval time.Duration) (TaskRun, bool) {
	if pollInterval <= 0 {
		pollInterval = 50 * time.Millisecond
	}
	for {
		snapshot, ok := registry.Snapshot(runID)
		if !ok {
			return TaskRun{}, false
		}
		if snapshot.Status != TaskRunStatusRunning {
			return snapshot, true
		}
		time.Sleep(pollInterval)
	}
}

// WriteOutputSection replaces or appends the Output section of a command-node
// body with the given output, capped at PersistedOutputLimit bytes of tail.
func WriteOutputSection(body string, output string) string {
	if len(output) > PersistedOutputLimit {
		output = output[len(output)-PersistedOutputLimit:]
	}

	taskfilePart, _, _ := SplitOutputSection(body)
	var builder strings.Builder
	builder.WriteString(strings.TrimRight(taskfilePart, "\n"))
	if strings.TrimSpace(taskfilePart) != "" {
		builder.WriteString("\n\n")
	}
	builder.WriteString(OutputSectionHeading)
	builder.WriteString("\n\n")
	if strings.TrimSpace(output) != "" {
		builder.WriteString(strings.TrimRight(output, "\n"))
		builder.WriteString("\n")
	}
	return builder.String()
}
