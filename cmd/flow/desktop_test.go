package main

import (
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"

	"github.com/lex/flow/internal/config"
	"github.com/lex/flow/internal/execution"
	"github.com/lex/flow/internal/workspace"
)

func TestPickDesktopFallbackPortFindsFreePort(t *testing.T) {
	if wailsRuntimeAvailable() {
		t.Skip("fallback port picking only applies to non-Wails builds")
	}

	port, err := pickDesktopFallbackPort(0)
	if err != nil {
		t.Fatalf("pickDesktopFallbackPort(0) error = %v", err)
	}

	if port < config.DefaultWorkspace().GUI.Port || port > config.DefaultWorkspace().GUI.Port+9 {
		t.Fatalf("pickDesktopFallbackPort(0) = %d, want within %d-%d", port, config.DefaultWorkspace().GUI.Port, config.DefaultWorkspace().GUI.Port+9)
	}
}

func TestPickDesktopFallbackPortSkipsBusyPort(t *testing.T) {
	if wailsRuntimeAvailable() {
		t.Skip("fallback port picking only applies to non-Wails builds")
	}

	// Occupy the configured GUI port, then verify the picker moves past it.
	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", config.DefaultWorkspace().GUI.Port))
	if err != nil {
		t.Skipf("cannot occupy default GUI port: %v", err)
	}
	defer listener.Close()

	port, err := pickDesktopFallbackPort(config.DefaultWorkspace().GUI.Port)
	if err != nil {
		t.Fatalf("pickDesktopFallbackPort() error = %v", err)
	}

	if port <= config.DefaultWorkspace().GUI.Port {
		t.Fatalf("pickDesktopFallbackPort() = %d, want > %d (busy port must be skipped)", port, config.DefaultWorkspace().GUI.Port)
	}
}

func TestDesktopSysProcAttrDetachesChild(t *testing.T) {
	attr := desktopSysProcAttr()
	if attr == nil {
		t.Fatal("desktopSysProcAttr() = nil, want process attributes that detach the child")
	}
	// Unix: Setpgid; Windows: creation flags. Both are non-zero defaults, so a
	// shallow check is all the build-tag-specific file can assert portably.
}

func TestDesktopStartLaunchesChildAndWaitForState(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	root := mustResolveLocalRootForTest(t, rootDir)

	var launchedArgs []string
	stdout, _ := runForTest(t, []string{"desktop"}, rootDir,
		withDesktopLaunch(func(_ bool, _ workspace.Root) {
			launchedArgs = desktopChildArgs(false)
			// Simulate the child registering itself before the launcher's
			// state wait begins.
			if err := execution.WriteDesktopState(root, execution.DesktopState{PID: os.Getpid(), Port: 0, URL: ""}); err != nil {
				t.Errorf("WriteDesktopState() error = %v", err)
			}
		}),
	)

	if got := stdout; !contains(got, "Started desktop app for") {
		t.Fatalf("stdout = %q, want Started message", got)
	}

	if len(launchedArgs) < 2 || launchedArgs[len(launchedArgs)-1] != "--app-internal" {
		t.Fatalf("launched args = %v, want final argument --app-internal", launchedArgs)
	}

	if _, err := os.Stat(execution.DesktopStatePath(root)); err != nil {
		t.Fatalf("state file should exist after simulated child start: %v", err)
	}
}

func TestDesktopStartRestartsRunningApp(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	root := mustResolveLocalRootForTest(t, rootDir)

	// Pre-register a "running" app so the launcher takes the restart path.
	// The signalProcess stub makes the liveness probe succeed and records the
	// SIGTERM (the "stop the old instance" step) without signalling anything.
	if err := execution.WriteDesktopState(root, execution.DesktopState{PID: 424242, Port: 0, URL: ""}); err != nil {
		t.Fatalf("WriteDesktopState() error = %v", err)
	}
	stopCalled := false
	stdout, _ := runForTest(t, []string{"desktop"}, rootDir,
		withSignalProcess(func(pid int, signal syscall.Signal) error {
			if signal == syscall.Signal(0) {
				return nil // liveness check passes for the fake PID
			}
			stopCalled = true
			// Simulate the old child's deferred state-file removal after the
			// graceful stop, so the launcher's wait ends and the launch begins.
			go func() {
				time.Sleep(20 * time.Millisecond)
				_ = execution.RemoveDesktopState(root)
			}()
			return nil
		}),
		withDesktopLaunch(func(_ bool, _ workspace.Root) {
			if err := execution.WriteDesktopState(root, execution.DesktopState{PID: os.Getpid(), Port: 0, URL: ""}); err != nil {
				t.Errorf("WriteDesktopState() error = %v", err)
			}
		}),
	)

	if !stopCalled {
		t.Fatal("expected the launcher to stop the previously running app before restarting")
	}

	if got := stdout; !contains(got, "Restarted desktop app for") {
		t.Fatalf("stdout = %q, want Restarted message", got)
	}
}

func TestDesktopStopStopsRunningApp(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	root := mustResolveLocalRootForTest(t, rootDir)

	state := execution.DesktopState{PID: 424242, Port: 0, URL: ""}
	if err := execution.WriteDesktopState(root, state); err != nil {
		t.Fatalf("WriteDesktopState() error = %v", err)
	}

	signalled := []syscall.Signal{}
	stdout, _ := runForTest(t, []string{"desktop", "stop"}, rootDir,
		withSignalProcess(func(pid int, signal syscall.Signal) error {
			if pid != state.PID {
				t.Errorf("signalProcess pid = %d, want %d", pid, state.PID)
			}
			signalled = append(signalled, signal)
			// The stop path waits for the state file to disappear; simulate the
			// child's deferred cleanup after the SIGTERM.
			if signal == syscall.SIGTERM {
				go func() {
					time.Sleep(20 * time.Millisecond)
					_ = execution.RemoveDesktopState(root)
				}()
			}
			return nil
		}),
	)

	if got := stdout; !contains(got, "Stopped desktop app for") {
		t.Fatalf("stdout = %q, want Stopped message", got)
	}

	if len(signalled) != 2 || signalled[0] != syscall.Signal(0) || signalled[1] != syscall.SIGTERM {
		t.Fatalf("signals = %v, want liveness probe then SIGTERM", signalled)
	}

	if _, err := os.Stat(execution.DesktopStatePath(root)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("state file should be gone after stop: %v", err)
	}
}

func TestDesktopStopCleansUpStaleState(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	root := mustResolveLocalRootForTest(t, rootDir)

	state := execution.DesktopState{PID: 999999999, Port: 0, URL: ""}
	if err := execution.WriteDesktopState(root, state); err != nil {
		t.Fatalf("WriteDesktopState() error = %v", err)
	}

	stderr := runExpectErrorForTest(t, []string{"desktop", "stop"}, rootDir,
		withSignalProcess(func(pid int, signal syscall.Signal) error {
			if signal == syscall.Signal(0) {
				return syscall.ESRCH
			}
			return nil
		}),
	)

	// The dead PID is reported as "not running" (not an alarming error) and
	// the stale state file is cleaned up either way.
	if !contains(stderr, "desktop app is not running") {
		t.Fatalf("stderr = %q, want not-running message for stale state", stderr)
	}

	if _, err := os.Stat(execution.DesktopStatePath(root)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale state file should be removed: %v", err)
	}
}

func TestDesktopStopWithoutRunningAppFailsWithFriendlyMessage(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	root := mustResolveLocalRootForTest(t, rootDir)

	stderr := runExpectErrorForTest(t, []string{"desktop", "stop"}, rootDir)

	want := fmt.Sprintf("desktop app is not running for %s", root.WorkspacePath)
	if !contains(stderr, want) {
		t.Fatalf("stderr = %q, want %q", stderr, want)
	}
}

func TestDesktopStopDoesNotTouchServiceState(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	root := mustResolveLocalRootForTest(t, rootDir)

	// A running service records its PID in the service state file; the desktop
	// stop path must ignore it entirely.
	if err := os.MkdirAll(filepath.Dir(execution.GUIStatePath(root)), 0o755); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}
	if err := execution.WriteGUIState(root, execution.GUIState{PID: os.Getpid(), Port: 4317, URL: "http://127.0.0.1:4317"}); err != nil {
		t.Fatalf("WriteGUIState() error = %v", err)
	}

	stderr := runExpectErrorForTest(t, []string{"desktop", "stop"}, rootDir)

	if !contains(stderr, "desktop app is not running") {
		t.Fatalf("stderr = %q, want desktop-specific not-running error (service state must be untouched)", stderr)
	}

	if _, err := execution.ReadGUIState(root); err != nil {
		t.Fatalf("service state file should remain readable after desktop stop: %v", err)
	}
}

func TestDesktopAppStateFileRoundTripThroughCLI(t *testing.T) {
	rootDir := t.TempDir()
	mustInitializeLocalWorkspaceForTest(t, rootDir)
	root := mustResolveLocalRootForTest(t, rootDir)

	state := execution.DesktopState{PID: 1234, Port: 4318, URL: "http://127.0.0.1:4318"}
	if err := execution.WriteDesktopState(root, state); err != nil {
		t.Fatalf("WriteDesktopState() error = %v", err)
	}

	got, err := execution.ReadDesktopState(root)
	if err != nil {
		t.Fatalf("ReadDesktopState() error = %v", err)
	}

	if got.PID != state.PID || got.Port != state.Port || got.URL != state.URL {
		t.Fatalf("ReadDesktopState() = %+v, want %+v", got, state)
	}

	wantPath := filepath.Join(root.ConfigDirPath, execution.DesktopStateFileName)
	if gotPath := execution.DesktopStatePath(root); gotPath != wantPath {
		t.Fatalf("DesktopStatePath() = %q, want %q", gotPath, wantPath)
	}
}

// withDesktopLaunch replaces the desktop child launch so tests can simulate
// the child registering its state file without spawning a real app process.
func withDesktopLaunch(launch func(global bool, launchedRoot workspace.Root)) testOption {
	return func(env *commandEnv) {
		env.launchDesktopProcess = func(global bool, launchedRoot workspace.Root) error {
			launch(global, launchedRoot)
			return nil
		}
	}
}

func contains(haystack, needle string) bool {
	return len(needle) == 0 || indexOf(haystack, needle) >= 0
}

func indexOf(haystack, needle string) int {
	for i := 0; i+len(needle) <= len(haystack); i++ {
		if haystack[i:i+len(needle)] == needle {
			return i
		}
	}
	return -1
}
