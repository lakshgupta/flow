//go:build wails && linux && cgo

package desktop

/*
#cgo pkg-config: gtk+-3.0 webkit2gtk-4.1
#cgo CFLAGS: -Wno-deprecated-declarations

#include <gtk/gtk.h>
#include <webkit2/webkit2.h>

// WebKitGTK handles touchpad pinch natively as page zoom and never delivers it
// to JavaScript, so the canvas zoom path cannot see the gesture. Install a
// handler on the WebKit widget itself, consume the pinch so the page does not
// zoom, and forward each scale update to the frontend, which zooms the canvas
// at the pinch position instead.

static WebKitWebView* flow_find_web_view(GtkWidget* widget) {
	if (WEBKIT_IS_WEB_VIEW(widget)) {
		return WEBKIT_WEB_VIEW(widget);
	}
	if (GTK_IS_CONTAINER(widget)) {
		GList* children = gtk_container_get_children(GTK_CONTAINER(widget));
		for (GList* item = children; item != NULL; item = item->next) {
			WebKitWebView* found = flow_find_web_view(GTK_WIDGET(item->data));
			if (found != NULL) {
				g_list_free(children);
				return found;
			}
		}
		g_list_free(children);
	}
	return NULL;
}

static void flow_dispatch_pinch(WebKitWebView* web_view, gdouble scale, gdouble x, gdouble y) {
	gchar* script = g_strdup_printf(
		"window.dispatchEvent(new CustomEvent('flow:canvas-pinch',"
		"{detail:{scale:%g,x:%g,y:%g}}));",
		scale, x, y);
	webkit_web_view_evaluate_javascript(web_view, script, -1, NULL, NULL, NULL, NULL, NULL);
	g_free(script);
}

static gboolean flow_on_touchpad_pinch(GtkWidget* widget, GdkEvent* event, gpointer data) {
	if (event->type != GDK_TOUCHPAD_PINCH) {
		return GDK_EVENT_PROPAGATE;
	}

	GdkEventTouchpadPinch* pinch = &event->touchpad_pinch;
	if (pinch->phase == GDK_TOUCHPAD_GESTURE_PHASE_UPDATE && pinch->scale > 0.0) {
		gint origin_x = 0;
		gint origin_y = 0;
		GdkWindow* window = gtk_widget_get_window(widget);
		if (window != NULL) {
			gdk_window_get_origin(window, &origin_x, &origin_y);
		}
		flow_dispatch_pinch(
			WEBKIT_WEB_VIEW(widget),
			pinch->scale,
			pinch->x_root - origin_x,
			pinch->y_root - origin_y);
	}

	// Consume every phase so WebKit's native page zoom never runs.
	return GDK_EVENT_STOP;
}

static void flow_install_pinch_hook(void) {
	GList* toplevels = gtk_window_list_toplevels();
	for (GList* item = toplevels; item != NULL; item = item->next) {
		GtkWidget* window = GTK_WIDGET(item->data);
		WebKitWebView* web_view = flow_find_web_view(window);
		if (web_view == NULL) {
			continue;
		}
		GtkWidget* widget = GTK_WIDGET(web_view);
		gtk_widget_add_events(widget, GDK_TOUCHPAD_GESTURE_MASK);
		g_signal_connect(widget, "event", G_CALLBACK(flow_on_touchpad_pinch), NULL);
		// Undo any page zoom applied before the hook existed.
		webkit_web_view_set_zoom_level(web_view, 1.0);
		break;
	}
	g_list_free(toplevels);
}
*/
import "C"

// installPinchZoomHook routes touchpad pinch gestures to the canvas instead of
// the WebKit page zoom. It must run on the GTK main thread, which is where
// Wails dispatches ApplicationStarted.
func installPinchZoomHook() {
	C.flow_install_pinch_hook()
}
