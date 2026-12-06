package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const pinnedHTTPTestBody = `[{"type":"paragraph","data":{"text":"Pinned paragraph"},"tunes":{"flowBlock":{"blockId":"block-1","createdAt":"2026-12-01T09:00:00Z"}}}]`

func createPinnedHTTPDocument(t *testing.T, handler http.Handler) {
	t.Helper()
	writer := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/documents", strings.NewReader(`{
		"type":"note",
		"featureSlug":"notes",
		"fileName":"pinned-http",
		"id":"notes/pinned-http",
		"graph":"notes",
		"title":"Pinned HTTP",
		"blocks":`+pinnedHTTPTestBody+`
	}`))
	request.Header.Set("Content-Type", "application/json")
	handler.ServeHTTP(writer, request)
	if writer.Code != http.StatusOK && writer.Code != http.StatusCreated {
		t.Fatalf("create document status = %d, body = %s", writer.Code, writer.Body.String())
	}
}

func TestPinsAPIEndToEnd(t *testing.T) {
	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}
	createPinnedHTTPDocument(t, handler)

	writer := httptest.NewRecorder()
	handler.ServeHTTP(writer, httptest.NewRequest(http.MethodPost, "/api/pins", strings.NewReader(
		`{"documentId":"notes/pinned-http","blockId":"block-1"}`,
	)))
	if writer.Code != http.StatusOK {
		t.Fatalf("pin status = %d, body = %s", writer.Code, writer.Body.String())
	}

	writer = httptest.NewRecorder()
	handler.ServeHTTP(writer, httptest.NewRequest(http.MethodGet, "/api/pins?offset=0&limit=20", nil))
	if writer.Code != http.StatusOK {
		t.Fatalf("list pins status = %d, body = %s", writer.Code, writer.Body.String())
	}
	var page struct {
		Items []struct {
			DocumentID string `json:"documentId"`
			BlockID    string `json:"blockId"`
			Snippet    string `json:"snippet"`
			BlockType  string `json:"blockType"`
		} `json:"items"`
		Total int `json:"total"`
	}
	if err := json.Unmarshal(writer.Body.Bytes(), &page); err != nil {
		t.Fatalf("decode pins page: %v", err)
	}
	if page.Total != 1 || len(page.Items) != 1 {
		t.Fatalf("pins page = %+v, want one pin", page)
	}
	if page.Items[0].BlockID != "block-1" || page.Items[0].Snippet != "Pinned paragraph" || page.Items[0].BlockType != "paragraph" {
		t.Fatalf("pin row = %+v", page.Items[0])
	}

	writer = httptest.NewRecorder()
	handler.ServeHTTP(writer, httptest.NewRequest(http.MethodGet, "/api/pins?documentId=notes%2Fpinned-http", nil))
	if writer.Code != http.StatusOK {
		t.Fatalf("document pins status = %d, body = %s", writer.Code, writer.Body.String())
	}
	var documentPins struct {
		BlockIDs []string `json:"blockIds"`
	}
	if err := json.Unmarshal(writer.Body.Bytes(), &documentPins); err != nil {
		t.Fatalf("decode document pins: %v", err)
	}
	if len(documentPins.BlockIDs) != 1 || documentPins.BlockIDs[0] != "block-1" {
		t.Fatalf("document pins = %v", documentPins.BlockIDs)
	}

	writer = httptest.NewRecorder()
	handler.ServeHTTP(writer, httptest.NewRequest(
		http.MethodDelete,
		"/api/pins?documentId=notes%2Fpinned-http&blockId=block-1",
		nil,
	))
	if writer.Code != http.StatusOK {
		t.Fatalf("unpin status = %d, body = %s", writer.Code, writer.Body.String())
	}

	writer = httptest.NewRecorder()
	handler.ServeHTTP(writer, httptest.NewRequest(http.MethodGet, "/api/pins", nil))
	if writer.Code != http.StatusOK {
		t.Fatalf("list after unpin status = %d", writer.Code)
	}
	if err := json.Unmarshal(writer.Body.Bytes(), &page); err != nil {
		t.Fatalf("decode pins page after unpin: %v", err)
	}
	if page.Total != 0 {
		t.Fatalf("pins after unpin = %+v, want empty", page)
	}
}

func TestPinsAPIValidation(t *testing.T) {
	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}
	createPinnedHTTPDocument(t, handler)

	cases := []struct {
		name   string
		method string
		target string
		body   string
		want   int
	}{
		{name: "pin unknown block", method: http.MethodPost, target: "/api/pins", body: `{"documentId":"notes/pinned-http","blockId":"nope"}`, want: http.StatusNotFound},
		{name: "pin unknown document", method: http.MethodPost, target: "/api/pins", body: `{"documentId":"notes/nope","blockId":"block-1"}`, want: http.StatusNotFound},
		{name: "pin missing fields", method: http.MethodPost, target: "/api/pins", body: `{"documentId":""}`, want: http.StatusBadRequest},
		{name: "bad offset", method: http.MethodGet, target: "/api/pins?offset=-1", want: http.StatusBadRequest},
		{name: "bad limit", method: http.MethodGet, target: "/api/pins?limit=0", want: http.StatusBadRequest},
		{name: "unpin missing block", method: http.MethodDelete, target: "/api/pins?documentId=notes%2Fpinned-http", want: http.StatusBadRequest},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			writer := httptest.NewRecorder()
			handler.ServeHTTP(writer, httptest.NewRequest(testCase.method, testCase.target, strings.NewReader(testCase.body)))
			if writer.Code != testCase.want {
				t.Fatalf("status = %d, want %d, body = %s", writer.Code, testCase.want, writer.Body.String())
			}
		})
	}
}
