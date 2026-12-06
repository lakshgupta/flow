package store

import (
	"encoding/json"
	"path/filepath"
	"testing"
	"time"
)

func decodeBlocks(t *testing.T, body []byte) []map[string]any {
	t.Helper()
	var blocks []map[string]any
	if err := json.Unmarshal(body, &blocks); err != nil {
		t.Fatalf("decode blocks: %v", err)
	}
	return blocks
}

func listItemData(t *testing.T, block map[string]any) map[string]any {
	t.Helper()
	data, ok := block["data"].(map[string]any)
	if !ok {
		t.Fatalf("block data = %#v", block)
	}
	return data
}

func TestSplitLegacyListBlocks(t *testing.T) {
	body := []byte(`[
		{"type":"nested-list","data":{"style":"unordered","items":[
			{"content":"alpha","ordered":false,"items":[{"content":"beta","ordered":false,"items":[]}]},
			{"content":"gamma","ordered":false,"items":[]}
		]},"tunes":{"flowBlock":{"blockId":"old-list-id","createdAt":"2026-01-01T00:00:00Z"}}},
		{"type":"checklist","data":{"items":[
			{"text":"parent","checked":true,"items":[{"text":"child","checked":false,"items":[]}]}
		]}},
		{"type":"toggle-list","data":{"items":[
			{"content":"▸ Later","items":[{"content":"child","items":[]}]}
		]}}
	]`)

	split, changed, err := splitLegacyListBlocks(body, "2026-01-01T00:00:00Z")
	if err != nil {
		t.Fatalf("splitLegacyListBlocks() error = %v", err)
	}
	if !changed {
		t.Fatal("splitLegacyListBlocks() reported no change")
	}

	blocks := decodeBlocks(t, split)
	want := []struct {
		marker    string
		depth     int
		content   string
		checked   bool
		collapsed bool
	}{
		{"bullet", 0, "alpha", false, false},
		{"bullet", 1, "beta", false, false},
		{"bullet", 0, "gamma", false, false},
		{"check", 0, "parent", true, false},
		{"check", 1, "child", false, false},
		{"toggle", 0, "Later", false, true},
		{"toggle", 1, "child", false, false},
	}
	if len(blocks) != len(want) {
		t.Fatalf("blocks = %#v, want %d items", blocks, len(want))
	}
	for index, expected := range want {
		block := blocks[index]
		data := listItemData(t, block)
		if block["type"] != "list-item" || data["marker"] != expected.marker || data["depth"] != float64(expected.depth) || data["content"] != expected.content {
			t.Fatalf("block %d = %#v, want %+v", index, block, expected)
		}
		if expected.marker == "check" && data["checked"] != expected.checked {
			t.Fatalf("block %d checked = %v, want %v", index, data["checked"], expected.checked)
		}
		if expected.marker == "toggle" && data["collapsed"] != expected.collapsed {
			t.Fatalf("block %d collapsed = %v, want %v", index, data["collapsed"], expected.collapsed)
		}
	}

	// The first item keeps the old identity so a pin on the list follows it.
	firstTunes, _ := blocks[0]["tunes"].(map[string]any)
	firstMeta, _ := firstTunes["flowBlock"].(map[string]any)
	if firstMeta["blockId"] != "old-list-id" {
		t.Fatalf("first item tune = %#v, want old block id", firstTunes)
	}
	secondTunes, _ := blocks[1]["tunes"].(map[string]any)
	secondMeta, _ := secondTunes["flowBlock"].(map[string]any)
	if secondMeta["blockId"] == "" || secondMeta["blockId"] == "old-list-id" {
		t.Fatalf("split item tune = %#v, want a fresh id", secondTunes)
	}
	if secondMeta["createdAt"] != "2026-01-01T00:00:00Z" {
		t.Fatalf("split item createdAt = %v, want the legacy block time", secondMeta["createdAt"])
	}

	if _, changedAgain, err := splitLegacyListBlocks(split, "2026-01-01T00:00:00Z"); err != nil || changedAgain {
		t.Fatalf("second split changed=%v error=%v, want idempotent no-op", changedAgain, err)
	}
}

func TestVersion9MigrationSplitsListsAndKeepsPins(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".flow", "flow.db")
	database, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}

	body := `[{"type":"nested-list","data":{"style":"unordered","items":[{"content":"first","ordered":false,"items":[]},{"content":"second","ordered":false,"items":[]}]},"tunes":{"flowBlock":{"blockId":"legacy-list","createdAt":"2026-01-01T00:00:00Z"}}}]`
	document := newNote("notes/lists", "notes")
	document.BodyJSON = body
	document.ContentFormat = "json"
	created, err := database.CreateDocument(document)
	if err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if err := database.PinBlock(created.ID, "legacy-list", time.Now()); err != nil {
		t.Fatalf("PinBlock() error = %v", err)
	}

	// Rewind to v8: the next open has to run the list split.
	if _, err := database.DB().Exec(`DELETE FROM schema_migrations WHERE version > 8`); err != nil {
		t.Fatalf("rewind migrations: %v", err)
	}
	if _, err := database.DB().Exec(`INSERT INTO schema_migrations(version, applied_at) VALUES(8, '2026-01-01T00:00:00Z')`); err != nil {
		t.Fatalf("record version 8: %v", err)
	}
	if err := database.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("reopen Open() error = %v", err)
	}
	defer func() { _ = reopened.Close() }()

	document, err = reopened.GetDocument("notes/lists")
	if err != nil {
		t.Fatalf("GetDocument() error = %v", err)
	}
	blocks := decodeBlocks(t, []byte(document.BodyJSON))
	if len(blocks) != 2 || blocks[0]["type"] != "list-item" || blocks[1]["type"] != "list-item" {
		t.Fatalf("blocks = %#v, want two list items", blocks)
	}
	if first := listItemData(t, blocks[0]); first["content"] != "first" {
		t.Fatalf("first item = %#v", first)
	}

	pins, err := reopened.ListPins()
	if err != nil {
		t.Fatalf("ListPins() error = %v", err)
	}
	if len(pins) != 1 || pins[0].BlockID != "legacy-list" {
		t.Fatalf("pins = %#v, want the pin kept on the first item", pins)
	}
}
