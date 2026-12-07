//go:build wails && linux && cgo

package desktop

/*
#cgo pkg-config: gtk+-3.0 webkit2gtk-4.1
#cgo CFLAGS: -Wno-deprecated-declarations

// The implementation lives in pinch/pinch_linux.c so the GTK regression
// harness can compile exactly the same code outside cgo.
#include "pinch/pinch_linux.c"
*/
import "C"

// installPinchZoomHook routes touchpad pinch gestures to the canvas instead of
// the WebKit page zoom. It must run on the GTK main thread, which is where
// Wails dispatches ApplicationStarted.
func installPinchZoomHook() {
	C.flow_install_pinch_hook()
}
