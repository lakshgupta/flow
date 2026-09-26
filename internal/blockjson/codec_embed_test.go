package blockjson

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// ---------------------------------------------------------------------------
// Shared parity fixture
//
// `testdata/codec-parity.json` is the one fixture BOTH codecs are pinned to:
// this test and `frontend/src/blockEditor/markdownCodec.parity.test.ts` read the
// same file, so a change to either codec that is not mirrored in the other fails
// here or there. It is the guard against the two implementations drifting.
// ---------------------------------------------------------------------------

type parityFixture struct {
	Cases []parityCase `json:"cases"`
}

type parityCase struct {
	Name     string  `json:"name"`
	Markdown string  `json:"markdown"`
	Blocks   []Block `json:"blocks"`
}

func loadParityFixture(t *testing.T) parityFixture {
	t.Helper()

	raw, err := os.ReadFile(filepath.Join("testdata", "codec-parity.json"))
	if err != nil {
		t.Fatalf("read parity fixture: %v", err)
	}
	var fixture parityFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatalf("decode parity fixture: %v", err)
	}
	if len(fixture.Cases) == 0 {
		t.Fatal("parity fixture has no cases")
	}
	return fixture
}

// TestCodecParityFixture asserts, for every shared case, that parsing the
// markdown yields exactly the encoded blocks and that those blocks serialize
// back to exactly the source markdown (the byte-identity half of the contract).
func TestCodecParityFixture(t *testing.T) {
	for _, testCase := range loadParityFixture(t).Cases {
		parsed := MarkdownToBlocks(testCase.Markdown)
		if !reflect.DeepEqual(parsed, testCase.Blocks) {
			t.Errorf("%s: parsed blocks\n got: %#v\nwant: %#v", testCase.Name, parsed, testCase.Blocks)
		}
		if serialized := BlocksToMarkdown(testCase.Blocks); serialized != testCase.Markdown {
			t.Errorf("%s: serialize(blocks) = %q, want %q", testCase.Name, serialized, testCase.Markdown)
		}
		if reparsed := MarkdownToBlocks(BlocksToMarkdown(parsed)); !reflect.DeepEqual(reparsed, parsed) {
			t.Errorf("%s: parse→serialize→parse is not a fixed point\n got: %#v\nwant: %#v", testCase.Name, reparsed, parsed)
		}
	}
}

// ---------------------------------------------------------------------------
// Embed-block behavior that the fixture deliberately does not cover
// ---------------------------------------------------------------------------

// TestAssetLinkPromotionIsConservative pins the promotion boundary: only a
// paragraph whose sole child is a simple `/api/files` link becomes an embed
// block. Everything else keeps its previous paragraph behavior, so no text is
// lost by the promotion.
func TestAssetLinkPromotionIsConservative(t *testing.T) {
	cases := []struct {
		name     string
		markdown string
	}{
		{"surrounding text", "[report.pdf](/api/files?path=/docs/report.pdf) and more text"},
		{"formatted label", "[**report.pdf**](/api/files?path=/docs/report.pdf)"},
		{"bracketed label", "[report [draft].pdf](/api/files?path=/docs/report.pdf)"},
		{"different endpoint", "[report.pdf](https://example.com/api/report.pdf)"},
		{"files endpoint without a path", "[report.pdf](/api/files)"},
		{"files endpoint with an empty path", "[report.pdf](/api/files?path=)"},
		{"no label", "[](/api/files?path=/docs/report.pdf)"},
	}

	for _, testCase := range cases {
		blocks := MarkdownToBlocks(testCase.markdown)
		if len(blocks) != 1 || blocks[0].Type != "paragraph" {
			t.Errorf("%s: blocks = %#v, want a single paragraph (not promoted)", testCase.name, blocks)
		}
	}
}

// TestAssetLinkPromotionByExtension pins which embed a promoted link becomes:
// `.pdf` (any case) is a reader, anything else an attachment.
func TestAssetLinkPromotionByExtension(t *testing.T) {
	pdf := MarkdownToBlocks("[report.pdf](/api/files?path=/docs/report.pdf)")
	if len(pdf) != 1 || pdf[0].Type != "pdf" {
		t.Fatalf("pdf blocks = %#v, want a pdf block", pdf)
	}
	if dataString(pdf[0].Data, "url") != "/api/files?path=/docs/report.pdf" || dataString(pdf[0].Data, "name") != "report.pdf" {
		t.Fatalf("pdf data = %#v", pdf[0].Data)
	}

	uppercase := MarkdownToBlocks("[report.PDF](/api/files?path=/docs/report.PDF)")
	if len(uppercase) != 1 || uppercase[0].Type != "pdf" {
		t.Fatalf("uppercase extension blocks = %#v, want a pdf block", uppercase)
	}

	attachment := MarkdownToBlocks("[sheet.csv](/api/files?path=/data/sheet.csv)")
	if len(attachment) != 1 || attachment[0].Type != "attachment" {
		t.Fatalf("attachment blocks = %#v, want an attachment block", attachment)
	}
	file := dataMap(attachment[0].Data, "file")
	if got := dataString(file, "extension"); got != "csv" {
		t.Fatalf("extension = %q, want csv", got)
	}
	if got := dataString(file, "name"); got != "sheet.csv" {
		t.Fatalf("name = %q, want the link label", got)
	}

	// The label wins as the display name, but the extension comes from the path
	// segment, so a renamed label cannot change which reader opens.
	renamed := MarkdownToBlocks("[Q3 numbers](/api/files?path=/data/sheet.csv)")
	if file := dataMap(renamed[0].Data, "file"); dataString(file, "extension") != "csv" {
		t.Fatalf("renamed extension = %#v, want csv from the path", file)
	}
}

// TestEmptyCommandFenceStaysCode pins the conservative half of the
// `flow-command` rule: a fence with no document id is not a usable reference, so
// it stays an ordinary code block instead of becoming a broken command block.
func TestEmptyCommandFenceStaysCode(t *testing.T) {
	for _, markdown := range []string{
		"```flow-command\n```",
		"```flow-command\n\n```",
		"```flow-command\n   \n\t\n```",
	} {
		blocks := MarkdownToBlocks(markdown)
		if len(blocks) != 1 || blocks[0].Type != "code" {
			t.Fatalf("MarkdownToBlocks(%q) = %#v, want a single code block", markdown, blocks)
		}
		if got := dataString(blocks[0].Data, "lang"); got != "flow-command" {
			t.Fatalf("MarkdownToBlocks(%q) lang = %q, want flow-command", markdown, got)
		}
	}
}

// TestCommandFenceKeepsSurroundingLinesAsContent documents the deliberate limit
// of the fence body: line 1 is the id and line 2 the pinned task, and a third
// line is not a task but noise the parser ignores (the tools write at most two).
func TestCommandFenceKeepsSurroundingLinesAsContent(t *testing.T) {
	blocks := MarkdownToBlocks("```flow-command\n  development/20260907-001-FEAT-command-taskfile-execution  \n  build  \n```")
	if len(blocks) != 1 || blocks[0].Type != "command" {
		t.Fatalf("blocks = %#v, want a command block", blocks)
	}
	if got := dataString(blocks[0].Data, "documentId"); got != "development/20260907-001-FEAT-command-taskfile-execution" {
		t.Fatalf("documentId = %q, want the trimmed id", got)
	}
	if got := dataString(blocks[0].Data, "task"); got != "build" {
		t.Fatalf("task = %q, want the trimmed task", got)
	}
}

// TestEmbedBlocksWithoutPayloadAreDropped keeps serialization from emitting
// half-written blocks: a reference with no target would provide no content.
func TestEmbedBlocksWithoutPayloadAreDropped(t *testing.T) {
	cases := []Block{
		{Type: "attachment", Data: map[string]any{"file": map[string]any{"name": "x.txt"}}},
		{Type: "attachment", Data: map[string]any{}},
		{Type: "pdf", Data: map[string]any{"name": "x.pdf"}},
		{Type: "command", Data: map[string]any{}},
	}

	for _, block := range cases {
		if got := BlocksToMarkdown([]Block{block}); got != "" {
			t.Errorf("BlocksToMarkdown(%#v) = %q, want empty", block, got)
		}
	}

	// A nameless but addressable asset falls back to the URL as its label, so
	// the link stays clickable rather than rendering as `[](url)`.
	if got := BlocksToMarkdown([]Block{{Type: "pdf", Data: map[string]any{"url": "/api/files?path=/a.pdf"}}}); got != "[/api/files?path=/a.pdf](/api/files?path=/a.pdf)" {
		t.Errorf("nameless pdf = %q", got)
	}
}

// TestFlowCommandStaysDistinctFromCode guards the block-type mapping: a
// `flow-command` fence must not be swallowed by the plain code tool, and the
// dedicated command block must not serialize as a `code` fence.
func TestFlowCommandStaysDistinctFromCode(t *testing.T) {
	blocks := MarkdownToBlocks("```flow-command\nnote/example\n```")
	if blocks[0].Type != "command" {
		t.Fatalf("block type = %q, want command", blocks[0].Type)
	}
	if _, isCode := blocks[0].Data["lang"]; isCode {
		t.Fatal("command block carries a code payload; the command tool only reads documentId/task")
	}

	if got := BlocksToMarkdown(blocks); !strings.HasPrefix(got, "```flow-command\n") {
		t.Fatalf("serialized command = %q, want the flow-command fence", got)
	}
}
