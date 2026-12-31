package main

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/lex/flow/internal/config"
	"github.com/lex/flow/internal/desktop"
	"github.com/lex/flow/internal/execution"
	"github.com/lex/flow/internal/workspace"
)

// wailsRuntimeAvailable reports whether this binary was compiled with the
// Wails desktop runtime. Wails builds host the UI in a native window and bind
// no TCP port; CLI-only builds fall back to a browser-served HTTP endpoint.
func wailsRuntimeAvailable() bool {
	return desktop.WailsRuntimeAvailable
}

// desktopStartupWaitTimeout bounds how long the launcher waits for the child
// to write its state file.
const desktopStartupWaitTimeout = 5 * time.Second

// desktopStateReadyWaitTimeout bounds how long `desktop stop` waits for the
// child to remove its state file after SIGTERM.
const desktopStateReadyWaitTimeout = 5 * time.Second

// pickDesktopFallbackPort returns the first free port at or above `start`,
// probing up to nine ports above it. The non-Wails desktop fallback serves
// HTTP, so it must not collide with a service (or another app instance)
// already listening on the configured GUI port.
func pickDesktopFallbackPort(start int) (int, error) {
	if start <= 0 {
		start = config.DefaultWorkspace().GUI.Port
	}

	for port := start; port <= start+9; port++ {
		listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err != nil {
			continue
		}
		if closeErr := listener.Close(); closeErr != nil {
			return 0, fmt.Errorf("probe port %d: %w", port, closeErr)
		}
		return port, nil
	}

	return 0, fmt.Errorf("no free port found in range %d-%d", start, start+9)
}

// waitForDesktopURL polls the fallback HTTP endpoint until it answers or the
// deadline expires. It is only called for non-Wails builds, where the child
// serves a real HTTP server.
func waitForDesktopURL(url string) error {
	client := &http.Client{Timeout: 250 * time.Millisecond}
	deadline := time.Now().Add(desktopStartupWaitTimeout)
	var lastErr error

	for time.Now().Before(deadline) {
		response, err := client.Get(url)
		if err == nil {
			_ = response.Body.Close()
			return nil
		}
		lastErr = err
		time.Sleep(50 * time.Millisecond)
	}

	return fmt.Errorf("desktop app did not answer at %s: %w", url, lastErr)
}

// desktopStateWaitTimeout is re-exported locally so wait loops stay readable.
func waitForDesktopState(path string, wantExists bool) error {
	deadline := time.Now().Add(desktopStateReadyWaitTimeout)
	for time.Now().Before(deadline) {
		_, err := os.Stat(path)
		exists := err == nil
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("stat desktop state: %w", err)
		}

		if exists == wantExists {
			return nil
		}

		time.Sleep(10 * time.Millisecond)
	}

	if wantExists {
		return fmt.Errorf("desktop state file was not created")
	}

	return fmt.Errorf("desktop state file was not removed")
}

// desktopChildArgs returns the child command line for the desktop app.
func desktopChildArgs(global bool) []string {
	if global {
		return []string{"-g", "desktop", "--app-internal"}
	}

	return []string{"desktop", "--app-internal"}
}

// launchDesktopProcessImpl spawns the detached desktop child process for the
// workspace and redirects its output to the daily startup log.
func launchDesktopProcessImpl(global bool, root workspace.Root) error {
	executable, err := os.Executable()
	if err != nil {
		return fmt.Errorf("resolve executable: %w", err)
	}

	command := exec.Command(executable, desktopChildArgs(global)...) //nolint:gosec
	command.Dir = root.WorkspacePath
	command.SysProcAttr = desktopSysProcAttr()

	logDir := guiLogsPath(root)
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		return fmt.Errorf("create gui logs directory: %w", err)
	}

	logPath := filepath.Join(logDir, fmt.Sprintf("desktop-startup-%s.log", time.Now().Format("20060102")))
	logFile, err := os.Create(logPath)
	if err != nil {
		return fmt.Errorf("create desktop startup log: %w", err)
	}
	command.Stdout = logFile
	command.Stderr = logFile

	if err := command.Start(); err != nil {
		_, _ = fmt.Fprintf(logFile, "%s error: failed to start desktop app process: %v\n", logTimestamp(), err)
		_ = logFile.Close()
		return fmt.Errorf("start desktop app process: %w", err)
	}
	if _, err := fmt.Fprintf(logFile, "%s started desktop app child process pid=%d\n", logTimestamp(), command.Process.Pid); err != nil {
		_ = logFile.Close()
		return fmt.Errorf("write desktop startup log: %w", err)
	}
	if err := logFile.Close(); err != nil {
		return fmt.Errorf("close desktop startup log: %w", err)
	}

	return nil
}

// runDesktopStart launches the desktop app as a detached child process and
// returns to the caller once the child has registered itself. Re-running the
// command while an app instance is running restarts it, matching `flow
// service start` semantics.
func runDesktopStart(global bool, env commandEnv) error {
	root, err := resolveGUIRoot(global, env)
	if err != nil {
		return err
	}

	restarted, stopErr := stopRunningDesktopApp(root, env)
	if stopErr != nil && !errors.Is(stopErr, errDesktopAppNotRunning) {
		return stopErr
	}

	logDir := guiLogsPath(root)
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		return fmt.Errorf("create gui logs directory: %w", err)
	}
	logPath := filepath.Join(logDir, fmt.Sprintf("desktop-startup-%s.log", time.Now().Format("20060102")))

	if err := env.launchDesktopProcess(global, root); err != nil {
		return err
	}

	statePath := execution.DesktopStatePath(root)
	if err := waitForDesktopState(statePath, true); err != nil {
		startupMessage, logErr := readGUIStartupLogLike(logPath)
		if logErr == nil && startupMessage != "" {
			return fmt.Errorf("wait for desktop state: %s", startupMessage)
		}
		return fmt.Errorf("wait for desktop state: %w", err)
	}

	// Non-Wails builds serve a real HTTP endpoint; wait until it answers so
	// the launcher only reports success when the app is actually usable.
	if !wailsRuntimeAvailable() {
		state, err := execution.ReadDesktopState(root)
		if err != nil {
			return fmt.Errorf("read desktop state: %w", err)
		}
		if state.Port > 0 && state.URL != "" {
			if err := waitForDesktopURL(state.URL); err != nil {
				return fmt.Errorf("wait for desktop startup: %w", err)
			}
		}
	}

	action := "Started"
	if restarted {
		action = "Restarted"
	}

	fmt.Fprintf(env.stdout, "%s desktop app for %s\n", action, root.WorkspacePath)
	return nil
}

// readGUIStartupLogLike returns the last non-empty log line, used to surface
// child failures reported through the startup log.
func readGUIStartupLogLike(logPath string) (string, error) {
	data, err := os.ReadFile(logPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", nil
		}
		return "", err
	}

	lines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line != "" {
			return line, nil
		}
	}
	return "", nil
}

// runDesktopServe is the desktop child-process entrypoint: it registers the
// process in the workspace's desktop state file, runs the app until it exits
// (window close or graceful stop), and removes the state file on the way out.
func runDesktopServe(global bool, env commandEnv) error {
	root, err := resolveGUIRoot(global, env)
	if err != nil {
		return err
	}

	port := 0
	if !wailsRuntimeAvailable() {
		port, err = pickDesktopFallbackPort(0)
		if err != nil {
			return fmt.Errorf("pick desktop fallback port: %w", err)
		}
	}

	state := execution.DesktopState{PID: os.Getpid(), Port: port, URL: desktopFallbackURL(port)}
	if err := execution.WriteDesktopState(root, state); err != nil {
		return err
	}
	defer execution.RemoveDesktopState(root)

	// Route SIGTERM/SIGINT into desktop.RequestShutdown so the active runtime
	// (Wails window or fallback HTTP server) stops gracefully and the deferred
	// state-file removal above actually runs on `flow desktop stop`.
	stopRequested := make(chan struct{})
	done := make(chan struct{})
	defer close(done)
	var stopOnce sync.Once
	signalHandler := func() {
		stopOnce.Do(func() {
			close(stopRequested)
			desktop.RequestShutdown()
		})
	}
	signalChan := make(chan os.Signal, 1)
	signal.Notify(signalChan, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signalChan)
	go func() {
		select {
		case sig := <-signalChan:
			_ = sig
			signalHandler()
		case <-stopRequested:
		case <-done:
		}
	}()

	go func() {
		select {
		case <-stopRequested:
		case <-done:
			return
		}
		// Give the runtime a moment to shut down via RequestShutdown, then
		// force-exit in case a runtime did not register a hook.
		timer := time.NewTimer(2 * time.Second)
		defer timer.Stop()
		select {
		case <-timer.C:
			os.Exit(0)
		case <-done:
		}
	}()

	return desktop.Run(desktop.Options{Global: global, Port: port})
}

func desktopFallbackURL(port int) string {
	if port <= 0 {
		return ""
	}
	return fmt.Sprintf("http://127.0.0.1:%d", port)
}

// errDesktopAppNotRunning reports that no desktop app process is tracked for
// the workspace.
var errDesktopAppNotRunning = errors.New("desktop app not running")

// stopRunningDesktopApp stops the desktop app process recorded in the
// workspace's desktop state file. It returns true when a running app was
// stopped and errDesktopAppNotRunning (cleaned-up state) when none is.
func stopRunningDesktopApp(root workspace.Root, env commandEnv) (bool, error) {
	state, err := execution.ReadDesktopState(root)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, errDesktopAppNotRunning
		}
		return false, err
	}

	if err := env.signalProcess(state.PID, syscall.Signal(0)); err != nil {
		if isMissingProcessError(err) {
			if removeErr := execution.RemoveDesktopState(root); removeErr != nil {
				return false, removeErr
			}
			return false, errDesktopAppNotRunning
		}
		return false, fmt.Errorf("check desktop app process: %w", err)
	}

	if err := env.signalProcess(state.PID, syscall.SIGTERM); err != nil {
		if isMissingProcessError(err) {
			if removeErr := execution.RemoveDesktopState(root); removeErr != nil {
				return false, removeErr
			}
			return false, errDesktopAppNotRunning
		}
		return false, fmt.Errorf("stop desktop app process: %w", err)
	}

	if err := waitForDesktopState(execution.DesktopStatePath(root), false); err != nil {
		return false, fmt.Errorf("wait for desktop shutdown: %w", err)
	}

	return true, nil
}

// runDesktopStopImpl stops the running desktop app for the resolved
// workspace. The desktop child writes its PID to a desktop-specific state
// file (.flow/config/desktop-app.json), separate from the web service's
// file, so this never touches a running `flow service`.
func runDesktopStopImpl(global bool, env commandEnv) error {
	root, err := resolveGUIRoot(global, env)
	if err != nil {
		return err
	}

	stopped, err := stopRunningDesktopApp(root, env)
	if err != nil {
		if errors.Is(err, errDesktopAppNotRunning) {
			return fmt.Errorf("desktop app is not running for %s", root.WorkspacePath)
		}
		return err
	}

	_ = stopped
	fmt.Fprintf(env.stdout, "Stopped desktop app for %s\n", root.WorkspacePath)
	return nil
}
