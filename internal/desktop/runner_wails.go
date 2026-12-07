//go:build wails

package desktop

import (
	"runtime"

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
	wailsApp.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:     "Flow",
		Width:     1280,
		Height:    800,
		MinWidth:  800,
		MinHeight: 600,
	})

	return wailsApp.Run()
}
