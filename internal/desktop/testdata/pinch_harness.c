// Regression harness for the desktop pinch hook. It opens a real GTK window
// with a WebKitWebView, installs the production hook from
// pinch/pinch_linux.c, feeds it synthetic GDK_TOUCHPAD_PINCH events, and checks
// that each event is consumed and forwarded to the page with the same point.
//
// Exit codes: 0 pass, 1 failure, 77 no display (the Go test skips).

#include "pinch_linux.h"

#include <webkit2/webkit2.h>
#include <stdio.h>
#include <string.h>

static GtkWidget* harness_window = NULL;
static WebKitWebView* harness_view = NULL;

static gboolean pump(void) {
	while (gtk_events_pending()) {
		gtk_main_iteration_do(FALSE);
	}
	return TRUE;
}

static void pump_for_ms(int milliseconds) {
	gint64 deadline = g_get_monotonic_time() + milliseconds * 1000;
	while (g_get_monotonic_time() < deadline) {
		pump();
		g_usleep(10000);
	}
}

static void wait_for_ready(void) {
	gint64 deadline = g_get_monotonic_time() + 10 * G_USEC_PER_SEC;
	while (g_strcmp0(webkit_web_view_get_title(harness_view), "ready") != 0 &&
		g_get_monotonic_time() < deadline) {
		pump();
		g_usleep(10000);
	}
}

static gboolean send_pinch(double scale, double x, double y) {
	GdkWindow* window = gtk_widget_get_window(harness_window);
	if (window == NULL) {
		return FALSE;
	}
	GdkEvent* event = gdk_event_new(GDK_TOUCHPAD_PINCH);
	event->touchpad_pinch.window = g_object_ref(window);
	event->touchpad_pinch.send_event = TRUE;
	event->touchpad_pinch.time = GDK_CURRENT_TIME;
	event->touchpad_pinch.x = x;
	event->touchpad_pinch.y = y;
	event->touchpad_pinch.x_root = x;
	event->touchpad_pinch.y_root = y;
	event->touchpad_pinch.phase = GDK_TOUCHPAD_GESTURE_PHASE_UPDATE;
	event->touchpad_pinch.scale = scale;
	event->touchpad_pinch.n_fingers = 2;
	gboolean handled = gtk_widget_event(GTK_WIDGET(harness_view), event);
	gdk_event_free(event);
	return handled;
}

static int wait_for_title(const char* want) {
	gint64 deadline = g_get_monotonic_time() + 5 * G_USEC_PER_SEC;
	while (g_strcmp0(webkit_web_view_get_title(harness_view), want) != 0 &&
		g_get_monotonic_time() < deadline) {
		pump();
		g_usleep(10000);
	}
	return g_strcmp0(webkit_web_view_get_title(harness_view), want) == 0;
}

int main(void) {
	if (!gtk_init_check(NULL, NULL)) {
		fprintf(stderr, "SKIP: no GTK display\n");
		return 77;
	}

	harness_window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
	gtk_window_set_decorated(GTK_WINDOW(harness_window), FALSE);
	gtk_window_set_default_size(GTK_WINDOW(harness_window), 800, 600);
	harness_view = WEBKIT_WEB_VIEW(webkit_web_view_new());
	gtk_container_add(GTK_CONTAINER(harness_window), GTK_WIDGET(harness_view));

	const char* html =
		"<html><head><title>loading</title><script>"
		"window.__pinches = [];"
		"window.addEventListener('flow:canvas-pinch', function (e) {"
		"  window.__pinches.push(e.detail.scale + '@' + Math.round(e.detail.x) + ',' + Math.round(e.detail.y));"
		"  document.title = 'pinch:' + window.__pinches.join('|');"
		"});"
		"window.addEventListener('load', function () { document.title = 'ready'; });"
		"</script></head><body>pinch harness</body></html>";
	webkit_web_view_load_html(harness_view, html, NULL);
	gtk_widget_show_all(harness_window);

	wait_for_ready();
	if (g_strcmp0(webkit_web_view_get_title(harness_view), "ready") != 0) {
		fprintf(stderr, "FAIL: page did not load (title=%s)\n",
			webkit_web_view_get_title(harness_view));
		return 1;
	}

	flow_install_pinch_hook();

	gboolean first = send_pinch(1.25, 400, 300);
	gboolean second = send_pinch(1.5, 150, 120);

	const char* want = "pinch:1.25@400,300|1.5@150,120";
	int passed = 1;
	if (!first || !second) {
		fprintf(stderr, "FAIL: pinch event was not consumed (handled=%d,%d)\n",
			first, second);
		passed = 0;
	}
	if (!wait_for_title(want)) {
		fprintf(stderr, "FAIL: page received %s, want %s\n",
			webkit_web_view_get_title(harness_view), want);
		passed = 0;
	}
	if (webkit_web_view_get_zoom_level(harness_view) != 1.0) {
		fprintf(stderr, "FAIL: page zoom %f, want 1.0\n",
			webkit_web_view_get_zoom_level(harness_view));
		passed = 0;
	}

	printf("%s title=%s zoom=%.3f handled=%d,%d\n", passed ? "PASS" : "FAIL",
		webkit_web_view_get_title(harness_view),
		webkit_web_view_get_zoom_level(harness_view), first, second);
	return passed ? 0 : 1;
}
