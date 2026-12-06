package core

import (
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/lex/flow/internal/store"
)

func pinsTestStorePath(t *testing.T) string {
	t.Helper()
	return filepath.Join(t.TempDir(), ".flow", "config", "flow.db")
}

func createPinsTestDocument(t *testing.T, storePath string, id string, title string, createdAt time.Time, body string) {
	t.Helper()
	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	defer func() { _ = database.Close() }()
	if _, err := database.CreateDocument(store.Document{
		ID:            id,
		Type:          "note",
		FeatureSlug:   "notes",
		Graph:         "notes",
		Title:         title,
		BodyJSON:      body,
		ContentFormat: "blocks",
		CreatedAt:     createdAt,
		UpdatedAt:     createdAt,
	}); err != nil {
		t.Fatalf("CreateDocument(%s) error = %v", id, err)
	}
}

func pinTestBody(blockID string, createdAt string, text string) string {
	return `[{"type":"paragraph","data":{"text":"` + text + `"},"tunes":{"flowBlock":{"blockId":"` + blockID + `","createdAt":"` + createdAt + `"}}}]`
}

func TestListPinnedBlocksOrdersByBlockCreationAndPaginates(t *testing.T) {
	storePath := pinsTestStorePath(t)
	createPinsTestDocument(t, storePath, "notes/older", "Older note", time.Date(2026, 11, 1, 8, 0, 0, 0, time.UTC),
		pinTestBody("older-block", "2026-11-01T08:00:00Z", "Older text"))
	createPinsTestDocument(t, storePath, "notes/newer", "Newer note", time.Date(2026, 12, 2, 8, 0, 0, 0, time.UTC),
		pinTestBody("newer-block", "2026-12-02T08:00:00Z", "Newer text"))

	if err := PinBlock(storePath, "notes/older", "older-block"); err != nil {
		t.Fatalf("PinBlock(older) error = %v", err)
	}
	if err := PinBlock(storePath, "notes/newer", "newer-block"); err != nil {
		t.Fatalf("PinBlock(newer) error = %v", err)
	}

	first, err := ListPinnedBlocks(storePath, 0, 1)
	if err != nil {
		t.Fatalf("ListPinnedBlocks() error = %v", err)
	}
	if first.Total != 2 || len(first.Items) != 1 {
		t.Fatalf("first page = %+v, want total 2 and one item", first)
	}
	if first.Items[0].BlockID != "newer-block" {
		t.Fatalf("first item = %q, want newest block first", first.Items[0].BlockID)
	}
	if first.Items[0].DocumentTitle != "Newer note" || first.Items[0].Snippet != "Newer text" {
		t.Fatalf("first item metadata = %+v", first.Items[0])
	}

	second, err := ListPinnedBlocks(storePath, 1, 1)
	if err != nil {
		t.Fatalf("ListPinnedBlocks(offset 1) error = %v", err)
	}
	if len(second.Items) != 1 || second.Items[0].BlockID != "older-block" {
		t.Fatalf("second page = %+v, want older block", second)
	}

	empty, err := ListPinnedBlocks(storePath, 10, 5)
	if err != nil {
		t.Fatalf("ListPinnedBlocks(past end) error = %v", err)
	}
	if len(empty.Items) != 0 || empty.Total != 2 || empty.Offset != 2 {
		t.Fatalf("past-end page = %+v, want empty items clamped to total", empty)
	}
}

func TestPinBlockRejectsUnknownBlock(t *testing.T) {
	storePath := pinsTestStorePath(t)
	createPinsTestDocument(t, storePath, "notes/pinned", "Note", time.Now(),
		pinTestBody("known", "2026-12-01T09:00:00Z", "Text"))

	if err := PinBlock(storePath, "notes/pinned", "missing"); !errors.Is(err, ErrPinnedBlockNotFound) {
		t.Fatalf("PinBlock(unknown block) error = %v, want ErrPinnedBlockNotFound", err)
	}
	if err := PinBlock(storePath, "notes/missing", "known"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("PinBlock(unknown document) error = %v, want store.ErrNotFound", err)
	}
}

func TestListPinnedBlocksPrunesDeletedBlocks(t *testing.T) {
	storePath := pinsTestStorePath(t)
	createPinsTestDocument(t, storePath, "notes/pinned", "Note", time.Now(),
		pinTestBody("gone", "2026-12-01T09:00:00Z", "Text"))
	if err := PinBlock(storePath, "notes/pinned", "gone"); err != nil {
		t.Fatalf("PinBlock() error = %v", err)
	}

	database, err := store.Open(storePath)
	if err != nil {
		t.Fatalf("store.Open() error = %v", err)
	}
	document, err := database.GetDocument("notes/pinned")
	if err != nil {
		t.Fatalf("GetDocument() error = %v", err)
	}
	document.BodyJSON = `[{"type":"paragraph","data":{"text":"Replaced"}}]`
	document.UpdatedAt = time.Now()
	if _, err := database.UpdateDocument(document); err != nil {
		t.Fatalf("UpdateDocument() error = %v", err)
	}
	_ = database.Close()

	page, err := ListPinnedBlocks(storePath, 0, 20)
	if err != nil {
		t.Fatalf("ListPinnedBlocks() error = %v", err)
	}
	if page.Total != 0 || len(page.Items) != 0 {
		t.Fatalf("page = %+v, want stale pin pruned", page)
	}

	ids, err := PinnedBlockIDs(storePath, "notes/pinned")
	if err != nil {
		t.Fatalf("PinnedBlockIDs() error = %v", err)
	}
	if len(ids) != 0 {
		t.Fatalf("PinnedBlockIDs() = %v, want the stale pin removed", ids)
	}
}
