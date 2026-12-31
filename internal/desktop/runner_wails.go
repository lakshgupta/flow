//go:build wails

package desktop

import (
	"os"
	"runtime"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"github.com/lex/flow/internal/httpapi"
	"github.com/lex/flow/internal/workspace"
)

// WailsRuntimeAvailable reports that this binary was compiled with the Wails
// desktop runtime (native window host, no TCP port for the UI).
const WailsRuntimeAvailable = true

// runDesktopMode is the Wails runtime entrypoint compiled in when the binary is
// built with the "wails" tag. It reuses the existing httpapi.NewMux handler as
// the Wails asset server so the React frontend works without modification — all
// HTTP API calls are served by the same handler used in server mode.
func runDesktopMode(runtimeContext RuntimeContext) error {
	if runtime.GOOS == "linux" {
		// GTK's native Wayland backend ignores gtk_window_move, so an off-screen
		// window cannot be pulled back by the position guard below. Use XWayland
		// when it is available; there window positioning and multi-monitor
		// maximize behave normally.
		if os.Getenv("GDK_BACKEND") == "" && os.Getenv("WAYLAND_DISPLAY") != "" && os.Getenv("DISPLAY") != "" {
			_ = os.Setenv("GDK_BACKEND", "x11")
		}
	}

	app := NewApp(runtimeContext.Backend)

	// Wails v3 creates the application before windows and event loops, but the
	// asset handler is supplied at creation time while several HTTP callbacks
	// need to reach the running app. The variable is captured by those
	// closures and is assigned before any request can arrive.
	var wailsApp *application.App

	// Build the HTTP handler that serves both the embedded frontend assets and
	// the /api/* routes. This is identical to what the server mode uses, which
	// means the React app runs without any code changes in the desktop window.
	apiHandler, err := httpapi.NewMux(httpapi.Options{
		Root:              runtimeContext.Root,
		LaunchScope:       runtimeContext.Root.Scope,
		GlobalLocatorPath: runtimeContext.GlobalLocatorPath,
		// Keep Wails-bound mutations pointed at the workspace the user selects
		// in-place. Without this the desktop bindings keep writing to the
		// launch-time root after a workspace switch.
		OnRootChanged: func(root workspace.Root) {
			app.backend.SetRoot(root)
		},
		// Stop quits the Wails window from within the HTTP API (e.g. when the
		// user selects a different workspace and the app needs to restart).
		Stop: func() error {
			if wailsApp != nil {
				wailsApp.Quit()
			}
			return nil
		},
	})
	if err != nil {
		return err
	}

	if runtime.GOOS == "linux" {
		// GNOME/Wayland often resolves taskbar icons from .desktop metadata.
		// Best-effort local desktop integration keeps command-line launches branded.
		_ = ensureLinuxDesktopIntegration(linuxWindowIcon())
	}

	wailsApp = application.New(application.Options{
		Name:        "Flow",
		Description: "Flow workspace tool",
		// Linux window managers and taskbars read the branded icon from here.
		// macOS and Windows keep using their bundle/manifest icons.
		Icon: linuxWindowIcon(),
		// Bind exposes App methods to the frontend via the Wails JS bridge.
		// The React app uses HTTP calls for most reads, but file uploads and
		// document/graph mutations go through these bindings.
		Services: []application.Service{application.NewService(&app)},
		Assets: application.AssetOptions{
			// The httpapi handler serves both the SPA assets and /api/* routes,
			// so Wails acts purely as the window host.
			Handler: apiHandler,
		},
		Linux: application.LinuxOptions{
			// ProgramName helps GNOME/KDE match window grouping and launcher icons.
			ProgramName: "flow",
		},
		Mac: application.MacOptions{
			// Closing the Flow window ends desktop mode instead of leaving a
			// headless process running.
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	// Set the macOS Dock / window-switcher icon from the embedded PNG once the
	// application has started. This is required when the app runs as a raw
	// binary (not a .app bundle), where macOS has no Info.plist / .icns to
	// source the icon from. It is harmless when running inside a bundle — the
	// bundle icon remains the canonical source and this just reinforces it.
	wailsApp.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		applyMacOSDockIcon()
		// WebKitGTK consumes touchpad pinch as page zoom; forward it to the
		// canvas zoom instead. No-op off Linux/GTK.
		installPinchZoomHook()
	})

	// Expose the window quit to non-HTTP callers (the CLI child's signal
	// handler) so SIGTERM triggers a graceful quit and deferred cleanup runs.
	RegisterDesktopShutdown(func() {
		wailsApp.Quit()
	})

	// The asset server serves the SPA at "/" and the /api/* routes, so the
	// window needs no explicit URL.
	windowOptions := application.WebviewWindowOptions{
		Title:     "Flow",
		Width:     1280,
		Height:    800,
		MinWidth:  800,
		MinHeight: 600,
	}
	if runtime.GOOS == "linux" {
		// GTK's client-side title bar ignores maximize on some multi-monitor
		// setups after the window leaves its original monitor. Draw the title
		// strip in the app instead and drive minimize / maximize / close through
		// Wails, which clears size constraints before maximizing.
		windowOptions.Frameless = true
	}
	win := wailsApp.Window.NewWithOptions(windowOptions)

	if runtime.GOOS == "linux" {
		// GTK/Wayland can leave a window's top edge (the native title bar)
		// above the monitor work area after moving to an extended monitor with
		// a different scale or resolution, so the user cannot grab the header
		// to move the window back. Pull a normal window back on startup, focus,
		// move, and resize so its top strip stays reachable.
		keepReachableNow := func() {
			if win.IsMaximised() || win.IsFullscreen() {
				return
			}
			bounds := win.Bounds()
			if bounds.Width <= 0 || bounds.Height <= 0 {
				return
			}
			screens := wailsApp.Screen.GetAll()
			areas := make([]windowRect, 0, len(screens))
			for _, screen := range screens {
				area := screen.WorkArea
				if area.Width <= 0 || area.Height <= 0 {
					area = screen.Bounds
				}
				areas = append(areas, windowRect{X: area.X, Y: area.Y, Width: area.Width, Height: area.Height})
			}
			windowBox := windowRect{X: bounds.X, Y: bounds.Y, Width: bounds.Width, Height: bounds.Height}
			area, ok := pickWindowWorkArea(windowBox, areas)
			// If the cached screen list is stale (for example a monitor was
			// connected after launch), the window may not overlap any cached
			// area. Ask the window for its current monitor instead of snapping
			// it onto an old monitor.
			if !ok || rectIntersectionArea(windowBox, area) == 0 {
				if current, err := win.GetScreen(); err == nil && current != nil {
					currentArea := current.WorkArea
					if currentArea.Width <= 0 || currentArea.Height <= 0 {
						currentArea = current.Bounds
					}
					if currentArea.Width > 0 && currentArea.Height > 0 {
						area = windowRect{X: currentArea.X, Y: currentArea.Y, Width: currentArea.Width, Height: currentArea.Height}
						ok = true
					}
				}
			}
			if !ok {
				return
			}
			x, y, moved := keepWindowReachable(windowBox, area)
			if moved {
				win.SetPosition(x, y)
			}
		}
		keepReachable := func(*application.WindowEvent) {
			go keepReachableNow()
		}
		// Linux/GTK emits the platform-specific move/resize event IDs. The
		// common aliases are not mapped to them by Wails.
		for _, eventType := range []events.WindowEventType{
			events.Linux.WindowDidMove,
			events.Linux.WindowDidResize,
			events.Linux.WindowFocusIn,
			events.Common.WindowUnMaximise,
			events.Common.WindowMaximise,
		} {
			win.OnWindowEvent(eventType, keepReachable)
		}
		// Also check once after the first frame, when GTK has mapped the window
		// and the real monitor work area is known.
		wailsApp.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
			go func() {
				time.Sleep(250 * time.Millisecond)
				keepReachableNow()
			}()
		})
	}

	return wailsApp.Run()
}
