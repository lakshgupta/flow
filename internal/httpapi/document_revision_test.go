package httpapi

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
)

func TestDocumentSnapshotsAndBaseRevisionConflict(t *testing.T) {
	t.Parallel()

	root := createHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	created := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPost, "/api/documents", map[string]any{
		"type":        "note",
		"featureSlug": "notes",
		"fileName":    "revision-review",
		"id":          "note-revision-review",
		"graph":       "notes",
		"title":       "Revision review",
		"body":        "# Revision review\n",
	})
	if created.Revision != 1 {
		t.Fatalf("created.Revision = %d, want 1", created.Revision)
	}

	updated := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPut, "/api/documents/note-revision-review", map[string]any{
		"title":        "Updated by CLI",
		"baseRevision": created.Revision,
	})
	if updated.Revision != 2 {
		t.Fatalf("updated.Revision = %d, want 2", updated.Revision)
	}

	path := fmt.Sprintf("/api/document-snapshots?ids=%s",
		"note-revision-review,note-missing,note-1")
	snapshots := performJSONRequest[[]documentSnapshotResponse](t, handler, http.MethodGet, path)
	if len(snapshots) != 3 {
		t.Fatalf("snapshots = %#v, want three entries", snapshots)
	}
	if snapshots[0].ID != "note-revision-review" || !snapshots[0].Exists || snapshots[0].Revision != 2 {
		t.Fatalf("snapshots[0] = %#v, want existing revision 2", snapshots[0])
	}
	if snapshots[1].ID != "note-missing" || snapshots[1].Exists || snapshots[1].Revision != 0 {
		t.Fatalf("snapshots[1] = %#v, want missing document", snapshots[1])
	}
	if snapshots[2].ID != "note-1" || !snapshots[2].Exists || snapshots[2].Revision != 1 {
		t.Fatalf("snapshots[2] = %#v, want note-1 revision 1", snapshots[2])
	}

	// A stale revision base is rejected with 409 even when the timestamp base
	// would look current, and the newer title survives.
	staleStatus, staleBody := putDocument(t, handler, "note-revision-review", map[string]any{
		"title":         "Stale UI save",
		"baseRevision":  1,
		"baseUpdatedAt": created.UpdatedAt,
	})
	if staleStatus != http.StatusConflict {
		t.Fatalf("stale baseRevision status = %d (%s), want 409", staleStatus, staleBody)
	}
	if !bytes.Contains([]byte(staleBody), []byte("document conflict")) {
		t.Fatalf("stale baseRevision error = %q, want document conflict", staleBody)
	}
	live := performJSONRequest[DocumentResponse](t, handler, http.MethodGet, "/api/documents/note-revision-review")
	if live.Title != "Updated by CLI" || live.Revision != 2 {
		t.Fatalf("live = %#v, want rejected save to change nothing", live)
	}

	// The current revision base succeeds and advances the revision.
	saved := performJSONRequestWithBody[DocumentResponse](t, handler, http.MethodPut, "/api/documents/note-revision-review", map[string]any{
		"title":         "Kept UI draft",
		"baseRevision":  live.Revision,
		"baseUpdatedAt": live.UpdatedAt,
	})
	if saved.Revision != 3 || saved.Title != "Kept UI draft" {
		t.Fatalf("saved = %#v, want revision 3 with kept UI title", saved)
	}

	assertStatus(t, handler, http.MethodGet, "/api/document-snapshots", http.StatusBadRequest)
}

func TestHomeRevisionAndBaseRevisionConflict(t *testing.T) {
	t.Parallel()

	root := createGraphTreeHTTPAPITestWorkspace(t)
	handler, err := NewMux(Options{Root: root})
	if err != nil {
		t.Fatalf("NewMux() error = %v", err)
	}

	before := performJSONRequest[HomeResponse](t, handler, http.MethodGet, "/api/home")
	if before.Revision < 1 {
		t.Fatalf("home revision = %d, want at least 1", before.Revision)
	}

	updated := performJSONRequestWithBody[HomeResponse](t, handler, http.MethodPut, "/api/home", map[string]any{
		"title":        "CLI Home",
		"body":         "# CLI Home\n",
		"baseRevision": before.Revision,
	})
	if updated.Revision != before.Revision+1 {
		t.Fatalf("updated home revision = %d, want %d", updated.Revision, before.Revision+1)
	}

	staleStatus, staleBody := putHome(t, handler, map[string]any{
		"title":        "Stale Home",
		"body":         "# Stale Home\n",
		"baseRevision": before.Revision,
	})
	if staleStatus != http.StatusConflict {
		t.Fatalf("stale home revision status = %d (%s), want 409", staleStatus, staleBody)
	}
	live := performJSONRequest[HomeResponse](t, handler, http.MethodGet, "/api/home")
	if live.Title != "CLI Home" || live.Revision != updated.Revision {
		t.Fatalf("live home = %#v, want rejected save to change nothing", live)
	}

	snapshotRecorder, err := json.Marshal(updated)
	if err != nil {
		t.Fatalf("json.Marshal(home) error = %v", err)
	}
	if !bytes.Contains(snapshotRecorder, []byte(`"revision"`)) {
		t.Fatalf("home response JSON = %s, want revision field", snapshotRecorder)
	}
}
