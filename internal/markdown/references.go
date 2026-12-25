package markdown

import (
	"fmt"
	"slices"
	"strings"
)

const referenceBreadcrumbSeparator = " > "

// ReferenceIndex is a reusable lookup of every graph-backed reference target in
// a workspace. Building it normalizes the document list once, so resolving many
// tokens or many documents does not rebuild and rescan the target list for each
// call.
type ReferenceIndex struct {
	targets      []ReferenceTarget
	byID         map[string][]ReferenceTarget
	byBreadcrumb map[string][]ReferenceTarget
	byTitle      map[string][]ReferenceTarget
	byGraphTitle map[string][]ReferenceTarget
}

// BuildReferenceIndex normalizes the documents once and indexes their reference
// targets for constant-time lookup. The index is read-only after creation and
// safe to share across goroutines.
func BuildReferenceIndex(documents []WorkspaceDocument) (*ReferenceIndex, error) {
	index := &ReferenceIndex{
		targets:      make([]ReferenceTarget, 0, len(documents)),
		byID:         make(map[string][]ReferenceTarget, len(documents)),
		byBreadcrumb: make(map[string][]ReferenceTarget, len(documents)),
		byTitle:      make(map[string][]ReferenceTarget, len(documents)),
		byGraphTitle: make(map[string][]ReferenceTarget, len(documents)),
	}

	for _, item := range documents {
		normalizedItem, err := NormalizeWorkspaceDocument(item)
		if err != nil {
			return nil, err
		}
		target, ok := referenceTargetFromDocument(normalizedItem)
		if !ok {
			continue
		}

		index.targets = append(index.targets, target)
		idKey := normalizeReferenceLookupKey(target.ID)
		index.byID[idKey] = append(index.byID[idKey], target)
		breadcrumbKey := normalizeReferenceLookupKey(target.Breadcrumb)
		index.byBreadcrumb[breadcrumbKey] = append(index.byBreadcrumb[breadcrumbKey], target)
		titleKey := normalizeReferenceLookupKey(target.Title)
		index.byTitle[titleKey] = append(index.byTitle[titleKey], target)
		if target.Graph != "" {
			graphTitleKey := referenceGraphTitleKey(target.Graph, titleKey)
			index.byGraphTitle[graphTitleKey] = append(index.byGraphTitle[graphTitleKey], target)
		}
	}

	return index, nil
}

// Targets returns the indexed reference targets in document order.
func (index *ReferenceIndex) Targets() []ReferenceTarget {
	if index == nil {
		return nil
	}
	return index.targets
}

// ResolveTarget resolves one inline reference target using exact id, exact
// breadcrumb, same-graph title, then globally unique title matching.
func (index *ReferenceIndex) ResolveTarget(rawTarget string, sourceGraph string) (ReferenceTarget, bool) {
	if index == nil {
		return ReferenceTarget{}, false
	}

	lookupKey := normalizeReferenceLookupKey(rawTarget)
	if lookupKey == "" {
		return ReferenceTarget{}, false
	}

	if match, ok := uniqueReferenceTargetFromBucket(index.byID[lookupKey]); ok {
		return match, true
	}
	if match, ok := uniqueReferenceTargetFromBucket(index.byBreadcrumb[lookupKey]); ok {
		return match, true
	}

	trimmedSourceGraph := strings.TrimSpace(sourceGraph)
	if trimmedSourceGraph != "" {
		if match, ok := uniqueReferenceTargetFromBucket(index.byGraphTitle[referenceGraphTitleKey(trimmedSourceGraph, lookupKey)]); ok {
			return match, true
		}
	}

	if match, ok := uniqueReferenceTargetFromBucket(index.byTitle[lookupKey]); ok {
		return match, true
	}

	return ReferenceTarget{}, false
}

// ResolveInlineReferences resolves all unique inline-reference tokens present
// in the source document body against this index.
func (index *ReferenceIndex) ResolveInlineReferences(source WorkspaceDocument) ([]ResolvedInlineReference, error) {
	normalizedSource, err := NormalizeWorkspaceDocument(source)
	if err != nil {
		return nil, err
	}

	body, sourceGraph := documentBodyAndGraph(normalizedSource.Document)
	if body == "" {
		return nil, nil
	}

	rawTargets := InlineReferenceIDs(body)
	if len(rawTargets) == 0 {
		return nil, nil
	}

	resolved := make([]ResolvedInlineReference, 0, len(rawTargets))
	for _, rawTarget := range rawTargets {
		target, ok := index.ResolveTarget(rawTarget, sourceGraph)
		if !ok {
			continue
		}
		resolved = append(resolved, ResolvedInlineReference{
			Token:  "[[" + rawTarget + "]]",
			Raw:    rawTarget,
			Target: target,
		})
	}

	return resolved, nil
}

// RemoveInlineReferencesTo drops inline reference tokens in body whose resolved
// target is deletedID, returning the modified body. Tokens that resolve to a
// different document (or cannot be resolved) are preserved. Escaped tokens
// (\[[...]]) are normalized so the removed token set matches what validation
// reports. When nothing resolves to deletedID the original body is returned
// unchanged.
func (index *ReferenceIndex) RemoveInlineReferencesTo(body string, sourceGraph string, deletedID string) string {
	if body == "" || deletedID == "" || index == nil {
		return body
	}

	normalized := NormalizeInlineReferenceTokens(body)
	var output strings.Builder
	last := 0
	removed := false
	for _, loc := range inlineReferencePattern.FindAllStringIndex(normalized, -1) {
		token := normalized[loc[0]:loc[1]]
		rawTarget := strings.TrimSpace(token[2 : len(token)-2])
		resolved, ok := index.ResolveTarget(rawTarget, sourceGraph)
		if ok && resolved.ID == deletedID {
			output.WriteString(normalized[last:loc[0]])
			last = loc[1]
			removed = true
		}
	}
	if !removed {
		return body
	}
	output.WriteString(normalized[last:])
	return output.String()
}

// RewriteInlineReferenceTargets replaces exact inline reference targets while preserving non-matching tokens.
func RewriteInlineReferenceTargets(body string, replacements map[string]string) string {
	if body == "" || len(replacements) == 0 {
		return body
	}

	return inlineReferencePattern.ReplaceAllStringFunc(NormalizeInlineReferenceTokens(body), func(token string) string {
		rawTarget := strings.TrimSpace(token[2 : len(token)-2])
		replacement, ok := replacements[rawTarget]
		if !ok || strings.TrimSpace(replacement) == "" || replacement == rawTarget {
			return token
		}

		return "[[" + replacement + "]]"
	})
}

// RemoveInlineReferencesTo drops inline reference tokens in body whose resolved
// target is deletedID, returning the modified body. It builds a target index
// once for the call; callers that strip many documents should build one
// ReferenceIndex and use the method instead.
func RemoveInlineReferencesTo(body string, documents []WorkspaceDocument, sourceGraph string, deletedID string) string {
	if body == "" || deletedID == "" {
		return body
	}
	index, err := BuildReferenceIndex(documents)
	if err != nil {
		return body
	}
	return index.RemoveInlineReferencesTo(body, sourceGraph, deletedID)
}

// ReferenceTarget describes one graph-backed document that can be resolved from an inline reference token.
type ReferenceTarget struct {
	ID         string       `json:"id"`
	Type       DocumentType `json:"type"`
	Graph      string       `json:"graph"`
	Title      string       `json:"title"`
	Path       string       `json:"path"`
	Breadcrumb string       `json:"breadcrumb"`
}

// ResolvedInlineReference describes one inline token together with its resolved target.
type ResolvedInlineReference struct {
	Token  string
	Raw    string
	Target ReferenceTarget
}

// ReferenceBreadcrumb returns the canonical breadcrumb form for inline references.
func ReferenceBreadcrumb(graphPath string, title string) string {
	trimmedTitle := strings.TrimSpace(title)
	trimmedGraph := strings.TrimSpace(graphPath)
	if trimmedGraph == "" {
		return trimmedTitle
	}
	if trimmedTitle == "" {
		return trimmedGraph
	}
	return trimmedGraph + referenceBreadcrumbSeparator + trimmedTitle
}

// LookupReferenceTargets returns graph-backed documents that match an inline-reference authoring query.
func LookupReferenceTargets(documents []WorkspaceDocument, query string, sourceGraph string, limit int) ([]ReferenceTarget, error) {
	index, err := BuildReferenceIndex(documents)
	if err != nil {
		return nil, err
	}

	trimmedQuery := normalizeReferenceLookupKey(query)
	if trimmedQuery == "" {
		return nil, fmt.Errorf("reference lookup query must not be empty")
	}

	trimmedSourceGraph := strings.TrimSpace(sourceGraph)
	matches := make([]ReferenceTarget, 0, len(index.targets))
	for _, target := range index.targets {
		if referenceTargetMatchesQuery(target, trimmedQuery) {
			matches = append(matches, target)
		}
	}

	slices.SortFunc(matches, func(left, right ReferenceTarget) int {
		leftScore := referenceLookupScore(left, trimmedQuery, trimmedSourceGraph)
		rightScore := referenceLookupScore(right, trimmedQuery, trimmedSourceGraph)
		if leftScore != rightScore {
			return leftScore - rightScore
		}
		if left.Graph != right.Graph {
			return strings.Compare(left.Graph, right.Graph)
		}
		if left.Title != right.Title {
			return strings.Compare(left.Title, right.Title)
		}
		return strings.Compare(left.ID, right.ID)
	})

	if limit <= 0 || limit > len(matches) {
		limit = len(matches)
	}

	return matches[:limit], nil
}

// ResolveReferenceTarget resolves one inline reference target using exact id, exact breadcrumb,
// same-graph title, then globally unique title matching.
func ResolveReferenceTarget(documents []WorkspaceDocument, rawTarget string, sourceGraph string) (ReferenceTarget, bool, error) {
	index, err := BuildReferenceIndex(documents)
	if err != nil {
		return ReferenceTarget{}, false, err
	}
	target, ok := index.ResolveTarget(rawTarget, sourceGraph)
	return target, ok, nil
}

// ResolveInlineReferences resolves all unique inline-reference tokens present in the source document body.
func ResolveInlineReferences(documents []WorkspaceDocument, source WorkspaceDocument) ([]ResolvedInlineReference, error) {
	index, err := BuildReferenceIndex(documents)
	if err != nil {
		return nil, err
	}
	return index.ResolveInlineReferences(source)
}

func referenceGraphTitleKey(graphPath string, titleKey string) string {
	return graphPath + "\x00" + titleKey
}

func uniqueReferenceTargetFromBucket(targets []ReferenceTarget) (ReferenceTarget, bool) {
	if len(targets) != 1 {
		return ReferenceTarget{}, false
	}
	return targets[0], true
}

func referenceTargetFromDocument(item WorkspaceDocument) (ReferenceTarget, bool) {
	if item.Document.Kind() == HomeType {
		return ReferenceTarget{}, false
	}
	return buildReferenceTarget(item.Path, item.Document.ID(), item.Document.Kind(), item.Document.Graph(), item.Document.Title()), true
}

func buildReferenceTarget(path string, id string, documentType DocumentType, graphPath string, title string) ReferenceTarget {
	trimmedTitle := strings.TrimSpace(title)
	if trimmedTitle == "" {
		trimmedTitle = strings.TrimSpace(id)
	}
	trimmedGraph := strings.TrimSpace(graphPath)
	return ReferenceTarget{
		ID:         strings.TrimSpace(id),
		Type:       documentType,
		Graph:      trimmedGraph,
		Title:      trimmedTitle,
		Path:       path,
		Breadcrumb: ReferenceBreadcrumb(trimmedGraph, trimmedTitle),
	}
}

func referenceTargetMatchesQuery(target ReferenceTarget, normalizedQuery string) bool {
	if normalizedQuery == "" {
		return false
	}

	return strings.Contains(normalizeReferenceLookupKey(target.Title), normalizedQuery) ||
		strings.Contains(normalizeReferenceLookupKey(target.Breadcrumb), normalizedQuery) ||
		strings.Contains(normalizeReferenceLookupKey(target.ID), normalizedQuery) ||
		strings.Contains(normalizeReferenceLookupKey(target.Graph), normalizedQuery) ||
		strings.Contains(normalizeReferenceLookupKey(target.Path), normalizedQuery)
}

func referenceLookupScore(target ReferenceTarget, normalizedQuery string, sourceGraph string) int {
	titleKey := normalizeReferenceLookupKey(target.Title)
	breadcrumbKey := normalizeReferenceLookupKey(target.Breadcrumb)
	idKey := normalizeReferenceLookupKey(target.ID)

	switch {
	case breadcrumbKey == normalizedQuery:
		return 0
	case target.Graph == sourceGraph && titleKey == normalizedQuery:
		return 1
	case titleKey == normalizedQuery:
		return 2
	case idKey == normalizedQuery:
		return 3
	case target.Graph == sourceGraph && strings.HasPrefix(titleKey, normalizedQuery):
		return 4
	case strings.HasPrefix(titleKey, normalizedQuery):
		return 5
	case strings.Contains(breadcrumbKey, normalizedQuery):
		return 6
	default:
		return 7
	}
}

func normalizeReferenceLookupKey(value string) string {
	return strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(value)), " "))
}

func documentBodyAndGraph(document Document) (string, string) {
	switch value := document.(type) {
	case HomeDocument:
		return value.Body, ""
	case NoteDocument:
		return value.Body, value.Metadata.Graph
	case TaskDocument:
		return value.Body, value.Metadata.Graph
	case CommandDocument:
		return value.Body, value.Metadata.Graph
	default:
		return "", ""
	}
}
