package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestUpdateDocumentRejectsAStaleBaseAndAcceptsTheCurrentOne pins the stale-base
// guard at the HTTP boundary: a save that declares the version it was based on is
// refused with 409 when another writer has committed since, instead of silently
// reverting that commit (the lost home.md write of 2026-09-27), while a save
// that declares the version the API just handed out succeeds.
//
// It is the transport half of the store's guard: the store can only enforce a
// precondition the client declares, so the patch field and the status the client
// branches on are part of the contract, not internal details.
func TestUpdateDocumentRejectsAStaleBaseAndAcceptsTheCurrentOne(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	created := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPost, "/api/documents", map[string]any{
		"type":        "note",
		"featureSlug": "execution",
		"fileName":    "stale-base",
		"id":          "note-stale-base",
		"graph":       "execution",
		"title":       "Stale base",
		"body":        "# Stale base\n",
	})
	if created.ID != "note-stale-base" {
		t.Fatalf("created = %#v", created)
	}
	if created.UpdatedAt == "" {
		t.Fatal("created.UpdatedAt is empty; clients have no base to declare")
	}

	// A save declaring a snapshot from long before the live row is the stale
	// editor's save: it must be refused, and the stored content must survive.
	staleStatus, staleBody := putDocument(t, handler, "note-stale-base", map[string]any{
		"title":         "Stale base overwritten",
		"baseUpdatedAt": "2026-01-01T00:00:00Z",
	})
	if staleStatus != http.StatusConflict {
		t.Fatalf("stale base status = %d (%s), want %d", staleStatus, staleBody, http.StatusConflict)
	}
	if !bytes.Contains([]byte(staleBody), []byte("document conflict")) {
		t.Fatalf("stale base error = %q, want it to identify the conflict", staleBody)
	}

	live := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/note-stale-base")
	if live.Title != "Stale base" {
		t.Fatalf("live title = %q, want the rejected save to have changed nothing", live.Title)
	}

	// Echoing back the timestamp the API just gave out is not a conflict: the
	// guard compares at the precision clients are handed, so a save based on the
	// current version always lands.
	baseStatus, baseBody := putDocument(t, handler, "note-stale-base", map[string]any{
		"title":         "Stale base renamed",
		"baseUpdatedAt": live.UpdatedAt,
	})
	if baseStatus != http.StatusOK {
		t.Fatalf("current base status = %d (%s), want %d", baseStatus, baseBody, http.StatusOK)
	}

	saved := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/note-stale-base")
	if saved.Title != "Stale base renamed" {
		t.Fatalf("saved title = %q, want %q", saved.Title, "Stale base renamed")
	}
}

// TestUpdateHomeRejectsAStaleBase covers the home document, which is the write
// that was actually lost: home has its own endpoint, so the guard has to be
// wired there too or the desktop app keeps reverting another writer's home.
func TestUpdateHomeRejectsAStaleBase(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	home := performJSONRequestWithBody[HomeResponse](t, handler, http.MethodPut, "/api/home", map[string]any{
		"title": "Workspace Home",
		"body":  "# Workspace Home\n",
	})
	if home.UpdatedAt == "" {
		t.Fatal("home.UpdatedAt is empty; clients have no base to declare")
	}

	// A save from before the commit above (the desktop app holding an older home
	// in memory) is refused.
	staleStatus, staleBody := putHome(t, handler, map[string]any{
		"title":         "Stale Home",
		"body":          "# Stale Home\n",
		"baseUpdatedAt": "2026-01-01T00:00:00Z",
	})
	if staleStatus != http.StatusConflict {
		t.Fatalf("stale base status = %d (%s), want %d", staleStatus, staleBody, http.StatusConflict)
	}

	live := performJSONRequest[HomeResponse](t, handler, http.MethodGet, "/api/home")
	if live.Title != "Workspace Home" {
		t.Fatalf("live home title = %q, want the rejected save to have changed nothing", live.Title)
	}

	// The current base is accepted, and the reloaded response advances it.
	updated := performJSONRequestWithBody[HomeResponse](t, handler, http.MethodPut, "/api/home", map[string]any{
		"title":         "Renamed Home",
		"body":          "# Renamed Home\n",
		"baseUpdatedAt": live.UpdatedAt,
	})
	if updated.Title != "Renamed Home" {
		t.Fatalf("updated.Title = %q, want Renamed Home", updated.Title)
	}
	if updated.UpdatedAt == "" {
		t.Fatal("updated.UpdatedAt is empty, want the save to hand clients the next base")
	}
}

// TestUpdateDocumentRejectsAMalformedBase keeps a declared precondition from
// failing open: a timestamp the store cannot parse must be an error, never a
// silently unguarded write.
func TestUpdateDocumentRejectsAMalformedBase(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	status, body := putDocument(t, handler, "note-1", map[string]any{
		"title":         "Renamed",
		"baseUpdatedAt": "yesterday",
	})
	if status != http.StatusBadRequest {
		t.Fatalf("malformed base status = %d (%s), want %d", status, body, http.StatusBadRequest)
	}
}

func putDocument(t *testing.T, handler http.Handler, documentID string, body map[string]any) (int, string) {
	t.Helper()

	return performRawJSONRequest(t, handler, http.MethodPut, "/api/documents/"+documentID, body)
}

func putHome(t *testing.T, handler http.Handler, body map[string]any) (int, string) {
	t.Helper()

	return performRawJSONRequest(t, handler, http.MethodPut, "/api/home", body)
}

// performRawJSONRequest issues a JSON request and returns the status and body
// verbatim, for the cases that assert on a failure instead of decoding a
// success payload.
func performRawJSONRequest(t *testing.T, handler http.Handler, method string, path string, body any) (int, string) {
	t.Helper()

	data, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("json.Marshal() error = %v", err)
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(method, path, bytes.NewReader(data))
	request.Header.Set("Content-Type", "application/json")
	handler.ServeHTTP(recorder, request)

	responseBody, _ := io.ReadAll(recorder.Body)

	return recorder.Code, string(responseBody)
}
