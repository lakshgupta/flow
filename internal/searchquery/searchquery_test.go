package searchquery

import (
	"errors"
	"strings"
	"testing"
)

func compileForTest(t *testing.T, input string) Compiled {
	t.Helper()

	query, err := Parse(input)
	if err != nil {
		t.Fatalf("Parse(%q) error = %v", input, err)
	}

	compiled, err := Compile(query)
	if err != nil {
		t.Fatalf("Compile(%q) error = %v", input, err)
	}
	return compiled
}

func containsArg(args []any, want string) bool {
	for _, arg := range args {
		if value, ok := arg.(string); ok && value == want {
			return true
		}
	}
	return false
}

func TestParseAndCompileQueryFields(t *testing.T) {
	t.Parallel()

	testCases := []struct {
		name        string
		query       string
		wantWhere   []string
		wantArgs    []string
		notInWhere  []string
		wantSnippet string
	}{
		{
			name:        "title field",
			query:       "title:parser",
			wantWhere:   []string{"lower(title) LIKE ?", "ESCAPE"},
			wantArgs:    []string{"%parser%"},
			wantSnippet: "parser",
		},
		{
			name:      "keyword field is exact",
			query:     "status:Done",
			wantWhere: []string{"lower(task_status) = ?"},
			wantArgs:  []string{"done"},
		},
		{
			name:      "label matches a whole label",
			query:     "label:design",
			wantWhere: []string{"lower(tags_json) LIKE ?"},
			wantArgs:  []string{`%"design"%`},
		},
		{
			name:      "wildcard",
			query:     "title:pars*",
			wantWhere: []string{"lower(title) LIKE ?"},
			wantArgs:  []string{"%pars%"},
		},
		{
			name:        "phrase",
			query:       `"retry budget"`,
			wantWhere:   []string{"lower(title) LIKE ?"},
			wantArgs:    []string{"%retry budget%"},
			wantSnippet: "retry budget",
		},
		{
			name:      "exists",
			query:     "_exists_:description",
			wantWhere: []string{"lower(description_text) <> ''"},
		},
		{
			name:      "field star means exists",
			query:     "title:*",
			wantWhere: []string{"lower(title) <> ''"},
		},
		{
			name:      "match all",
			query:     "*",
			wantWhere: []string{"1 = 1"},
		},
		{
			name:      "grouped field values",
			query:     "graph:(manual OR design)",
			wantWhere: []string{"lower(graph) LIKE ?", " OR "},
			wantArgs:  []string{"%manual%", "%design%"},
		},
		{
			name:      "not with prefix",
			query:     "parser -archived",
			wantWhere: []string{" AND (NOT ", "lower(title) LIKE ?"},
			wantArgs:  []string{"%archived%"},
		},
		{
			name:      "date range",
			query:     "created:[2026-09-01 TO 2026-09-05]",
			wantWhere: []string{"created_at >= ?", "created_at <= ?"},
			wantArgs:  []string{"2026-09-01T00:00:00Z", "2026-09-05T23:59:59Z"},
		},
		{
			name:      "exclusive date range with open start",
			query:     "updated:{* TO 2026-09-05}",
			wantWhere: []string{"updated_at < ?"},
			wantArgs:  []string{"2026-09-05"},
		},
		{
			name:      "date equality",
			query:     "created:2026-09-01",
			wantWhere: []string{"lower(created_at) LIKE ?"},
			wantArgs:  []string{"%2026-09-01%"},
		},
		{
			name:        "required prefix leaves the optional term out of the match",
			query:       "+quick brown",
			wantWhere:   []string{"lower(title) LIKE ?"},
			wantArgs:    []string{"%quick%"},
			notInWhere:  []string{"brown"},
			wantSnippet: "quick",
		},
	}

	for _, testCase := range testCases {
		testCase := testCase
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()

			compiled := compileForTest(t, testCase.query)

			for _, fragment := range testCase.wantWhere {
				if !strings.Contains(compiled.Where, fragment) {
					t.Fatalf("Where = %q, want fragment %q", compiled.Where, fragment)
				}
			}
			for _, arg := range testCase.wantArgs {
				if !containsArg(compiled.Args, arg) {
					t.Fatalf("Args = %#v, want %q", compiled.Args, arg)
				}
			}
			for _, fragment := range testCase.notInWhere {
				if strings.Contains(compiled.Where, fragment) {
					t.Fatalf("Where = %q, did not want fragment %q", compiled.Where, fragment)
				}
			}
			if testCase.wantSnippet != "" && compiled.SnippetTerm != testCase.wantSnippet {
				t.Fatalf("SnippetTerm = %q, want %q", compiled.SnippetTerm, testCase.wantSnippet)
			}
		})
	}
}

func TestAndPromotesBothSidesToRequired(t *testing.T) {
	t.Parallel()

	compiled := compileForTest(t, "title:parser OR body:tokenizer AND status:Done")

	if !strings.Contains(compiled.Where, "lower(body_text) LIKE ?") {
		t.Fatalf("Where = %q, want the body clause required by AND", compiled.Where)
	}
	if !strings.Contains(compiled.Where, "lower(task_status) = ?") {
		t.Fatalf("Where = %q, want the status clause required by AND", compiled.Where)
	}
	if strings.Contains(compiled.Where, "lower(title) LIKE ?") {
		t.Fatalf("Where = %q, want the optional title clause to affect score only", compiled.Where)
	}
}

func TestScoreRanksTitleAboveBody(t *testing.T) {
	t.Parallel()

	compiled := compileForTest(t, "parser")

	if compiled.Score == "" {
		t.Fatal("Score = empty, want a relevance expression")
	}
	if len(compiled.ScoreArgs) == 0 {
		t.Fatal("ScoreArgs = empty, want bound parameters")
	}
	if !strings.Contains(compiled.Score, "CASE WHEN lower(title) = ?") {
		t.Fatalf("Score = %q, want a title weight", compiled.Score)
	}
}

func TestUserValuesAreBoundNotInterpolated(t *testing.T) {
	t.Parallel()

	compiled := compileForTest(t, `title:"'; DROP TABLE documents; --"`)

	if strings.Contains(compiled.Where, "DROP TABLE") {
		t.Fatalf("Where = %q, contains the raw value", compiled.Where)
	}
	if !containsArg(compiled.Args, strings.ToLower("%'; DROP TABLE documents; --%")) {
		t.Fatalf("Args = %#v, want the value bound as a parameter", compiled.Args)
	}
}

func TestParseRejectsInvalidQueries(t *testing.T) {
	t.Parallel()

	testCases := []struct {
		name         string
		query        string
		wantMessage  string
		wantPosition int
	}{
		{name: "empty", query: "   ", wantMessage: "must not be empty"},
		{name: "unterminated phrase", query: `title:"parser`, wantMessage: "unterminated quoted phrase", wantPosition: 7},
		{name: "empty phrase", query: `title:""`, wantMessage: "empty quoted phrase", wantPosition: 7},
		{name: "unknown field", query: "bogus:parser", wantMessage: `unknown field "bogus"`, wantPosition: 1},
		{name: "missing closing parenthesis", query: "title:(parser", wantMessage: "missing closing parenthesis"},
		{name: "empty group", query: "()", wantMessage: "empty group", wantPosition: 2},
		{name: "dangling and", query: "parser AND", wantMessage: "expected a term"},
		{name: "double and", query: "parser AND AND retry", wantMessage: "expected a term, found AND"},
		{name: "dangling minus", query: "parser -", wantMessage: "expected a term"},
		{name: "invalid range date", query: "created:[notadate TO *]", wantMessage: "invalid date"},
		{name: "range on text field", query: "title:[a TO b]", wantMessage: "range syntax is only supported"},
		{name: "too complex", query: strings.Repeat("term ", 17), wantMessage: "too complex"},
	}

	for _, testCase := range testCases {
		testCase := testCase
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()

			query, err := Parse(testCase.query)
			if err != nil {
				assertSyntaxError(t, err, testCase.wantMessage, testCase.wantPosition)
				return
			}
			_, err = Compile(query)
			if err == nil {
				t.Fatalf("Parse+Compile(%q) error = nil, want %q", testCase.query, testCase.wantMessage)
			}
			assertSyntaxError(t, err, testCase.wantMessage, testCase.wantPosition)
		})
	}
}

func assertSyntaxError(t *testing.T, err error, wantMessage string, wantPosition int) {
	t.Helper()

	var syntaxErr *SyntaxError
	if !errors.As(err, &syntaxErr) {
		t.Fatalf("error = %v, want *SyntaxError", err)
	}
	if !strings.Contains(syntaxErr.Message, wantMessage) {
		t.Fatalf("Message = %q, want %q", syntaxErr.Message, wantMessage)
	}
	if wantPosition > 0 && syntaxErr.Position != wantPosition {
		t.Fatalf("Position = %d, want %d", syntaxErr.Position, wantPosition)
	}
	if wantPosition > 0 && !strings.Contains(syntaxErr.Error(), "(at character ") {
		t.Fatalf("Error() = %q, want the position in the message", syntaxErr.Error())
	}
}
