package httpapi

import (
	"bufio"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// readSSEEvents consumes an SSE response until the stream ends or the
// deadline passes, returning every `event: X\ndata: Y` pair in order.
func readSSEEvents(t *testing.T, recorder *httptest.ResponseRecorder, timeout time.Duration) []struct {
	Event string
	Data  string
} {
	t.Helper()

	recorder.Flush()
	deadline := time.Now().Add(timeout)
	var events []struct {
		Event string
		Data  string
	}
	scanner := bufio.NewScanner(recorder.Body)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)

	// Streaming recorder bodies block on read when no more data is written;
	// scan in a goroutine and stop at the deadline.
	done := make(chan struct{})
	go func() {
		defer close(done)
		var event, data string
		for scanner.Scan() {
			line := scanner.Text()
			switch {
			case strings.HasPrefix(line, "event: "):
				event = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: "):
				data = strings.TrimPrefix(line, "data: ")
			case line == "" && event != "":
				events = append(events, struct {
					Event string
					Data  string
				}{Event: event, Data: data})
				event, data = "", ""
			}
		}
	}()

	for {
		select {
		case <-done:
			return events
		case <-time.After(time.Until(deadline)):
			return events
		}
	}
}

func TestCommandRunStreamUnknownRunReturns404(t *testing.T) {
	handler, _ := newTaskfileEndpointTestHandler(t, "cmd-tf", taskfileEndpointBody)

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/command-runs/run-999/stream", nil))
	if recorder.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404, body = %s", recorder.Code, recorder.Body.String())
	}
}

func TestCommandRunStreamEmitsTerminalSnapshotAndCloses(t *testing.T) {
	handler, root := newTaskfileEndpointTestHandler(t, "cmd-tf", taskfileEndpointBody)

	start := performJSONRequestWithBody[commandRunStartResponse](t, handler, http.MethodPost, "/api/commands/cmd-tf/run", map[string]any{"task": ""})
	// Wait for the run to finish so the stream's first event is terminal.
	waitForTerminalRunStatus(t, handler, start.RunID)
	// Wait for the asynchronous output persistence so it cannot race the
	// temp-directory cleanup.
	waitForPersistedOutput(t, root, "hello-from-endpoint")

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/command-runs/"+start.RunID+"/stream", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}
	if contentType := recorder.Header().Get("Content-Type"); contentType != "text/event-stream" {
		t.Fatalf("content type = %q, want text/event-stream", contentType)
	}

	events := readSSEEvents(t, recorder, 2*time.Second)
	if len(events) == 0 {
		t.Fatal("stream closed without emitting any event")
	}
	first := events[0]
	if first.Event != "run" {
		t.Fatalf("first event = %q, want run", first.Event)
	}
	var payload commandRunStatusResponse
	if err := json.Unmarshal([]byte(first.Data), &payload); err != nil {
		t.Fatalf("decode SSE payload: %v", err)
	}
	if payload.RunID != start.RunID || payload.Status != "success" || payload.ExitCode != 0 {
		t.Fatalf("payload = %#v, want terminal success for %s", payload, start.RunID)
	}
	if !strings.Contains(payload.Output, "hello-from-endpoint") {
		t.Fatalf("payload output = %q, want captured echo output", payload.Output)
	}
}

func TestCommandRunStreamPushesLiveOutputWhileRunning(t *testing.T) {
	body := "version: '3'\n\ntasks:\n  default:\n    cmds:\n      - echo live-output-marker\n      - sleep 0.4\n"
	handler, _ := newTaskfileEndpointTestHandler(t, "cmd-tf-live", body)

	start := performJSONRequestWithBody[commandRunStartResponse](t, handler, http.MethodPost, "/api/commands/cmd-tf-live/run", map[string]any{"task": ""})

	// A real HTTP server keeps the streaming test race-free: an in-memory
	// ResponseRecorder is not safe to read while the handler goroutine
	// writes to it.
	server := httptest.NewServer(handler)
	defer server.Close()

	client := &http.Client{Timeout: 10 * time.Second}
	response, err := client.Get(server.URL + "/api/command-runs/" + start.RunID + "/stream")
	if err != nil {
		t.Fatalf("GET stream: %v", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("stream status = %d, want 200", response.StatusCode)
	}

	var snapshots []commandRunStatusResponse
	scanner := bufio.NewScanner(response.Body)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	var event, data string
	for scanner.Scan() {
		line := scanner.Text()
		switch {
		case strings.HasPrefix(line, "event: "):
			event = strings.TrimPrefix(line, "event: ")
		case strings.HasPrefix(line, "data: "):
			data = strings.TrimPrefix(line, "data: ")
		case line == "" && event == "run":
			var payload commandRunStatusResponse
			if json.Unmarshal([]byte(data), &payload) == nil {
				snapshots = append(snapshots, payload)
			}
			event, data = "", ""
		}
		if len(snapshots) > 0 && snapshots[len(snapshots)-1].Status != "running" {
			break
		}
	}

	if len(snapshots) < 2 {
		t.Fatalf("received %d snapshots, want at least 2 (running + terminal)", len(snapshots))
	}
	if snapshots[0].Status != "running" {
		t.Fatalf("first snapshot = %#v, want running", snapshots[0])
	}
	last := snapshots[len(snapshots)-1]
	if last.Status != "success" || !strings.Contains(last.Output, "live-output-marker") {
		t.Fatalf("last snapshot = %#v, want success with live output", last)
	}
}

func TestCommandRunStreamSnapshotsShareStatusShape(t *testing.T) {
	// The SSE payload decodes into the same shape as the polling endpoint so
	// clients can share one type across both transports.
	handler, root := newTaskfileEndpointTestHandler(t, "cmd-tf-shape", taskfileEndpointBody)
	start := performJSONRequestWithBody[commandRunStartResponse](t, handler, http.MethodPost, "/api/commands/cmd-tf-shape/run", map[string]any{"task": ""})
	waited := waitForTerminalRunStatus(t, handler, start.RunID)
	// Wait for the asynchronous OnComplete persistence so it cannot race the
	// test's temp-directory cleanup.
	waitForPersistedOutput(t, root, "hello-from-endpoint")

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/command-runs/"+start.RunID+"/stream", nil))
	events := readSSEEvents(t, recorder, 2*time.Second)
	if len(events) == 0 {
		t.Fatal("stream emitted no events")
	}
	var streamed taskRunStatusPayload
	if err := json.Unmarshal([]byte(events[0].Data), &streamed); err != nil {
		t.Fatalf("decode SSE payload: %v", err)
	}
	if streamed != waited {
		t.Fatalf("streamed snapshot = %#v, want identical to polled snapshot %#v", streamed, waited)
	}
}
