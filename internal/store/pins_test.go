package store

import (
	"encoding/json"
	"path/filepath"
	"testing"
	"time"
)

func openPinsStore(t *testing.T) *Store {
	t.Helper()
	path := filepath.Join(t.TempDir(), ".flow", "flow.db")
	database, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })
	return database
}

func createPinnedTestDocument(t *testing.T, database *Store, id string, body string) {
	t.Helper()
	_, err := database.CreateDocument(Document{
		ID:            id,
		Type:          "note",
		FeatureSlug:   "notes",
		Graph:         "notes",
		Title:         "Pinned test",
		Description:   "",
		BodyJSON:      body,
		ContentFormat: "blocks",
		CreatedAt:     time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC),
		UpdatedAt:     time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
}

const pinnedTestBody = `[{"type":"paragraph","data":{"text":"First"},"tunes":{"flowBlock":{"blockId":"block-a","createdAt":"2026-12-01T09:00:00Z"}}},{"type":"paragraph","data":{"text":"Second"},"tunes":{"flowBlock":{"blockId":"block-b","createdAt":"2026-12-02T10:00:00Z"}}}]`

func TestPinBlockUpsertsAndLists(t *testing.T) {
	database := openPinsStore(t)
	createPinnedTestDocument(t, database, "notes/pinned", pinnedTestBody)

	if err := database.PinBlock("notes/pinned", "block-b", time.Now()); err != nil {
		t.Fatalf("PinBlock() error = %v", err)
	}
	if err := database.PinBlock("notes/pinned", "block-b", time.Now()); err != nil {
		t.Fatalf("re-PinBlock() error = %v", err)
	}

	ids, err := database.PinnedBlockIDs("notes/pinned")
	if err != nil {
		t.Fatalf("PinnedBlockIDs() error = %v", err)
	}
	if len(ids) != 1 || ids[0] != "block-b" {
		t.Fatalf("PinnedBlockIDs() = %v, want [block-b]", ids)
	}

	pins, err := database.ListPins()
	if err != nil {
		t.Fatalf("ListPins() error = %v", err)
	}
	if len(pins) != 1 {
		t.Fatalf("ListPins() len = %d, want 1", len(pins))
	}
	if pins[0].Title != "Pinned test" || pins[0].Graph != "notes" {
		t.Fatalf("ListPins() row = %+v, want document metadata", pins[0])
	}
	if pins[0].BodyJSON != pinnedTestBody {
		t.Fatalf("ListPins() body was not joined from the document")
	}
}

func TestUnpinBlockIsIdempotent(t *testing.T) {
	database := openPinsStore(t)
	createPinnedTestDocument(t, database, "notes/pinned", pinnedTestBody)
	if err := database.PinBlock("notes/pinned", "block-a", time.Now()); err != nil {
		t.Fatalf("PinBlock() error = %v", err)
	}

	removed, err := database.UnpinBlock("notes/pinned", "block-a")
	if err != nil || !removed {
		t.Fatalf("UnpinBlock() = %v, %v; want true, nil", removed, err)
	}
	removed, err = database.UnpinBlock("notes/pinned", "block-a")
	if err != nil || removed {
		t.Fatalf("second UnpinBlock() = %v, %v; want false, nil", removed, err)
	}
}

func TestDeleteDocumentRemovesItsPins(t *testing.T) {
	database := openPinsStore(t)
	createPinnedTestDocument(t, database, "notes/pinned", pinnedTestBody)
	if err := database.PinBlock("notes/pinned", "block-a", time.Now()); err != nil {
		t.Fatalf("PinBlock() error = %v", err)
	}

	if err := database.DeleteDocument("notes/pinned"); err != nil {
		t.Fatalf("DeleteDocument() error = %v", err)
	}

	pins, err := database.ListPins()
	if err != nil {
		t.Fatalf("ListPins() error = %v", err)
	}
	if len(pins) != 0 {
		t.Fatalf("ListPins() after delete = %+v, want empty", pins)
	}
}

// A v7 database has blocks without tune metadata. Opening it must add
// `tunes.flowBlock` to those blocks (id + document creation time), preserve
// values that already exist, and leave markdown bodies untouched.
func TestVersion8BackfillsBlockMetadata(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".flow", "flow.db")
	database, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	createPinnedTestDocument(t, database, "notes/legacy", `[{"type":"paragraph","data":{"text":"Legacy"}}]`)

	// Rewind to v7 and strip the metadata so the migration has work to do,
	// mirroring a database written before this feature existed.
	if _, err := database.DB().Exec(`DROP TABLE pinned_blocks`); err != nil {
		t.Fatalf("drop pinned_blocks: %v", err)
	}
	if _, err := database.DB().Exec(
		`UPDATE documents SET body_json = ? WHERE id = ?`,
		`[{"type":"paragraph","data":{"text":"Legacy"}}]`,
		"notes/legacy",
	); err != nil {
		t.Fatalf("strip metadata: %v", err)
	}
	if _, err := database.DB().Exec(`DELETE FROM schema_migrations WHERE version > 7`); err != nil {
		t.Fatalf("rewind migrations: %v", err)
	}
	if _, err := database.DB().Exec(`INSERT INTO schema_migrations(version, applied_at) VALUES(7, '2026-01-01T00:00:00Z')`); err != nil {
		t.Fatalf("record version 7: %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("reopen Open() error = %v", err)
	}
	defer func() { _ = reopened.Close() }()

	document, err := reopened.GetDocument("notes/legacy")
	if err != nil {
		t.Fatalf("GetDocument() error = %v", err)
	}
	var blocks []map[string]any
	if err := json.Unmarshal([]byte(document.BodyJSON), &blocks); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	tunes, ok := blocks[0]["tunes"].(map[string]any)
	if !ok {
		t.Fatalf("tunes missing after migration: %v", blocks[0])
	}
	metadata, ok := tunes["flowBlock"].(map[string]any)
	if !ok {
		t.Fatalf("flowBlock tune missing after migration: %v", tunes)
	}
	blockID, _ := metadata["blockId"].(string)
	if blockID == "" {
		t.Fatalf("blockId missing after migration: %v", metadata)
	}
	createdAt, _ := metadata["createdAt"].(string)
	if createdAt == "" {
		t.Fatalf("createdAt missing after migration: %v", metadata)
	}

	// A doc that already carries metadata must keep its identity on a re-run.
	if _, err := reopened.DB().Exec(`UPDATE documents SET body_json = ? WHERE id = ?`, document.BodyJSON, "notes/legacy"); err != nil {
		t.Fatalf("rewrite body: %v", err)
	}
	if err := reopened.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}
	again, err := Open(path)
	if err != nil {
		t.Fatalf("third Open() error = %v", err)
	}
	defer func() { _ = again.Close() }()
	unchanged, err := again.GetDocument("notes/legacy")
	if err != nil {
		t.Fatalf("GetDocument() after third open error = %v", err)
	}
	if unchanged.BodyJSON != document.BodyJSON {
		t.Fatalf("block metadata changed on re-open")
	}
}
