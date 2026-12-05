package execution

import (
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/lex/flow/internal/workspace"
)

func TestGUIRuntimeRestartsSameWorkspaceOnSamePort(t *testing.T) {
	t.Parallel()

	runtime := NewGUIRuntime()
	root := mustResolveLocalRoot(t, t.TempDir())

	first, port := startOnAvailablePort(t, runtime, root, http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write([]byte("first"))
	}))
	defer runtime.Stop(root)

	assertHTTPBody(t, first.URL, "first")

	second, err := runtime.Start(root, port, http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write([]byte("second"))
	}))
	if err != nil {
		t.Fatalf("Start(second) error = %v", err)
	}

	if !second.Restarted {
		t.Fatal("second.Restarted = false, want true")
	}

	if second.URL != first.URL {
		t.Fatalf("second.URL = %q, want %q", second.URL, first.URL)
	}

	assertHTTPBody(t, second.URL, "second")
	if err := runtime.Stop(root); err != nil {
		t.Fatalf("Stop() error = %v", err)
	}
}

func TestGUIRuntimeRejectsCrossWorkspacePortConflict(t *testing.T) {
	t.Parallel()

	runtime := NewGUIRuntime()
	firstRoot := mustResolveLocalRoot(t, t.TempDir())
	secondRoot := mustResolveLocalRoot(t, t.TempDir())

	_, port := startOnAvailablePort(t, runtime, firstRoot, http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		_, _ = writer.Write([]byte("first"))
	}))
	defer runtime.Stop(firstRoot)

	_, err := runtime.Start(secondRoot, port, http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {}))
	if err == nil {
		t.Fatal("Start(second) error = nil, want port conflict")
	}

	var portConflict *PortConflictError
	if !errors.As(err, &portConflict) {
		t.Fatalf("Start(second) error = %v, want PortConflictError", err)
	}

	if portConflict.ConflictingWorkspace != firstRoot.WorkspacePath {
		t.Fatalf("portConflict.ConflictingWorkspace = %q, want %q", portConflict.ConflictingWorkspace, firstRoot.WorkspacePath)
	}
}

func TestGUIRuntimeRejectsExternallyOccupiedPort(t *testing.T) {
	t.Parallel()

	runtime := NewGUIRuntime()
	root := mustResolveLocalRoot(t, t.TempDir())
	listener, err := net.Listen("tcp", net.JoinHostPort(loopbackHost, "0"))
	if err != nil {
		t.Fatalf("net.Listen() error = %v", err)
	}
	defer listener.Close()

	port := listener.Addr().(*net.TCPAddr).Port
	_, err = runtime.Start(root, port, http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {}))
	if err == nil {
		t.Fatal("Start() error = nil, want unavailable port error")
	}

	if want := fmt.Sprintf("gui port %d is unavailable", port); err != nil && !strings.Contains(err.Error(), want) {
		t.Fatalf("Start() error = %v, want substring %q", err, want)
	}
}

func TestGUIStatePathUsesConfigDirectory(t *testing.T) {
	t.Parallel()

	root := mustResolveLocalRoot(t, t.TempDir())
	want := filepath.Join(root.FlowPath, workspace.ConfigDirName, GUIStateFileName)

	if got := GUIStatePath(root); got != want {
		t.Fatalf("GUIStatePath() = %q, want %q", got, want)
	}
}

func mustResolveLocalRoot(t *testing.T, rootDir string) workspace.Root {
	t.Helper()

	root, err := workspace.ResolveLocal(rootDir)
	if err != nil {
		t.Fatalf("ResolveLocal() error = %v", err)
	}

	return root
}

func availablePort(t *testing.T) int {
	t.Helper()

	listener, err := net.Listen("tcp", net.JoinHostPort(loopbackHost, "0"))
	if err != nil {
		t.Fatalf("net.Listen() error = %v", err)
	}
	defer listener.Close()

	return listener.Addr().(*net.TCPAddr).Port
}

// startOnAvailablePort starts a GUI server on a port the OS reported free, and
// returns that port so a test can reuse it for a restart or a conflict case.
//
// A port published by availablePort is only free at the moment it is probed:
// the listener is closed before Start binds it, and a parallel test or any
// other process can claim it in that window. The bind is therefore retried on a
// fresh port instead of failing the test on that collision.
func startOnAvailablePort(t *testing.T, runtime *GUIRuntime, root workspace.Root, handler http.Handler) (GUIStartResult, int) {
	t.Helper()

	for attempt := 1; attempt <= 20; attempt++ {
		port := availablePort(t)
		result, err := runtime.Start(root, port, handler)
		if err == nil {
			return result, port
		}
		if !strings.Contains(err.Error(), "is unavailable") {
			t.Fatalf("Start() error = %v", err)
		}
	}

	t.Fatal("could not bind a free gui port in 20 attempts")
	return GUIStartResult{}, 0
}

func assertHTTPBody(t *testing.T, url string, want string) {
	t.Helper()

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
			t.Fatalf("ReadAll() error = %v", err)
		}

		if got := string(body); got != want {
			t.Fatalf("body = %q, want %q", got, want)
		}

		return
	}

	t.Fatalf("GET %s did not succeed: %v", url, lastErr)
}
