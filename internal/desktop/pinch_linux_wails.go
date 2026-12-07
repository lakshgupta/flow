//go:build wails && linux && cgo

package desktop

/*
#cgo pkg-config: gtk+-3.0 webkit2gtk-4.1
#cgo CFLAGS: -Wno-deprecated-declarations

#include <gtk/gtk.h>
#include <webkit2/webkit2.h>
#include <cairo.h>
#include <stdio.h>
#include <stdlib.h>

// WebKitGTK handles touchpad pinch natively as page zoom and never delivers it
// to JavaScript, so the canvas zoom path cannot see the gesture. Remove pinch
// events at the GDK window level, before WebKit or any GTK gesture controller
// can see them, and forward each scale update to the frontend, which zooms the
// canvas at the pinch position instead.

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

// GDK runs window filters before it dispatches the event to GTK, so returning
// GDK_FILTER_REMOVE keeps WebKit's page zoom out of the picture entirely.
static GdkFilterReturn flow_on_pinch_event(GdkXEvent* xevent, GdkEvent* event, gpointer data) {
	if (event == NULL || event->type != GDK_TOUCHPAD_PINCH) {
		return GDK_FILTER_CONTINUE;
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

	// Swallow every phase so the window never page-zooms.
	return GDK_FILTER_REMOVE;
}

static void flow_add_pinch_filter(GdkWindow* window) {
	if (window == NULL) {
		return;
	}
	// gdk_window_add_filter has no de-duplication, and the webview usually
	// shares the toplevel window, so remember what has already been hooked.
	if (g_object_get_data(G_OBJECT(window), "flow-pinch-filter") != NULL) {
		return;
	}
	g_object_set_data(G_OBJECT(window), "flow-pinch-filter", GINT_TO_POINTER(1));
	gdk_window_add_filter(window, flow_on_pinch_event, NULL);
}

static int flow_snapshot_count = 0;

static void flow_snapshot_ready(GObject* source, GAsyncResult* result, gpointer data) {
	GError* error = NULL;
	cairo_surface_t* surface = webkit_web_view_get_snapshot_finish(WEBKIT_WEB_VIEW(source), result, &error);
	const char* path = (const char*)data;
	if (surface != NULL) {
		cairo_surface_write_to_png(surface, path);
		cairo_surface_destroy(surface);
	}
	fprintf(stderr, "[pinch] snapshot path=%s title=%s error=%s\n", path,
		webkit_web_view_get_title(WEBKIT_WEB_VIEW(source)),
		error != NULL ? error->message : "none");
	if (error != NULL) {
		g_error_free(error);
	}
}

static gboolean flow_take_snapshot(gpointer data) {
	const char* dir = getenv("FLOW_DEBUG_SNAPSHOT");
	if (dir == NULL) {
		return G_SOURCE_REMOVE;
	}
	gchar* path = g_strdup_printf("%s/snapshot-%d.png", dir, ++flow_snapshot_count);
	webkit_web_view_get_snapshot(WEBKIT_WEB_VIEW(data), WEBKIT_SNAPSHOT_REGION_VISIBLE,
		WEBKIT_SNAPSHOT_OPTIONS_NONE, NULL, flow_snapshot_ready, path);
	return G_SOURCE_REMOVE;
}

static void flow_on_load_changed(WebKitWebView* web_view, WebKitLoadEvent load_event, gpointer data) {
	if (getenv("FLOW_DEBUG_PINCH") != NULL) {
		fprintf(stderr, "[pinch] load-changed event=%d title=%s\n", load_event,
			webkit_web_view_get_title(web_view));
	}
	if (load_event == WEBKIT_LOAD_FINISHED) {
		g_timeout_add(2000, flow_take_snapshot, web_view);
	}
}

static gboolean flow_on_load_failed(WebKitWebView* web_view, WebKitLoadEvent load_event,
	const gchar* failing_uri, GError* error, gpointer data) {
	fprintf(stderr, "[pinch] load-failed uri=%s error=%s\n",
		failing_uri != NULL ? failing_uri : "(null)",
		error != NULL ? error->message : "(null)");
	return FALSE;
}

static void flow_on_web_process_terminated(WebKitWebView* web_view,
	WebKitWebProcessTerminationReason reason, gpointer data) {
	fprintf(stderr, "[pinch] web process terminated reason=%d\n", reason);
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
		if (getenv("FLOW_DEBUG_SNAPSHOT") != NULL) {
			g_signal_connect(web_view, "load-changed", G_CALLBACK(flow_on_load_changed), NULL);
			g_signal_connect(web_view, "load-failed", G_CALLBACK(flow_on_load_failed), NULL);
			g_signal_connect(web_view, "web-process-terminated",
				G_CALLBACK(flow_on_web_process_terminated), NULL);
			if (webkit_web_view_is_loading(web_view)) {
				g_message("already loading at hook install");
			}
			g_timeout_add(3000, flow_take_snapshot, web_view);
		}
		flow_add_pinch_filter(gtk_widget_get_window(widget));
		flow_add_pinch_filter(gdk_window_get_toplevel(gtk_widget_get_window(widget)));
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
