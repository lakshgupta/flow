package blockjson

import (
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

var updateGolden = flag.Bool("update", false, "rewrite golden fixture files")

// roundTrip asserts that parsing, serializing, and re-parsing a document yields
// equivalent blocks. This is the codec's core invariant.
func roundTrip(t *testing.T, markdown string) []Block {
	t.Helper()

	first := MarkdownToBlocks(markdown)
	serialized := BlocksToMarkdown(first)
	second := MarkdownToBlocks(serialized)
	if !reflect.DeepEqual(first, second) {
		t.Fatalf("round-trip mismatch for %q\nfirst:  %#v\nserialized: %q\nsecond: %#v",
			markdown, first, serialized, second)
	}
	return first
}

func TestRoundTripSupportedConstructs(t *testing.T) {
	cases := []string{
		"# Heading one",
		"## Heading two",
		"### Heading three",
		"plain paragraph",
		"a **bold** *italic* ~~struck~~ `code` [link](https://example.com) paragraph",
		"- alpha\n- beta",
		"- alpha\n  - beta\n    - gamma",
		"1. one\n2. two",
		"1. one\n   - nested bullet\n   - second",
		"- [ ] todo\n- [x] done",
		"- [ ] parent\n  - [x] child\n    - [ ] grandchild",
		"> a quoted line",
		"```go\nfmt.Println(1)\n```",
		"```mermaid\ngraph TD;\n  A-->B;\n```",
		"```excalidraw\n{\"type\":\"excalidraw\"}\n```",
		"```math\nx^2 + y^2\n```",
		"| a | b |\n| --- | --- |\n| 1 | 2 |",
		"![alt text](https://example.com/image.png)",
		"![](" + "/api/files?path=a.png" + ")",
		"first paragraph\n\n---\n\nsecond paragraph",
		"line one\nline two",
		"hard break line  \ncontinued",
		"inline `code with ``` backticks` span",
	}

	for _, markdown := range cases {
		roundTrip(t, markdown)
	}
}

// TestNestedCodeInListItemKeepsItsBody guards a content-loss regression: code
// bodies live in line segments rather than text nodes, so a plain text walk
// silently dropped them. The fence is flattened (matching the editor codec),
// but the code itself must survive.
func TestNestedCodeInListItemKeepsItsBody(t *testing.T) {
	markdown := "1. Open the GUI:\n\n    ```bash\n    flow service\n    ```\n\n    It opens a browser.\n"

	// A flat roundTrip is not usable here: inside a list item the fence collapses
	// into item content, so the block shapes legitimately differ on reparse.
	serialized := BlocksToMarkdown(MarkdownToBlocks(markdown))

	for _, want := range []string{"Open the GUI:", "flow service", "It opens a browser."} {
		if !strings.Contains(serialized, want) {
			t.Fatalf("serialized markdown dropped %q:\n%s", want, serialized)
		}
	}
}

// TestInlineCodeWithBackticksUsesALongerFence guards the fixed-point bug where a
// code span containing backticks was wrapped in a single backtick and stopped
// re-parsing.
func TestInlineCodeWithBackticksUsesALongerFence(t *testing.T) {
	blocks := roundTrip(t, "inline `code with ``` backticks` span")
	serialized := BlocksToMarkdown(blocks)
	if !strings.Contains(serialized, "````") {
		t.Fatalf("serialized code span did not widen its fence: %q", serialized)
	}
	if strings.Contains(serialized, "`````") {
		t.Fatalf("serialized code span is ambiguous: %q", serialized)
	}
}

// TestSetextHeadingStaysVerbatim guards the fixed-point bug where a setext
// heading was re-emitted as an ATX heading, dropping its underline and
// splitting its multi-line text into separate blocks.
func TestSetextHeadingStaysVerbatim(t *testing.T) {
	markdown := "id: alpha\ntype: task\nstatus: Success\n---\n"

	blocks := roundTrip(t, markdown)
	if len(blocks) != 1 || blocks[0].Type != "rawMarkdown" {
		t.Fatalf("blocks = %#v, want a single rawMarkdown block", blocks)
	}
	if source := dataString(blocks[0].Data, "source"); source != strings.TrimRight(markdown, "\n") {
		t.Fatalf("raw source = %q, want the heading and its underline", source)
	}
}

func TestEmptyDocument(t *testing.T) {
	for _, markdown := range []string{"", "   \n  "} {
		blocks := MarkdownToBlocks(markdown)
		if len(blocks) != 1 || blocks[0].Type != "paragraph" {
			t.Fatalf("MarkdownToBlocks(%q) = %#v, want a single paragraph", markdown, blocks)
		}
	}

	if got := BlocksToMarkdown(nil); got != "" {
		t.Fatalf("BlocksToMarkdown(nil) = %q, want empty", got)
	}
	if got := BlocksToMarkdown([]Block{paragraphBlock("")}); got != "" {
		t.Fatalf("BlocksToMarkdown(empty paragraph) = %q, want empty", got)
	}
}

func TestHeadingLevelsAndRawFallback(t *testing.T) {
	blocks := MarkdownToBlocks("### Three")
	if blocks[0].Type != "header" || dataInt(blocks[0].Data, "level") != 3 {
		t.Fatalf("heading block = %#v, want header level 3", blocks[0])
	}

	// H4+ has no tool: preserved verbatim as rawMarkdown.
	deep := MarkdownToBlocks("#### Deep heading")
	if deep[0].Type != "rawMarkdown" || dataString(deep[0].Data, "source") != "#### Deep heading" {
		t.Fatalf("H4 block = %#v, want rawMarkdown passthrough", deep[0])
	}
}

func TestUnsupportedConstructIsPreservedVerbatim(t *testing.T) {
	markdown := "<div class=\"note\">raw html</div>"
	blocks := MarkdownToBlocks(markdown)
	if blocks[0].Type != "rawMarkdown" {
		t.Fatalf("html block type = %q, want rawMarkdown", blocks[0].Type)
	}
	if got := dataString(blocks[0].Data, "source"); got != markdown {
		t.Fatalf("raw source = %q, want %q", got, markdown)
	}
	if got := BlocksToMarkdown(blocks); got != markdown {
		t.Fatalf("serialized raw = %q, want %q", got, markdown)
	}
}

func TestNestedListStructure(t *testing.T) {
	blocks := MarkdownToBlocks("- alpha\n  - beta\n    - gamma")
	if len(blocks) != 3 {
		t.Fatalf("blocks = %#v, want one block per item", blocks)
	}
	for index, want := range []struct {
		content string
		depth   int
	}{{"alpha", 0}, {"beta", 1}, {"gamma", 2}} {
		block := blocks[index]
		if block.Type != "list-item" || dataString(block.Data, "marker") != "bullet" || dataString(block.Data, "content") != want.content || dataInt(block.Data, "depth") != want.depth {
			t.Fatalf("block %d = %#v, want bullet %q at depth %d", index, block, want.content, want.depth)
		}
	}
}

func TestNestedTaskListStructure(t *testing.T) {
	blocks := MarkdownToBlocks("- [ ] parent\n  - [x] child\n    - [ ] grandchild")
	if len(blocks) != 3 {
		t.Fatalf("blocks = %#v, want one block per item", blocks)
	}
	want := []struct {
		content string
		checked bool
		depth   int
	}{{"parent", false, 0}, {"child", true, 1}, {"grandchild", false, 2}}
	for index, expected := range want {
		block := blocks[index]
		if block.Type != "list-item" || dataString(block.Data, "marker") != "check" || dataString(block.Data, "content") != expected.content || dataBool(block.Data, "checked") != expected.checked || dataInt(block.Data, "depth") != expected.depth {
			t.Fatalf("block %d = %#v, want check %q checked=%v depth=%d", index, block, expected.content, expected.checked, expected.depth)
		}
	}
}

func TestListMarkersStayPerItemInAMergedMarkdownList(t *testing.T) {
	blocks := MarkdownToBlocks("- alpha\n- beta\n\n- [ ] task\n- [x] done\n\n- ▾ toggle\n  - child")
	want := []struct {
		marker  string
		content string
		depth   int
	}{
		{"bullet", "alpha", 0},
		{"bullet", "beta", 0},
		{"check", "task", 0},
		{"check", "done", 0},
		{"toggle", "toggle", 0},
		{"bullet", "child", 1},
	}
	if len(blocks) != len(want) {
		t.Fatalf("blocks = %d, want %d: %#v", len(blocks), len(want), blocks)
	}
	for index, expected := range want {
		block := blocks[index]
		if block.Type != "list-item" || dataString(block.Data, "marker") != expected.marker || dataString(block.Data, "content") != expected.content || dataInt(block.Data, "depth") != expected.depth {
			t.Fatalf("block %d = %#v, want %s %q depth %d", index, block, expected.marker, expected.content, expected.depth)
		}
	}
}

func TestOrderedListKeepsNumbersByPosition(t *testing.T) {
	blocks := MarkdownToBlocks("1. one\n2. two\n   - child\n3. three")
	if got := BlocksToMarkdown(blocks); got != "1. one\n2. two\n   - child\n3. three" {
		t.Fatalf("round trip = %q, want numbered list", got)
	}
}

func TestCustomAndCodeBlocks(t *testing.T) {
	goCode := MarkdownToBlocks("```go\nfmt.Println(1)\n```")
	if goCode[0].Type != "code" || dataString(goCode[0].Data, "lang") != "go" || dataString(goCode[0].Data, "code") != "fmt.Println(1)" {
		t.Fatalf("go code block = %#v", goCode[0])
	}

	mermaid := MarkdownToBlocks("```mermaid\ngraph TD;\n```")
	if mermaid[0].Type != "mermaid" || dataString(mermaid[0].Data, "code") != "graph TD;" {
		t.Fatalf("mermaid block = %#v", mermaid[0])
	}

	math := MarkdownToBlocks("```math\nx^2\n```")
	if math[0].Type != "math" {
		t.Fatalf("math block type = %q, want math", math[0].Type)
	}
}

func TestTableAndImageBlocks(t *testing.T) {
	table := MarkdownToBlocks("| a | b |\n| --- | --- |\n| 1 | 2 |")
	if table[0].Type != "table" {
		t.Fatalf("table block type = %q", table[0].Type)
	}
	rows := dataTableRows(table[0].Data)
	if !reflect.DeepEqual(rows, [][]string{{"a", "b"}, {"1", "2"}}) {
		t.Fatalf("table rows = %#v, want [[a b] [1 2]]", rows)
	}

	// Rich table cells (objects with html/layout metadata) serialize to a
	// readable GFM table, keeping inline formatting and cell text.
	rich := Block{Type: "table", Data: map[string]any{"content": []any{
		[]any{map[string]any{"html": "<b>Name</b>", "background": "mint"}, "Value"},
		[]any{map[string]any{"html": "Alpha<br>One", "rowSpan": 1}, "Two"},
	}}}
	markdown := BlocksToMarkdown([]Block{rich})
	if !strings.Contains(markdown, "**Name**") || !strings.Contains(markdown, "Alpha") || !strings.Contains(markdown, "Two") {
		t.Fatalf("rich table markdown = %q", markdown)
	}

	// The image tool renders only from `file.url` and reads the alt text as
	// `caption`, so both codecs emit that shape.
	image := MarkdownToBlocks("![alt text](https://example.com/x.png)")
	if image[0].Type != "image" || dataString(dataMap(image[0].Data, "file"), "url") != "https://example.com/x.png" || dataString(image[0].Data, "caption") != "alt text" {
		t.Fatalf("image block = %#v", image[0])
	}
}

func TestInlineHTMLConversion(t *testing.T) {
	blocks := MarkdownToBlocks("a **b** *c* ~~d~~ `e` [f](g)")
	text := dataString(blocks[0].Data, "text")
	want := `a <b>b</b> <i>c</i> <s>d</s> <code>e</code> <a href="g">f</a>`
	if text != want {
		t.Fatalf("inline html = %q, want %q", text, want)
	}

	// And back again.
	if got := BlocksToMarkdown(blocks); got != "a **b** *c* ~~d~~ `e` [f](g)" {
		t.Fatalf("inline round-trip = %q", got)
	}
}

func TestDelimiterBlock(t *testing.T) {
	blocks := MarkdownToBlocks("first\n\n---\n\nsecond")
	if blocks[1].Type != "delimiter" {
		t.Fatalf("middle block = %#v, want delimiter", blocks[1])
	}
}

func TestGoldenFixtures(t *testing.T) {
	inputs, err := filepath.Glob(filepath.Join("testdata", "*.md"))
	if err != nil {
		t.Fatalf("glob fixtures: %v", err)
	}
	if len(inputs) == 0 {
		t.Fatal("no golden fixtures found in testdata")
	}

	for _, input := range inputs {
		markdown, err := os.ReadFile(input)
		if err != nil {
			t.Fatalf("read fixture %s: %v", input, err)
		}

		blocks := MarkdownToBlocks(string(markdown))
		encoded, err := json.MarshalIndent(blocks, "", "  ")
		if err != nil {
			t.Fatalf("marshal blocks for %s: %v", input, err)
		}
		encoded = append(encoded, '\n')

		goldenPath := strings.TrimSuffix(input, ".md") + ".json"
		if *updateGolden {
			if err := os.WriteFile(goldenPath, encoded, 0o644); err != nil {
				t.Fatalf("write golden %s: %v", goldenPath, err)
			}
			continue
		}

		want, err := os.ReadFile(goldenPath)
		if err != nil {
			t.Fatalf("read golden %s (run with -update to create): %v", goldenPath, err)
		}
		if string(encoded) != string(want) {
			t.Fatalf("golden mismatch for %s\n got: %s\nwant: %s", input, encoded, want)
		}
	}
}

// TestRawInlineHTMLPassthrough pins the two raw inline forms the editor's
// highlight and text-colour tools write — <mark> and a flow ink colour <span> —
// in both directions, and the boundary around them: every other tag keeps the
// previous behaviour (escaped into the fragment, unwrapped back out).
func TestRawInlineHTMLPassthrough(t *testing.T) {
	roundTrips := []struct {
		name     string
		markdown string
		html     string
	}{
		{"highlight", "<mark>callout</mark>", "<mark>callout</mark>"},
		{"highlight around inline markdown", "<mark>**callout**</mark>", "<mark><b>callout</b></mark>"},
		{
			"colour span",
			`<span style="color: var(--flow-ink-red)">urgent</span>`,
			`<span style="color: var(--flow-ink-red)">urgent</span>`,
		},
		{
			"colour span around other inline markup",
			`<span style="color: var(--flow-ink-teal)">see <mark>this</mark></span> now`,
			`<span style="color: var(--flow-ink-teal)">see <mark>this</mark></span> now`,
		},
	}
	for _, testCase := range roundTrips {
		t.Run(testCase.name, func(t *testing.T) {
			blocks := MarkdownToBlocks(testCase.markdown)
			if got := dataString(blocks[0].Data, "text"); got != testCase.html {
				t.Fatalf("markdown → html = %q, want %q", got, testCase.html)
			}
			if got := BlocksToMarkdown(blocks); got != testCase.markdown {
				t.Fatalf("html → markdown = %q, want %q", got, testCase.markdown)
			}
		})
	}

	// Anything else the editor did not write stays out of the fragment.
	escaped := []struct {
		name     string
		markdown string
		html     string
	}{
		{"plain inline html", "a <b>x</b> c", "a &lt;b&gt;x&lt;/b&gt; c"},
		{"span without a colour", "a <span>b</span> c", "a &lt;span&gt;b&lt;/span&gt; c"},
		{"span with a non-ink colour", `<span style="color: red">next</span>`, `&lt;span style="color: red"&gt;next&lt;/span&gt;`},
		{"orphan closing tag", "a <mark>b</mark></span> c", "a <mark>b</mark>&lt;/span&gt; c"},
	}
	for _, testCase := range escaped {
		t.Run(testCase.name, func(t *testing.T) {
			blocks := MarkdownToBlocks(testCase.markdown)
			if got := dataString(blocks[0].Data, "text"); got != testCase.html {
				t.Fatalf("markdown → html = %q, want %q", got, testCase.html)
			}
			if got := BlocksToMarkdown(blocks); got != testCase.markdown {
				t.Fatalf("round-trip = %q, want %q", got, testCase.markdown)
			}
		})
	}

	// A boolean mark carrying attributes the codec does not own is normalised to
	// the canonical spelling instead of being dropped, so a highlight cannot go
	// missing from an export.
	normalised := []struct {
		name     string
		markdown string
		html     string
		back     string
	}{
		{"mark with a class", `<mark class="x">next</mark>`, "<mark>next</mark>", "<mark>next</mark>"},
	}
	for _, testCase := range normalised {
		t.Run(testCase.name, func(t *testing.T) {
			blocks := MarkdownToBlocks(testCase.markdown)
			if got := dataString(blocks[0].Data, "text"); got != testCase.html {
				t.Fatalf("markdown → html = %q, want %q", got, testCase.html)
			}
			if got := BlocksToMarkdown(blocks); got != testCase.back {
				t.Fatalf("html → markdown = %q, want %q", got, testCase.back)
			}
		})
	}

	// And the fragment → markdown direction keeps the two forms, drops every
	// declaration but the colour, and unwraps anything it does not own.
	serialized := []struct {
		name string
		html string
		want string
	}{
		{"highlight", "a <mark>hot</mark> b", "a <mark>hot</mark> b"},
		{"highlight around bold", "<mark><b>bold</b></mark>", "<mark>**bold**</mark>"},
		{
			"colour span drops other declarations",
			`<span style="color: var(--flow-ink-red); font-weight: bold">hot</span>`,
			`<span style="color: var(--flow-ink-red)">hot</span>`,
		},
		{"non-ink colour unwraps", `<span style="color: red">hot</span>`, "hot"},
		{"span without a style unwraps", `<span class="x">b</span>`, "b"},
		{"mark with a class keeps the mark and drops the class", `<mark class="x">b</mark>`, "<mark>b</mark>"},
	}
	for _, testCase := range serialized {
		t.Run(testCase.name, func(t *testing.T) {
			blocks := []Block{{Type: "paragraph", Data: map[string]any{"text": testCase.html}}}
			if got := BlocksToMarkdown(blocks); got != testCase.want {
				t.Fatalf("html → markdown = %q, want %q", got, testCase.want)
			}
		})
	}
}

func TestToggleListStructure(t *testing.T) {
	const markdown = "- ▾ Project\n  - child\n\n- ▸ Later\n  - child"
	blocks := MarkdownToBlocks(markdown)
	if len(blocks) != 4 {
		t.Fatalf("blocks = %#v, want one block per toggle item", blocks)
	}
	if dataString(blocks[0].Data, "marker") != "toggle" || dataBool(blocks[0].Data, "collapsed") || dataString(blocks[1].Data, "marker") != "bullet" || !dataBool(blocks[2].Data, "collapsed") {
		t.Fatalf("toggle blocks = %#v", blocks)
	}
	const want = "- ▾ Project\n  - child\n- ▸ Later\n  - child"
	if got := BlocksToMarkdown(blocks); got != want {
		t.Fatalf("round trip = %q, want %q", got, want)
	}
}
