//go:build wails && linux && cgo

package desktop

/*
#cgo pkg-config: gtk+-3.0 webkit2gtk-4.1
#cgo CFLAGS: -Wno-deprecated-declarations

#include <gtk/gtk.h>
#include <webkit2/webkit2.h>
#include <stdio.h>
#include <stdlib.h>

// WebKitGTK handles touchpad pinch natively as page zoom and never delivers it
// to JavaScript, so the canvas zoom path cannot see the gesture. Handle the
// pinch on the WebKit widget before WebKit's own class handler runs, consume
// it so the page does not zoom, and forward each scale update to the frontend,
// which zooms the canvas at the pinch position instead.

static WebKitWebView* flow_pinch_view = NULL;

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

// flow_window_origin returns the origin of a GdkWindow inside the toplevel
// window. gdk_window_get_origin cannot be used instead: on Wayland toplevel
// windows report a zero origin while child windows report screen coordinates,
// which yields bogus offsets. GTK allocations, in contrast, are relative to the
// parent widget's GdkWindow, so the widget owning each window gives its offset.
static void flow_window_origin(GdkWindow* window, GdkWindow* toplevel_window,
	gint* origin_x, gint* origin_y) {
	*origin_x = 0;
	*origin_y = 0;
	if (window == NULL || toplevel_window == NULL || window == toplevel_window) {
		return;
	}
	gpointer user_data = NULL;
	gdk_window_get_user_data(window, &user_data);
	if (user_data == NULL || !GTK_IS_WIDGET(user_data)) {
		return;
	}
	GtkWidget* owner = GTK_WIDGET(user_data);
	GtkAllocation allocation;
	gtk_widget_get_allocation(owner, &allocation);
	GtkWidget* parent = gtk_widget_get_parent(owner);
	GdkWindow* parent_window = parent != NULL ? gtk_widget_get_window(parent) : NULL;
	gint parent_x = 0;
	gint parent_y = 0;
	flow_window_origin(parent_window, toplevel_window, &parent_x, &parent_y);
	*origin_x = allocation.x + parent_x;
	*origin_y = allocation.y + parent_y;
}

// flow_view_offset returns the webview's offset inside the toplevel window.
static void flow_view_offset(gint* offset_x, gint* offset_y) {
	GtkWidget* view_widget = GTK_WIDGET(flow_pinch_view);
	GtkAllocation allocation;
	gtk_widget_get_allocation(view_widget, &allocation);
	GtkWidget* parent = gtk_widget_get_parent(view_widget);
	GdkWindow* parent_window = parent != NULL ? gtk_widget_get_window(parent) : NULL;
	GtkWidget* toplevel = gtk_widget_get_toplevel(view_widget);
	GdkWindow* toplevel_window = toplevel != NULL ? gtk_widget_get_window(toplevel) : NULL;
	gint parent_x = 0;
	gint parent_y = 0;
	flow_window_origin(parent_window, toplevel_window, &parent_x, &parent_y);
	*offset_x = allocation.x + parent_x;
	*offset_y = allocation.y + parent_y;
}

// flow_translate_to_webview converts event-window coordinates into
// webview-relative coordinates. Wails draws window decorations and an optional
// menu bar outside the webview, so the two do not share an origin. When the
// event arrives on the webview's own window the coordinates already are
// webview-relative.
static void flow_translate_to_webview(GdkEvent* event, gdouble* x, gdouble* y) {
	GtkWidget* view_widget = GTK_WIDGET(flow_pinch_view);
	GdkWindow* event_window = gdk_event_get_window(event);
	GdkWindow* view_window = gtk_widget_get_window(view_widget);
	if (event_window == NULL || view_window == NULL || event_window == view_window) {
		return;
	}
	GtkWidget* toplevel = gtk_widget_get_toplevel(view_widget);
	GdkWindow* toplevel_window = toplevel != NULL ? gtk_widget_get_window(toplevel) : NULL;
	gint view_x = 0;
	gint view_y = 0;
	gint event_x = 0;
	gint event_y = 0;
	flow_view_offset(&view_x, &view_y);
	flow_window_origin(event_window, toplevel_window, &event_x, &event_y);
	*x -= view_x - event_x;
	*y -= view_y - event_y;
}

// Returning TRUE from this handler stops the event before WebKit's class
// handler, which is what would apply the page zoom.
static gboolean flow_on_pinch_event(GtkWidget* widget, GdkEvent* event, gpointer data) {
	if (event == NULL || event->type != GDK_TOUCHPAD_PINCH) {
		return GDK_EVENT_PROPAGATE;
	}

	GdkEventTouchpadPinch* pinch = &event->touchpad_pinch;
	if (getenv("FLOW_DEBUG_PINCH") != NULL) {
		fprintf(stderr, "[pinch] phase=%d scale=%f x=%f y=%f\n",
			pinch->phase, pinch->scale, pinch->x, pinch->y);
	}
	if (pinch->phase == GDK_TOUCHPAD_GESTURE_PHASE_UPDATE && pinch->scale > 0.0) {
		gdouble x = pinch->x;
		gdouble y = pinch->y;
		flow_translate_to_webview(event, &x, &y);
		flow_dispatch_pinch(flow_pinch_view, pinch->scale, x, y);
	}

	// Swallow every phase so the page never zooms.
	return GDK_EVENT_STOP;
}

// GDK window filters are deliberately not used here. Attaching one to the
// WebKit widget's GdkWindow makes WebKitGTK render an empty view, and GDK does
// not invoke the display-wide or toplevel filters for pinch on Wayland. An
// "event" handler on the widget runs before WebKit's class handler, so it can
// still stop the page zoom.
static void flow_install_pinch_handler(GtkWidget* widget) {
	if (g_object_get_data(G_OBJECT(widget), "flow-pinch-handler") != NULL) {
		return;
	}
	g_object_set_data(G_OBJECT(widget), "flow-pinch-handler", GINT_TO_POINTER(1));
	g_signal_connect(widget, "event", G_CALLBACK(flow_on_pinch_event), NULL);
}

static gboolean flow_install_pinch_hook_once(void) {
	GList* toplevels = gtk_window_list_toplevels();
	gboolean installed = FALSE;
	for (GList* item = toplevels; item != NULL && !installed; item = item->next) {
		GtkWidget* window = GTK_WIDGET(item->data);
		WebKitWebView* web_view = flow_find_web_view(window);
		if (web_view == NULL) {
			continue;
		}
		GtkWidget* widget = GTK_WIDGET(web_view);
		flow_pinch_view = web_view;
		flow_install_pinch_handler(widget);
		if (getenv("FLOW_DEBUG_PINCH") != NULL) {
			gint offset_x = 0;
			gint offset_y = 0;
			flow_view_offset(&offset_x, &offset_y);
			GtkAllocation allocation;
			gtk_widget_get_allocation(widget, &allocation);
			fprintf(stderr, "[pinch] hook installed offset=%d,%d size=%dx%d\n",
				offset_x, offset_y, allocation.width, allocation.height);
		}
		installed = TRUE;
	}
	g_list_free(toplevels);
	return installed;
}

static gboolean flow_retry_pinch_hook(gpointer data) {
	static int attempts = 0;
	if (flow_install_pinch_hook_once()) {
		return G_SOURCE_REMOVE;
	}
	if (++attempts >= 50) {
		if (getenv("FLOW_DEBUG_PINCH") != NULL) {
			fprintf(stderr, "[pinch] no webview found; giving up\n");
		}
		return G_SOURCE_REMOVE;
	}
	return G_SOURCE_CONTINUE;
}

static void flow_install_pinch_hook(void) {
	// Escape hatch for diagnosing rendering or input issues in the desktop app.
	if (getenv("FLOW_DISABLE_PINCH") != NULL) {
		return;
	}
	if (flow_install_pinch_hook_once()) {
		return;
	}
	// ApplicationStarted can run before Wails has created the window.
	g_timeout_add(100, flow_retry_pinch_hook, NULL);
}
*/
import "C"

// installPinchZoomHook routes touchpad pinch gestures to the canvas instead of
// the WebKit page zoom. It must run on the GTK main thread, which is where
// Wails dispatches ApplicationStarted.
func installPinchZoomHook() {
	C.flow_install_pinch_hook()
}
