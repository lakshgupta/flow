package searchquery

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// Compiled is one query compiled to SQL over the derived index. The Where
// fragment and its Args are always used together; Score is an ORDER BY
// expression with its own bound parameters in ScoreArgs, sorted after Args.
type Compiled struct {
	Where       string
	Args        []any
	Score       string
	ScoreArgs   []any
	SnippetTerm string
}

type fieldKind int

const (
	kindText fieldKind = iota
	kindKeyword
	kindDate
)

type fieldSpec struct {
	column string
	kind   fieldKind
	// weight ranks matches for relevance: title beats labels, labels beat
	// descriptions, and body text ranks last.
	weight int
	// label marks the serialized tag list, where a plain value matches a whole
	// label rather than a substring.
	label bool
}

var fieldSpecs = map[string]fieldSpec{
	"title":       {column: "title", kind: kindText, weight: 100},
	"body":        {column: "body_text", kind: kindText, weight: 5},
	"description": {column: "description_text", kind: kindText, weight: 20},
	"label":       {column: "tags_json", kind: kindText, weight: 35, label: true},
	"type":        {column: "type", kind: kindKeyword, weight: 30},
	"graph":       {column: "graph", kind: kindText, weight: 25},
	"feature":     {column: "feature_slug", kind: kindText, weight: 25},
	"path":        {column: "path", kind: kindText, weight: 25},
	"id":          {column: "id", kind: kindKeyword, weight: 50},
	"status":      {column: "task_status", kind: kindKeyword, weight: 30},
	"name":        {column: "command_name", kind: kindKeyword, weight: 30},
	"run":         {column: "command_run", kind: kindText, weight: 5},
	"created":     {column: "created_at", kind: kindDate},
	"updated":     {column: "updated_at", kind: kindDate},
}

var fieldAliases = map[string]string{
	"title":       "title",
	"body":        "body",
	"content":     "body",
	"description": "description",
	"desc":        "description",
	"summary":     "description",
	"label":       "label",
	"labels":      "label",
	"tag":         "label",
	"tags":        "label",
	"type":        "type",
	"kind":        "type",
	"graph":       "graph",
	"feature":     "feature",
	"path":        "path",
	"file":        "path",
	"id":          "id",
	"status":      "status",
	"name":        "name",
	"command":     "name",
	"run":         "run",
	"created":     "created",
	"createdat":   "created",
	"updated":     "updated",
	"updatedat":   "updated",
}

// allFields is the field set an unqualified term searches, ordered from the
// most to the least significant so the generated SQL reads predictably.
var allFields = []string{
	"title",
	"label",
	"description",
	"id",
	"graph",
	"feature",
	"path",
	"type",
	"status",
	"name",
	"body",
	"run",
}

func canonicalField(name string) (string, bool) {
	canonical, ok := fieldAliases[strings.ToLower(strings.TrimSpace(name))]
	return canonical, ok
}

func fieldNames() []string {
	names := make([]string, 0, len(fieldSpecs))
	for name := range fieldSpecs {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// Compile turns a parsed query into bound SQL plus a relevance expression.
func Compile(query *Query) (Compiled, error) {
	if query == nil || query.Root == nil {
		return Compiled{}, &SyntaxError{Message: "search query must not be empty"}
	}

	compiler := &compiler{}
	where, err := compiler.node(query.Root, true)
	if err != nil {
		return Compiled{}, err
	}

	compiled := Compiled{
		Where:       where,
		Args:        compiler.args,
		ScoreArgs:   compiler.scoreArgs,
		SnippetTerm: compiler.snippet,
	}
	if len(compiler.scoreParts) > 0 {
		compiled.Score = "(" + strings.Join(compiler.scoreParts, " + ") + ")"
	}
	return compiled, nil
}

type compiler struct {
	args          []any
	scoreArgs     []any
	scoreParts    []string
	clauses       int
	snippet       string
	snippetWeight int
}

func (compiler *compiler) node(queryNode Node, positive bool) (string, error) {
	switch value := queryNode.(type) {
	case MatchAll:
		return "1 = 1", nil

	case Match:
		return compiler.match(value, positive)

	case Exists:
		spec, ok := fieldSpecs[value.Field]
		if !ok {
			return "", &SyntaxError{Message: fmt.Sprintf("unknown field %q", value.Field)}
		}
		return fmt.Sprintf("(lower(%s) <> '')", spec.column), nil

	case Range:
		return compiler.rangeNode(value)

	case And:
		left, err := compiler.node(value.Left, positive)
		if err != nil {
			return "", err
		}
		right, err := compiler.node(value.Right, positive)
		if err != nil {
			return "", err
		}
		return "(" + left + " AND " + right + ")", nil

	case Or:
		left, err := compiler.node(value.Left, positive)
		if err != nil {
			return "", err
		}
		right, err := compiler.node(value.Right, positive)
		if err != nil {
			return "", err
		}
		return "(" + left + " OR " + right + ")", nil

	case Not:
		child, err := compiler.node(value.Child, false)
		if err != nil {
			return "", err
		}
		return "(NOT " + child + ")", nil

	default:
		return "", &SyntaxError{Message: "unsupported query node"}
	}
}

func (compiler *compiler) addClause() error {
	compiler.clauses++
	if compiler.clauses > maxClauses {
		return &SyntaxError{Message: fmt.Sprintf("query is too complex: at most %d terms are supported", maxClauses)}
	}
	return nil
}

func (compiler *compiler) match(match Match, positive bool) (string, error) {
	if err := compiler.addClause(); err != nil {
		return "", err
	}

	if match.Field == "" {
		conditions := make([]string, 0, len(allFields))
		for _, name := range allFields {
			spec := fieldSpecs[name]
			if spec.kind == kindDate {
				continue
			}
			condition, args, err := matchCondition(spec, match.Value)
			if err != nil {
				return "", err
			}
			conditions = append(conditions, condition)
			compiler.args = append(compiler.args, args...)

			if positive {
				compiler.addScore(match, spec, spec.weight)
			}
		}
		if positive {
			compiler.considerSnippet(match, 10)
		}
		return "(" + strings.Join(conditions, " OR ") + ")", nil
	}

	spec, ok := fieldSpecs[match.Field]
	if !ok {
		return "", &SyntaxError{Message: fmt.Sprintf("unknown field %q", match.Field)}
	}
	condition, args, err := matchCondition(spec, match.Value)
	if err != nil {
		return "", err
	}
	compiler.args = append(compiler.args, args...)

	if positive {
		compiler.addScore(match, spec, spec.weight)
		compiler.considerSnippet(match, spec.weight)
	}
	return condition, nil
}

func (compiler *compiler) rangeNode(dateRange Range) (string, error) {
	spec, ok := fieldSpecs[dateRange.Field]
	if !ok {
		return "", &SyntaxError{Message: fmt.Sprintf("unknown field %q", dateRange.Field)}
	}
	if spec.kind != kindDate {
		return "", &SyntaxError{Message: fmt.Sprintf("range syntax is only supported for created and updated, not %q", dateRange.Field)}
	}
	if err := compiler.addClause(); err != nil {
		return "", err
	}

	parts := make([]string, 0, 2)

	if lower := strings.TrimSpace(dateRange.Lower); lower != "" && lower != "*" {
		normalized, err := normalizeDate(lower, dateRange.IncludeLower)
		if err != nil {
			return "", &SyntaxError{Message: err.Error()}
		}
		operator := ">="
		if !dateRange.IncludeLower {
			operator = ">"
		}
		parts = append(parts, fmt.Sprintf("%s %s ?", spec.column, operator))
		compiler.args = append(compiler.args, normalized)
	}

	if upper := strings.TrimSpace(dateRange.Upper); upper != "" && upper != "*" {
		normalized, err := normalizeDateUpper(upper, dateRange.IncludeUpper)
		if err != nil {
			return "", &SyntaxError{Message: err.Error()}
		}
		operator := "<="
		if !dateRange.IncludeUpper {
			operator = "<"
		}
		parts = append(parts, fmt.Sprintf("%s %s ?", spec.column, operator))
		compiler.args = append(compiler.args, normalized)
	}

	if len(parts) == 0 {
		return "1 = 1", nil
	}
	return "(" + strings.Join(parts, " AND ") + ")", nil
}

func (compiler *compiler) addScore(match Match, spec fieldSpec, weight int) {
	if weight <= 0 || spec.kind == kindDate {
		return
	}
	if match.Phrase {
		weight *= 2
	}

	if spec.kind == kindKeyword {
		if pattern, wildcard := wildcardLike(match.Value); wildcard {
			compiler.scoreParts = append(compiler.scoreParts, fmt.Sprintf("CASE WHEN lower(%s) LIKE ? ESCAPE '\\' THEN %d ELSE 0 END", spec.column, weight))
			compiler.scoreArgs = append(compiler.scoreArgs, pattern)
			return
		}
		compiler.scoreParts = append(compiler.scoreParts, fmt.Sprintf("CASE WHEN lower(%s) = ? THEN %d ELSE 0 END", spec.column, weight))
		compiler.scoreArgs = append(compiler.scoreArgs, strings.ToLower(match.Value))
		return
	}

	if spec.label {
		compiler.scoreParts = append(compiler.scoreParts, fmt.Sprintf("CASE WHEN lower(%s) LIKE ? ESCAPE '\\' THEN %d ELSE 0 END", spec.column, weight))
		compiler.scoreArgs = append(compiler.scoreArgs, labelPattern(match.Value))
		return
	}

	if pattern, wildcard := wildcardLike(match.Value); wildcard {
		compiler.scoreParts = append(compiler.scoreParts, fmt.Sprintf("CASE WHEN lower(%s) LIKE ? ESCAPE '\\' THEN %d ELSE 0 END", spec.column, weight))
		compiler.scoreArgs = append(compiler.scoreArgs, pattern)
		return
	}

	lowered := strings.ToLower(match.Value)
	compiler.scoreParts = append(compiler.scoreParts, fmt.Sprintf(
		"CASE WHEN lower(%s) = ? THEN %d WHEN lower(%s) LIKE ? ESCAPE '\\' THEN %d WHEN lower(%s) LIKE ? ESCAPE '\\' THEN %d ELSE 0 END",
		spec.column, weight*3,
		spec.column, weight*2,
		spec.column, weight,
	))
	compiler.scoreArgs = append(compiler.scoreArgs,
		lowered,
		escapeLike(lowered)+"%",
		containsLike(lowered),
	)
}

func (compiler *compiler) considerSnippet(match Match, weight int) {
	if match.Phrase {
		weight *= 2
	}
	value := snippetValue(match.Value)
	if value == "" || weight <= compiler.snippetWeight {
		return
	}
	compiler.snippet = value
	compiler.snippetWeight = weight
}

func matchCondition(spec fieldSpec, value string) (string, []any, error) {
	switch spec.kind {
	case kindDate:
		return fmt.Sprintf("lower(%s) LIKE ? ESCAPE '\\'", spec.column), []any{containsLike(strings.ToLower(value))}, nil

	case kindKeyword:
		if pattern, wildcard := wildcardLike(value); wildcard {
			return fmt.Sprintf("lower(%s) LIKE ? ESCAPE '\\'", spec.column), []any{pattern}, nil
		}
		return fmt.Sprintf("lower(%s) = ?", spec.column), []any{strings.ToLower(value)}, nil
	}

	if spec.label {
		return fmt.Sprintf("lower(%s) LIKE ? ESCAPE '\\'", spec.column), []any{labelPattern(value)}, nil
	}
	if pattern, wildcard := wildcardLike(value); wildcard {
		return fmt.Sprintf("lower(%s) LIKE ? ESCAPE '\\'", spec.column), []any{pattern}, nil
	}
	return fmt.Sprintf("lower(%s) LIKE ? ESCAPE '\\'", spec.column), []any{containsLike(value)}, nil
}

// containsLike returns a substring LIKE pattern for one value.
func containsLike(value string) string {
	return "%" + escapeLike(strings.ToLower(value)) + "%"
}

// wildcardLike translates * and ? into SQL wildcards and anchors the result as
// a substring match. It reports false when the value has no wildcard.
func wildcardLike(value string) (string, bool) {
	body, wildcard := wildcardBody(value)
	if !wildcard {
		return "", false
	}
	pattern := body
	if !strings.HasPrefix(pattern, "%") {
		pattern = "%" + pattern
	}
	if !strings.HasSuffix(pattern, "%") {
		pattern += "%"
	}
	return pattern, true
}

func wildcardBody(value string) (string, bool) {
	if !strings.ContainsAny(value, "*?") {
		return "", false
	}
	var builder strings.Builder
	for _, character := range strings.ToLower(value) {
		switch character {
		case '*':
			builder.WriteRune('%')
		case '?':
			builder.WriteRune('_')
		case '%', '_', '\\':
			builder.WriteRune('\\')
			builder.WriteRune(character)
		default:
			builder.WriteRune(character)
		}
	}
	return builder.String(), true
}

// labelPattern matches one whole label inside the serialized tag list. A
// wildcard value matches a label prefix instead of requiring the closing quote.
func labelPattern(value string) string {
	lowered := strings.ToLower(value)
	if body, wildcard := wildcardBody(lowered); wildcard {
		return `%"` + body
	}
	return `%"` + escapeLike(lowered) + `"%`
}

func escapeLike(value string) string {
	var builder strings.Builder
	for _, character := range value {
		switch character {
		case '\\', '%', '_':
			builder.WriteRune('\\')
		}
		builder.WriteRune(character)
	}
	return builder.String()
}

func snippetValue(value string) string {
	trimmed := strings.NewReplacer("*", "", "?", "").Replace(value)
	return strings.TrimSpace(trimmed)
}

// normalizeDate expands a date-only lower bound so it compares correctly
// against the RFC3339 timestamps stored in the index.
func normalizeDate(value string, inclusive bool) (string, error) {
	if _, err := time.Parse("2006-01-02", value); err == nil {
		return value + "T00:00:00Z", nil
	}
	if _, err := time.Parse(time.RFC3339, value); err == nil {
		return value, nil
	}
	return "", fmt.Errorf("invalid date %q: use YYYY-MM-DD or RFC3339", value)
}

// normalizeDateUpper expands an inclusive date-only upper bound to the end of
// that day, so [2026-09-01 TO 2026-09-01] covers the whole day.
func normalizeDateUpper(value string, inclusive bool) (string, error) {
	if _, err := time.Parse("2006-01-02", value); err == nil {
		if inclusive {
			return value + "T23:59:59Z", nil
		}
		return value, nil
	}
	if _, err := time.Parse(time.RFC3339, value); err == nil {
		return value, nil
	}
	return "", fmt.Errorf("invalid date %q: use YYYY-MM-DD or RFC3339", value)
}
