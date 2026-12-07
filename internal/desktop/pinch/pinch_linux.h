#ifndef FLOW_PINCH_LINUX_H
#define FLOW_PINCH_LINUX_H

#include <gtk/gtk.h>

// flow_install_pinch_hook connects the touchpad pinch handler to the WebKit
// view inside the application's window and suppresses WebKit's page zoom.
// Must be called on the GTK main thread. No-op when no webview exists yet.
void flow_install_pinch_hook(void);

#endif
