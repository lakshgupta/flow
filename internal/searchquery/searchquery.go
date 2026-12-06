// Package searchquery parses the Elasticsearch-style query string accepted by
// Flow search and compiles it to SQL over the derived index.
//
// The grammar is a deliberate subset of Elasticsearch's query_string syntax:
// terms, quoted phrases, field:value pairs, boolean operators, parentheses,
// +required/-excluded prefixes, wildcards, ranges, and _exists_. Values are
// always bound as SQL parameters; only field names from the registry in
// compile.go ever reach the statement text.
package searchquery

import (
	"fmt"
	"strings"
	"unicode"
)

// maxClauses bounds how many terms one compiled query may contain. Each term
// expands to several bound parameters (one per searched field), so this keeps
// the statement comfortably below SQLite's variable limit.
const maxClauses = 16

// SyntaxError reports a query string that cannot be parsed or compiled.
type SyntaxError struct {
	Message string
	// Position is the 1-based character offset of the failure, or 0 when the
	// problem is not tied to one character.
	Position int
}

func (err *SyntaxError) Error() string {
	if err.Position > 0 {
		return fmt.Sprintf("%s (at character %d)", err.Message, err.Position)
	}
	return err.Message
}

// Query is one parsed search expression.
type Query struct {
	Root Node
	raw  string
}

// Raw returns the query string exactly as it was parsed.
func (query *Query) Raw() string {
	if query == nil {
		return ""
	}
	return query.raw
}

// Node is one element of the parsed query.
type Node interface {
	node()
}

// MatchAll matches every indexed document.
type MatchAll struct{}

// Match is one term or phrase, optionally scoped to a canonical field.
type Match struct {
	// Field is the canonical field name; empty means every text field.
	Field  string
	Value  string
	Phrase bool
}

// And requires both children.
type And struct {
	Left  Node
	Right Node
}

// Or requires either child.
type Or struct {
	Left  Node
	Right Node
}

// Not excludes its child, matching everything else.
type Not struct {
	Child Node
}

// Exists requires a field to be non-empty.
type Exists struct {
	Field string
}

// Range constrains a date field between two bounds. An empty bound is open.
type Range struct {
	Field        string
	Lower        string
	Upper        string
	IncludeLower bool
	IncludeUpper bool
}

func (MatchAll) node() {}
func (Match) node()    {}
func (And) node()      {}
func (Or) node()       {}
func (Not) node()      {}
func (Exists) node()   {}
func (Range) node()    {}

type tokenKind int

const (
	tokenEOF tokenKind = iota
	tokenWord
	tokenPhrase
	tokenFieldSep
	tokenLParen
	tokenRParen
	tokenPlus
	tokenMinus
	tokenNot
	tokenAnd
	tokenOr
	tokenLBracket
	tokenRBracket
	tokenLBrace
	tokenRBrace
	tokenTo
)

type token struct {
	kind tokenKind
	text string
	// position is the 0-based rune offset of the token in the query string.
	position int
}

func tokenLabel(tok token) string {
	switch tok.kind {
	case tokenEOF:
		return "end of query"
	case tokenPhrase:
		return "quoted phrase"
	}
	if tok.text != "" {
		return tok.text
	}
	return "token"
}

// Parse turns a query string into an AST. It rejects empty input and reports the
// character position of the first syntax error.
func Parse(input string) (*Query, error) {
	if strings.TrimSpace(input) == "" {
		return nil, &SyntaxError{Message: "search query must not be empty"}
	}

	tokens, err := lex([]rune(input))
	if err != nil {
		return nil, err
	}

	parser := &parser{tokens: tokens}
	root, err := parser.parseGroup(false)
	if err != nil {
		return nil, err
	}

	if next := parser.peek(); next.kind != tokenEOF {
		if next.kind == tokenRParen {
			return nil, parser.fail(next, "unexpected closing parenthesis")
		}
		return nil, parser.fail(next, fmt.Sprintf("unexpected %s", tokenLabel(next)))
	}

	return &Query{Root: root, raw: input}, nil
}

func lex(input []rune) ([]token, error) {
	tokens := make([]token, 0, 16)
	index := 0

	for index < len(input) {
		character := input[index]

		switch {
		case unicode.IsSpace(character):
			index++

		case character == '(':
			tokens = append(tokens, token{kind: tokenLParen, text: "(", position: index})
			index++

		case character == ')':
			tokens = append(tokens, token{kind: tokenRParen, text: ")", position: index})
			index++

		case character == '[':
			tokens = append(tokens, token{kind: tokenLBracket, text: "[", position: index})
			index++

		case character == ']':
			tokens = append(tokens, token{kind: tokenRBracket, text: "]", position: index})
			index++

		case character == '{':
			tokens = append(tokens, token{kind: tokenLBrace, text: "{", position: index})
			index++

		case character == '}':
			tokens = append(tokens, token{kind: tokenRBrace, text: "}", position: index})
			index++

		case character == ':':
			tokens = append(tokens, token{kind: tokenFieldSep, text: ":", position: index})
			index++

		case character == '+':
			tokens = append(tokens, token{kind: tokenPlus, text: "+", position: index})
			index++

		case character == '-':
			tokens = append(tokens, token{kind: tokenMinus, text: "-", position: index})
			index++

		case character == '!' && (index+1 >= len(input) || input[index+1] != '='):
			tokens = append(tokens, token{kind: tokenNot, text: "!", position: index})
			index++

		case character == '&' && index+1 < len(input) && input[index+1] == '&':
			tokens = append(tokens, token{kind: tokenAnd, text: "&&", position: index})
			index += 2

		case character == '|' && index+1 < len(input) && input[index+1] == '|':
			tokens = append(tokens, token{kind: tokenOr, text: "||", position: index})
			index += 2

		case character == '"':
			phraseStart := index
			index++
			var phrase strings.Builder
			closed := false
			for index < len(input) {
				current := input[index]
				if current == '\\' && index+1 < len(input) {
					phrase.WriteRune(input[index+1])
					index += 2
					continue
				}
				if current == '"' {
					closed = true
					index++
					break
				}
				phrase.WriteRune(current)
				index++
			}
			if !closed {
				return nil, &SyntaxError{Message: "unterminated quoted phrase", Position: phraseStart + 1}
			}
			if strings.TrimSpace(phrase.String()) == "" {
				return nil, &SyntaxError{Message: "empty quoted phrase", Position: phraseStart + 1}
			}
			tokens = append(tokens, token{kind: tokenPhrase, text: phrase.String(), position: phraseStart})

		default:
			wordStart := index
			var word strings.Builder
			for index < len(input) {
				current := input[index]
				if isWordDelimiter(current) {
					break
				}
				if current == '\\' && index+1 < len(input) {
					word.WriteRune(input[index+1])
					index += 2
					continue
				}
				word.WriteRune(current)
				index++
			}
			text := word.String()
			kind := tokenWord
			switch text {
			case "AND":
				kind = tokenAnd
			case "OR":
				kind = tokenOr
			case "NOT":
				kind = tokenNot
			case "TO":
				kind = tokenTo
			}
			tokens = append(tokens, token{kind: kind, text: text, position: wordStart})
		}
	}

	tokens = append(tokens, token{kind: tokenEOF, position: len(input)})
	return tokens, nil
}

func isWordDelimiter(character rune) bool {
	if unicode.IsSpace(character) {
		return true
	}
	switch character {
	case '(', ')', '[', ']', '{', '}', '"', ':':
		return true
	}
	return false
}

type parser struct {
	tokens       []token
	index        int
	defaultField string
}

func (parser *parser) peek() token {
	if parser.index >= len(parser.tokens) {
		return parser.tokens[len(parser.tokens)-1]
	}
	return parser.tokens[parser.index]
}

func (parser *parser) next() token {
	tok := parser.peek()
	if parser.index < len(parser.tokens) {
		parser.index++
	}
	return tok
}

func (parser *parser) fail(tok token, message string) error {
	return &SyntaxError{Message: message, Position: tok.position + 1}
}

// parseGroup parses clauses until the end of the query or, for a nested group,
// until its closing parenthesis. It applies Lucene's must/should/must-not
// semantics: + / AND require a clause, - / NOT exclude one, and ordinary
// adjacent clauses are alternatives (the Boolean default operator).
func (parser *parser) parseGroup(nested bool) (Node, error) {
	required := make([]Node, 0, 4)
	optional := make([]Node, 0, 4)
	excluded := make([]Node, 0, 2)
	occurrence := clauseOptional
	pendingOperator := false

	for {
		tok := parser.peek()
		if tok.kind == tokenEOF {
			if pendingOperator {
				return nil, parser.fail(tok, "expected a term")
			}
			break
		}
		if tok.kind == tokenRParen {
			if !nested {
				return nil, parser.fail(tok, "unexpected closing parenthesis")
			}
			if pendingOperator {
				return nil, parser.fail(tok, "expected a term")
			}
			break
		}
		if pendingOperator && (tok.kind == tokenAnd || tok.kind == tokenOr) {
			return nil, parser.fail(tok, fmt.Sprintf("expected a term, found %s", tokenLabel(tok)))
		}

		switch tok.kind {
		case tokenAnd:
			if len(required) == 0 && len(optional) == 0 {
				return nil, parser.fail(tok, "AND must follow a term")
			}
			// Lucene requires both sides of an explicit AND. Promote the clause
			// immediately before this operator if it was only optional.
			if occurrence == clauseOptional && len(optional) > 0 {
				required = append(required, optional[len(optional)-1])
				optional = optional[:len(optional)-1]
			}
			occurrence = clauseRequired
			pendingOperator = true
			parser.next()
			continue

		case tokenOr:
			if len(required) == 0 && len(optional) == 0 {
				return nil, parser.fail(tok, "OR must follow a term")
			}
			occurrence = clauseOptional
			pendingOperator = true
			parser.next()
			continue

		case tokenPlus:
			occurrence = clauseRequired
			pendingOperator = true
			parser.next()
			continue

		case tokenMinus, tokenNot:
			occurrence = clauseExcluded
			pendingOperator = true
			parser.next()
			continue
		}

		clause, err := parser.parseClause()
		if err != nil {
			return nil, err
		}

		switch occurrence {
		case clauseRequired:
			required = append(required, clause)
		case clauseExcluded:
			excluded = append(excluded, clause)
		default:
			optional = append(optional, clause)
		}

		occurrence = clauseOptional
		pendingOperator = false
	}

	return combineClauses(required, optional, excluded), nil
}

type clauseOccurrence int

const (
	clauseOptional clauseOccurrence = iota
	clauseRequired
	clauseExcluded
)

func combineClauses(required, optional, excluded []Node) Node {
	var positive Node
	switch {
	case len(required) > 0:
		positive = joinNodes(required, false)
	case len(optional) > 0:
		positive = joinNodes(optional, true)
	}

	var negative Node
	if len(excluded) > 0 {
		negative = Not{Child: joinNodes(excluded, true)}
	}

	switch {
	case positive == nil && negative == nil:
		return MatchAll{}
	case positive == nil:
		return negative
	case negative == nil:
		return positive
	default:
		return And{Left: positive, Right: negative}
	}
}

func joinNodes(nodes []Node, useOr bool) Node {
	result := nodes[0]
	for _, node := range nodes[1:] {
		if useOr {
			result = Or{Left: result, Right: node}
			continue
		}
		result = And{Left: result, Right: node}
	}
	return result
}

func (parser *parser) parseClause() (Node, error) {
	tok := parser.peek()

	switch tok.kind {
	case tokenLParen:
		parser.next()
		if parser.peek().kind == tokenRParen {
			return nil, parser.fail(parser.peek(), "empty group")
		}
		inner, err := parser.parseNestedGroup(parser.defaultField)
		if err != nil {
			return nil, err
		}
		if parser.peek().kind != tokenRParen {
			return nil, parser.fail(parser.peek(), "missing closing parenthesis")
		}
		parser.next()
		return inner, nil

	case tokenPhrase:
		parser.next()
		return matchNode(parser.defaultField, tok.text, true), nil

	case tokenWord:
		parser.next()
		if parser.peek().kind == tokenFieldSep {
			parser.next()
			return parser.parseFieldValue(tok)
		}
		return matchNode(parser.defaultField, tok.text, false), nil

	case tokenEOF:
		return nil, parser.fail(tok, "expected a term")

	default:
		return nil, parser.fail(tok, fmt.Sprintf("unexpected %s", tokenLabel(tok)))
	}
}

func (parser *parser) parseNestedGroup(defaultField string) (Node, error) {
	previous := parser.defaultField
	parser.defaultField = defaultField
	inner, err := parser.parseGroup(true)
	parser.defaultField = previous
	return inner, err
}

func (parser *parser) parseFieldValue(fieldToken token) (Node, error) {
	if strings.EqualFold(fieldToken.text, "_exists_") {
		target := parser.peek()
		if target.kind != tokenWord && target.kind != tokenPhrase {
			return nil, parser.fail(target, "_exists_ must be followed by a field name")
		}
		parser.next()
		field, ok := canonicalField(target.text)
		if !ok {
			return nil, parser.fail(target, unknownFieldMessage(target.text))
		}
		return Exists{Field: field}, nil
	}

	field, ok := canonicalField(fieldToken.text)
	if !ok {
		return nil, parser.fail(fieldToken, unknownFieldMessage(fieldToken.text))
	}

	switch tok := parser.peek(); tok.kind {
	case tokenLParen:
		parser.next()
		if parser.peek().kind == tokenRParen {
			return nil, parser.fail(parser.peek(), "empty group")
		}
		inner, err := parser.parseNestedGroup(field)
		if err != nil {
			return nil, err
		}
		if parser.peek().kind != tokenRParen {
			return nil, parser.fail(parser.peek(), "missing closing parenthesis")
		}
		parser.next()
		return inner, nil

	case tokenLBracket, tokenLBrace:
		return parser.parseRange(field, tok)

	case tokenPhrase:
		parser.next()
		return matchNode(field, tok.text, true), nil

	case tokenWord:
		parser.next()
		if parser.peek().kind == tokenFieldSep {
			return nil, parser.fail(parser.peek(), "nested fields are not supported")
		}
		return matchNode(field, tok.text, false), nil

	default:
		return nil, parser.fail(tok, "expected a value after ':'")
	}
}

func (parser *parser) parseRange(field string, opening token) (Node, error) {
	includeLower := opening.kind == tokenLBracket
	parser.next()

	lower, err := parser.parseRangeBound()
	if err != nil {
		return nil, err
	}

	if parser.peek().kind != tokenTo {
		return nil, parser.fail(parser.peek(), "range must contain TO")
	}
	parser.next()

	upper, err := parser.parseRangeBound()
	if err != nil {
		return nil, err
	}

	includeUpper := parser.peek().kind == tokenRBracket
	if parser.peek().kind != tokenRBracket && parser.peek().kind != tokenRBrace {
		return nil, parser.fail(parser.peek(), "range is missing its closing bracket")
	}
	parser.next()

	return Range{
		Field:        field,
		Lower:        lower,
		Upper:        upper,
		IncludeLower: includeLower,
		IncludeUpper: includeUpper,
	}, nil
}

func (parser *parser) parseRangeBound() (string, error) {
	tok := parser.peek()
	switch tok.kind {
	case tokenWord, tokenPhrase:
		parser.next()
		return tok.text, nil
	default:
		return "", parser.fail(tok, "range bounds must be values or *")
	}
}

func matchNode(field string, value string, phrase bool) Node {
	if field == "" {
		if value == "*" && !phrase {
			return MatchAll{}
		}
		return Match{Value: value, Phrase: phrase}
	}
	if value == "*" && !phrase {
		return Exists{Field: field}
	}
	return Match{Field: field, Value: value, Phrase: phrase}
}

func unknownFieldMessage(name string) string {
	return fmt.Sprintf("unknown field %q; valid fields are %s", name, strings.Join(fieldNames(), ", "))
}
