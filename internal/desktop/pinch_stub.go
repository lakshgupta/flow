//go:build !wails || !linux || !cgo

package desktop

// installPinchZoomHook is a no-op where there is no GTK WebKit widget to hook:
// the browser build already receives pinch as Ctrl+wheel, and the other desktop
// platforms let the WebView deliver it.
func installPinchZoomHook() {}
