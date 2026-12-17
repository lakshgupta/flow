package blockjson

import (
	"strings"
	"testing"
)

// A PDF block carries its reader state on a marker line before the link.
func TestPdfAnnotationsRoundTrip(t *testing.T) {
	marker := `<!-- flow-pdf: {"height":640,"highlights":[{"color":"green","id":"a1","note":"why","page":2,"rects":[{"h":0.02,"w":0.3,"x":0.1,"y":0.2}],"text":"hello"}],"zoom":125} -->`
	markdown := marker + "\n[report.pdf](/api/files?path=report.pdf)"

	blocks := roundTrip(t, markdown)
	if len(blocks) != 1 || blocks[0].Type != "pdf" {
		t.Fatalf("blocks = %#v, want one pdf block", blocks)
	}
	if zoom, _ := numberValue(blocks[0].Data["zoom"]); zoom != 125 {
		t.Fatalf("zoom = %v, want 125", blocks[0].Data["zoom"])
	}
	if height, _ := numberValue(blocks[0].Data["height"]); height != 640 {
		t.Fatalf("height = %v, want 640", blocks[0].Data["height"])
	}
	highlights, ok := blocks[0].Data["highlights"].([]map[string]any)
	if !ok || len(highlights) != 1 {
		t.Fatalf("highlights = %#v, want one", blocks[0].Data["highlights"])
	}
	if highlights[0]["id"] != "a1" || highlights[0]["color"] != "green" || highlights[0]["note"] != "why" {
		t.Fatalf("highlight = %#v", highlights[0])
	}

	if serialized := strings.TrimRight(BlocksToMarkdown(blocks), "\n"); serialized != markdown {
		t.Fatalf("serialized = %q, want %q", serialized, markdown)
	}
}

func TestPdfAnnotationsDefaultsWriteNoMarker(t *testing.T) {
	plain := MarkdownToBlocks("[report.pdf](/api/files?path=report.pdf)")
	if serialized := BlocksToMarkdown(plain); strings.Contains(serialized, "flow-pdf") {
		t.Fatalf("serialized = %q, want no marker", serialized)
	}

	// A zoom of 0 means "fit the column", the same as no zoom at all.
	fit := []Block{{Type: "pdf", Data: map[string]any{
		"url":  "/api/files?path=a.pdf",
		"name": "a.pdf",
		"zoom": 0,
	}}}
	if serialized := BlocksToMarkdown(fit); strings.Contains(serialized, "flow-pdf") {
		t.Fatalf("serialized = %q, want no marker for a fitting reader", serialized)
	}
}

func TestPdfAnnotationsClampAndDropBadEntries(t *testing.T) {
	marker := `<!-- flow-pdf: {"height":9000,"highlights":[` +
		`{"color":"pink","id":"a1","page":0,"rects":[{"h":0.1,"w":0.1,"x":0,"y":0}],"text":"x"},` +
		`{"color":"pink","id":"a2","page":1,"rects":[{"h":0.1,"w":0.1,"x":5,"y":-2}],"text":"kept"}` +
		`],"zoom":5} -->`
	blocks := MarkdownToBlocks(marker + "\n[report.pdf](/api/files?path=report.pdf)")
	if len(blocks) != 1 || blocks[0].Type != "pdf" {
		t.Fatalf("blocks = %#v, want one pdf block", blocks)
	}
	if zoom, _ := numberValue(blocks[0].Data["zoom"]); zoom != PdfMinZoom {
		t.Fatalf("zoom = %v, want %d", blocks[0].Data["zoom"], PdfMinZoom)
	}
	if height, _ := numberValue(blocks[0].Data["height"]); height != PdfMaxHeight {
		t.Fatalf("height = %v, want %d", blocks[0].Data["height"], PdfMaxHeight)
	}
	highlights, _ := blocks[0].Data["highlights"].([]map[string]any)
	if len(highlights) != 1 || highlights[0]["id"] != "a2" {
		t.Fatalf("highlights = %#v, want only a2", highlights)
	}
	if highlights[0]["color"] != "amber" {
		t.Fatalf("color = %v, want amber", highlights[0]["color"])
	}
	rects, _ := highlights[0]["rects"].([]map[string]any)
	if len(rects) != 1 {
		t.Fatalf("rects = %#v, want one", highlights[0]["rects"])
	}
	if x, _ := numberValue(rects[0]["x"]); x != 1 {
		t.Fatalf("rect x = %v, want the clamp to 1", rects[0]["x"])
	}
}
