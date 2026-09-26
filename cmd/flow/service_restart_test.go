package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lex/flow/internal/store"
	"github.com/lex/flow/internal/workspace"
	_ "modernc.org/sqlite"
)

// TestServiceKillMidSavePreservesContent is the service-level restart test. It
// launches the real `flow service --serve-internal` binary against a temporary
// workspace and exercises the durability contract at the service boundary (a
// real child process over a real loopback socket), so the whole path is covered:
// HTTP handler -> core -> workspace -> store -> SQLite WAL recovery.
//
// Three scenarios:
//  1. Another writer holds the database lock: the service refuses the save with
//     a clear busy error and no content is corrupted.
//  2. The service is SIGKILLed while a save request is still being delivered:
//     nothing is lost, and the previously committed content is intact on reopen.
//  3. The service is SIGKILLed after an acknowledged save: the committed content
//     survives the hard restart.
func TestServiceKillMidSavePreservesContent(t *testing.T) {
	if testing.Short() {
		t.Skip("builds and kills the flow service binary; skipped in -short")
	}

	binaryPath := buildFlowBinaryForTest(t)
	configHome := t.TempDir()
	globalWorkspacePath := filepath.Join(t.TempDir(), "global-workspace")
	runForTest(t, []string{"-g", "configure", "--workspace", globalWorkspacePath}, t.TempDir(), withConfigHome(configHome))

	workspaceDir := t.TempDir()
	runForTest(t, []string{"init"}, workspaceDir, withConfigHome(configHome))
	runForTest(t, []string{
		"create", "note", "--file", "durable", "--graph", "notes",
		"--title", "Durable", "--body", "old durable content",
	}, workspaceDir, withConfigHome(configHome))

	root, err := workspace.ResolveLocal(workspaceDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}
	const documentID = "notes/durable"
	beforeBody := readStoredBodyJSON(t, root.DatabasePath, documentID)
	newBlocks := `[{"type":"paragraph","data":{"text":"new durable content"}}]`

	// Scenario 1: a concurrent writer holds the store lock. The service must
	// refuse the save with a clear busy error and leave content untouched.
	first := startFlowService(t, binaryPath, workspaceDir, configHome, availablePortForTest(t))
	assertSameJSON(t, "service read", string(fetchDocumentForTest(t, first.baseURL, documentID).Blocks), beforeBody)

	release := holdWriteLockForTest(t, root.DatabasePath, documentID)
	response, err := putDocumentForTest(first.baseURL, documentID, blocksPayloadForTest(newBlocks))
	if err != nil {
		release()
		t.Fatalf("contended save error = %v", err)
	}
	body, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if response.StatusCode != http.StatusInternalServerError {
		release()
		t.Fatalf("contended save status = %d, want 500", response.StatusCode)
	}
	lowered := strings.ToLower(string(body))
	if !strings.Contains(lowered, "locked") && !strings.Contains(lowered, "busy") {
		release()
		t.Fatalf("contended save body = %s, want a clear busy/locked error", body)
	}
	release()
	assertStoreIntactForTest(t, root.DatabasePath, documentID, beforeBody, 1)
	assertSameJSON(t, "service read after refused save", string(fetchDocumentForTest(t, first.baseURL, documentID).Blocks), beforeBody)
	first.kill(t)

	// Scenario 2: kill the service while a save request is only half delivered.
	// The handler is blocked reading the body, so nothing was written.
	second := startFlowService(t, binaryPath, workspaceDir, configHome, availablePortForTest(t))
	requestResult, finishRequestBody := deliverPartialSaveForTest(t, second.baseURL, documentID, newBlocks)
	time.Sleep(300 * time.Millisecond)
	select {
	case err := <-requestResult:
		t.Fatalf("half-delivered save finished before the kill (err=%v); it was not killed mid-save", err)
	default:
	}
	second.kill(t)
	// Unblock the client's stalled body write so the failed request returns.
	finishRequestBody()
	select {
	case err := <-requestResult:
		if err == nil {
			t.Fatal("half-delivered save reported success after the service was killed")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("half-delivered save request never resolved after the service was killed")
	}
	assertStoreIntactForTest(t, root.DatabasePath, documentID, beforeBody, 1)

	// Scenario 3: an acknowledged save must survive a hard kill and reopen.
	third := startFlowService(t, binaryPath, workspaceDir, configHome, availablePortForTest(t))
	saveResponse, err := putDocumentForTest(third.baseURL, documentID, blocksPayloadForTest(newBlocks))
	if err != nil {
		t.Fatalf("restart save error = %v", err)
	}
	saveResponse.Body.Close()
	if saveResponse.StatusCode != http.StatusOK {
		t.Fatalf("restart save status = %d, want 200", saveResponse.StatusCode)
	}
	assertSameJSON(t, "restart save", string(fetchDocumentForTest(t, third.baseURL, documentID).Blocks), newBlocks)
	third.kill(t)

	assertStoreIntactForTest(t, root.DatabasePath, documentID, newBlocks, 2)

	// Scenario 4: two overlapping saves through the live service must both
	// succeed. Before write serialization, the loser of the WAL write-lock race
	// returned 500 with SQLITE_BUSY and its edit was only picked up by the next
	// autosave.
	fourth := startFlowService(t, binaryPath, workspaceDir, configHome, availablePortForTest(t))
	overlapA := `[{"type":"paragraph","data":{"text":"overlap a"}}]`
	overlapB := `[{"type":"paragraph","data":{"text":"overlap b"}}]`
	overlapping := []string{overlapA, overlapB}
	results := make(chan error, len(overlapping))
	for _, blocks := range overlapping {
		go func(blocks string) {
			response, err := putDocumentForTest(fourth.baseURL, documentID, blocksPayloadForTest(blocks))
			if err != nil {
				results <- err
				return
			}
			defer response.Body.Close()
			if response.StatusCode != http.StatusOK {
				body, _ := io.ReadAll(response.Body)
				results <- fmt.Errorf("overlapping save status %d: %s", response.StatusCode, bytes.TrimSpace(body))
				return
			}
			results <- nil
		}(blocks)
	}
	for range overlapping {
		if err := <-results; err != nil {
			t.Fatalf("overlapping save error = %v, want 200", err)
		}
	}
	fourth.kill(t)

	// Both edits are recorded: scenario 3's save plus one revision per
	// overlapping save, and the stored body is one of the two written values.
	database, err := store.Open(root.DatabasePath)
	if err != nil {
		t.Fatalf("reopen store after overlapping saves: %v", err)
	}
	defer func() { _ = database.Close() }()
	revisions, err := database.ListRevisions(documentID)
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}
	if len(revisions) != 4 {
		t.Fatalf("revisions after overlapping saves = %d, want 4", len(revisions))
	}
	stored, err := database.GetDocument(documentID)
	if err != nil {
		t.Fatalf("GetDocument() error = %v", err)
	}
	if !sameJSON(stored.BodyJSON, overlapA) && !sameJSON(stored.BodyJSON, overlapB) {
		t.Fatalf("stored body after overlapping saves = %s, want one of the two written values", stored.BodyJSON)
	}
	if err := database.IntegrityCheck(); err != nil {
		t.Fatalf("IntegrityCheck() after overlapping saves error = %v", err)
	}
}

// buildFlowBinaryForTest builds the real CLI so the test can launch and kill a
// genuine service process.
func buildFlowBinaryForTest(t *testing.T) string {
	t.Helper()

	binaryPath := filepath.Join(t.TempDir(), "flow")
	build := exec.Command("go", "build", "-o", binaryPath, "./cmd/flow")
	build.Dir = filepath.Join("..", "..")
	if output, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build flow binary: %v\n%s", err, output)
	}
	return binaryPath
}

// runningService is a launched `flow service --serve-internal` child process.
type runningService struct {
	command *exec.Cmd
	baseURL string
	stderr  *bytes.Buffer
}

// startFlowService points the workspace config at the given port, launches the
// real service binary, and waits until it answers HTTP.
func startFlowService(t *testing.T, binaryPath string, workspaceDir string, configHome string, port int) runningService {
	t.Helper()

	root, err := workspace.ResolveLocal(workspaceDir)
	if err != nil {
		t.Fatalf("resolve workspace: %v", err)
	}
	workspaceConfig, err := workspace.WorkspaceConfig(root)
	if err != nil {
		t.Fatalf("read workspace config: %v", err)
	}
	workspaceConfig.GUI.Port = port
	if err := workspace.SaveWorkspaceConfig(root, workspaceConfig); err != nil {
		t.Fatalf("write workspace config: %v", err)
	}

	stderr := &bytes.Buffer{}
	command := exec.Command(binaryPath, "service", "--serve-internal")
	command.Dir = workspaceDir
	command.Env = append(os.Environ(), "XDG_CONFIG_HOME="+configHome)
	command.Stderr = stderr
	if err := command.Start(); err != nil {
		t.Fatalf("start flow service: %v", err)
	}

	service := runningService{
		command: command,
		baseURL: fmt.Sprintf("http://127.0.0.1:%d", port),
		stderr:  stderr,
	}
	t.Cleanup(func() { service.kill(t) })
	service.waitReady(t)
	return service
}

func (service runningService) waitReady(t *testing.T) {
	t.Helper()

	client := &http.Client{Timeout: 500 * time.Millisecond}
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		response, err := client.Get(service.baseURL + "/api/workspace")
		if err == nil {
			response.Body.Close()
			if response.StatusCode == http.StatusOK {
				return
			}
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("flow service at %s never became ready; stderr:\n%s", service.baseURL, service.stderr.String())
}

// kill hard-terminates the child process (SIGKILL), simulating a crash. It is
// idempotent so it is safe to call both explicitly and from cleanup.
func (service runningService) kill(t *testing.T) {
	t.Helper()
	if service.command.Process == nil || service.command.ProcessState != nil {
		return
	}
	if err := service.command.Process.Kill(); err != nil && !errors.Is(err, os.ErrProcessDone) {
		t.Fatalf("kill flow service: %v", err)
	}
	_ = service.command.Wait()
}

// holdWriteLockForTest takes the store's write lock on a pinned connection so a
// competing save is forced to fail with a clear busy error. The returned release
// is idempotent and safe to call from a cleanup path.
func holdWriteLockForTest(t *testing.T, databasePath string, documentID string) func() {
	t.Helper()

	database, err := sql.Open("sqlite", fmt.Sprintf("file:%s?_pragma=busy_timeout(5000)", databasePath))
	if err != nil {
		t.Fatalf("open lock connection: %v", err)
	}
	connection, err := database.Conn(context.Background())
	if err != nil {
		t.Fatalf("pin lock connection: %v", err)
	}
	if _, err := connection.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
		t.Fatalf("begin immediate lock: %v", err)
	}
	if _, err := connection.ExecContext(context.Background(), "UPDATE documents SET title = title WHERE id = ?", documentID); err != nil {
		t.Fatalf("acquire write lock: %v", err)
	}

	released := false
	return func() {
		if released {
			return
		}
		released = true
		_, _ = connection.ExecContext(context.Background(), "ROLLBACK")
		_ = connection.Close()
		_ = database.Close()
	}
}

// blockingBodyReader yields the first half of a request body and then blocks
// until released, so the server is stuck mid-save when the process is killed.
type blockingBodyReader struct {
	prefix  []byte
	release chan struct{}
}

func (reader *blockingBodyReader) Read(target []byte) (int, error) {
	if len(reader.prefix) > 0 {
		written := copy(target, reader.prefix)
		reader.prefix = reader.prefix[written:]
		return written, nil
	}
	<-reader.release
	return 0, io.EOF
}

// deliverPartialSaveForTest sends a save whose body is only half delivered,
// leaving the service blocked inside the save handler. It returns a channel that
// resolves when the request finally fails or completes, plus a function that
// unblocks the stalled body so the request can return after the kill.
func deliverPartialSaveForTest(t *testing.T, baseURL string, documentID string, blocks string) (<-chan error, func()) {
	t.Helper()

	full, err := json.Marshal(blocksPayloadForTest(blocks))
	if err != nil {
		t.Fatalf("marshal save payload: %v", err)
	}
	reader := &blockingBodyReader{
		prefix:  full[:len(full)/2],
		release: make(chan struct{}),
	}
	var releaseOnce sync.Once
	releaseBody := func() { releaseOnce.Do(func() { close(reader.release) }) }
	t.Cleanup(releaseBody)

	request, err := http.NewRequest(http.MethodPut, baseURL+"/api/documents/"+documentID, reader)
	if err != nil {
		t.Fatalf("build partial save request: %v", err)
	}
	request.ContentLength = int64(len(full))
	request.Header.Set("Content-Type", "application/json")

	result := make(chan error, 1)
	go func() {
		response, err := (&http.Client{Timeout: 30 * time.Second}).Do(request)
		if err != nil {
			result <- err
			return
		}
		defer response.Body.Close()
		result <- fmt.Errorf("unexpected save status %d", response.StatusCode)
	}()
	return result, releaseBody
}

func putDocumentForTest(baseURL string, documentID string, payload map[string]any) (*http.Response, error) {
	encoded, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	request, err := http.NewRequest(http.MethodPut, baseURL+"/api/documents/"+documentID, bytes.NewReader(encoded))
	if err != nil {
		return nil, err
	}
	request.Header.Set("Content-Type", "application/json")
	return (&http.Client{Timeout: 30 * time.Second}).Do(request)
}

func blocksPayloadForTest(blocks string) map[string]any {
	return map[string]any{"blocks": json.RawMessage(blocks)}
}

func fetchDocumentForTest(t *testing.T, baseURL string, documentID string) documentPayloadForTest {
	t.Helper()

	response, err := (&http.Client{Timeout: 5 * time.Second}).Get(baseURL + "/api/documents/" + documentID)
	if err != nil {
		t.Fatalf("fetch document: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("fetch document status = %d, want 200", response.StatusCode)
	}
	var document documentPayloadForTest
	if err := json.NewDecoder(response.Body).Decode(&document); err != nil {
		t.Fatalf("decode document: %v", err)
	}
	return document
}

type documentPayloadForTest struct {
	ID     string          `json:"id"`
	Title  string          `json:"title"`
	Body   string          `json:"body"`
	Blocks json.RawMessage `json:"blocks"`
}

// readStoredBodyJSON returns a document's stored `body_json` directly from the
// canonical database.
func readStoredBodyJSON(t *testing.T, databasePath string, documentID string) string {
	t.Helper()

	database, err := store.Open(databasePath)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer func() { _ = database.Close() }()
	document, err := database.GetDocument(documentID)
	if err != nil {
		t.Fatalf("GetDocument(%q) error = %v", documentID, err)
	}
	return document.BodyJSON
}

// assertStoreIntactForTest reopens the database and requires the document
// content, revision count, and database integrity to be exactly as expected.
func assertStoreIntactForTest(t *testing.T, databasePath string, documentID string, wantBody string, wantRevisions int) {
	t.Helper()

	database, err := store.Open(databasePath)
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	defer func() { _ = database.Close() }()

	document, err := database.GetDocument(documentID)
	if err != nil {
		t.Fatalf("GetDocument(%q) error = %v", documentID, err)
	}
	if !sameJSON(document.BodyJSON, wantBody) {
		t.Fatalf("stored content = %s, want %s", document.BodyJSON, wantBody)
	}
	revisions, err := database.ListRevisions(documentID)
	if err != nil {
		t.Fatalf("ListRevisions() error = %v", err)
	}
	if len(revisions) != wantRevisions {
		t.Fatalf("revisions = %d, want %d", len(revisions), wantRevisions)
	}
	if err := database.IntegrityCheck(); err != nil {
		t.Fatalf("IntegrityCheck() error = %v", err)
	}
}

func assertSameJSON(t *testing.T, label string, got string, want string) {
	t.Helper()
	if !sameJSON(got, want) {
		t.Fatalf("%s = %s, want %s", label, got, want)
	}
}

// sameJSON compares two JSON documents by value, so formatting differences do
// not matter when asserting content survived a restart.
func sameJSON(left string, right string) bool {
	var leftValue, rightValue any
	if err := json.Unmarshal([]byte(left), &leftValue); err != nil {
		return false
	}
	if err := json.Unmarshal([]byte(right), &rightValue); err != nil {
		return false
	}
	return reflect.DeepEqual(leftValue, rightValue)
}
