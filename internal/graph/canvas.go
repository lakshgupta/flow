package graph

import (
	"fmt"
	"net/url"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/lex/flow/internal/markdown"
)

const (
	graphCanvasOriginX             = 140.0
	graphCanvasOriginY             = 120.0
	graphCanvasLayerColumnSpacing  = 320.0
	graphCanvasNodeRowSpacing      = 190.0
	graphCanvasMagneticThresholdPx = 18.0
)

// GraphCanvasPosition stores the x/y coordinates used by the graph canvas.
type GraphCanvasPosition struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// GraphCanvasNodeLayout stores persisted node layout state.
type GraphCanvasNodeLayout struct {
	Position GraphCanvasPosition
	Width    *float64
	Height   *float64
	ZIndex   *int
}

// GraphCanvasLayerGuide marks one seeded vertical layer band that the UI can use for subtle drag guidance.
type GraphCanvasLayerGuide struct {
	Layer int     `json:"layer"`
	X     float64 `json:"x"`
}

// GraphCanvasLayerGuidance exposes the seeded layer bands and magnetic snap threshold for the canvas.
type GraphCanvasLayerGuidance struct {
	MagneticThresholdPx float64                 `json:"magneticThresholdPx"`
	Guides              []GraphCanvasLayerGuide `json:"guides"`
}

// GraphCanvasNode holds the metadata needed to render one canvas node.
type GraphCanvasNode struct {
	ID                string   `json:"id"`
	Type              string   `json:"type"`
	Shape             string   `json:"shape,omitempty"`
	FeatureSlug       string   `json:"featureSlug"`
	Graph             string   `json:"graph"`
	Title             string   `json:"title"`
	Description       string   `json:"description"`
	Path              string   `json:"path"`
	Tags              []string `json:"tags,omitempty"`
	CreatedAt         string   `json:"createdAt,omitempty"`
	UpdatedAt         string   `json:"updatedAt,omitempty"`
	PreviewKind       string   `json:"previewKind,omitempty"`
	PreviewURL        string   `json:"previewURL,omitempty"`
	PreviewName       string   `json:"previewName,omitempty"`
	PreviewAssetCount int      `json:"previewAssetCount,omitempty"`
	// NodeColor is the per-node color override (a GraphDirectoryColorId value such as "rose" or
	// "sky"). When non-empty, the canvas renders this node with the specified color instead of
	// inheriting the graph directory color.
	NodeColor         string              `json:"nodeColor,omitempty"`
	Status            string              `json:"status,omitempty"`
	Start             string              `json:"start,omitempty"`
	Due               string              `json:"due,omitempty"`
	Position          GraphCanvasPosition `json:"position"`
	PositionPersisted bool                `json:"positionPersisted"`
	Width             float64             `json:"width,omitempty"`
	Height            float64             `json:"height,omitempty"`
	ZIndex            int                 `json:"zIndex,omitempty"`
	links             []markdown.NodeLink
	references        []graphCanvasReference
	orderIndex        int
}

var markdownImageTargetPattern = regexp.MustCompile(`!\[[^\]]*\]\(([^)]+)\)`)
var markdownLinkTargetPattern = regexp.MustCompile(`\[[^\]]+\]\(([^)]+)\)`)

type graphCanvasReference struct {
	TargetID string
	Context  string
}

// GraphCanvasEdge stores one projected relationship between two visible canvas nodes.
type GraphCanvasEdge struct {
	ID            string   `json:"id"`
	Source        string   `json:"source"`
	Target        string   `json:"target"`
	Kind          string   `json:"kind"`
	Context       string   `json:"context,omitempty"`
	Relationships []string `json:"relationships,omitempty"`
}

// GraphCanvasView is the unified graph payload consumed by the canvas surface.
type GraphCanvasView struct {
	SelectedGraph   string                   `json:"selectedGraph"`
	AvailableGraphs []string                 `json:"availableGraphs"`
	LayerGuidance   GraphCanvasLayerGuidance `json:"layerGuidance"`
	Nodes           []GraphCanvasNode        `json:"nodes"`
	Edges           []GraphCanvasEdge        `json:"edges"`
}

// BuildGraphCanvasView computes the canvas payload for one selected graph scope.
// Persisted positions are keyed by document id within the selected graph canvas scope.
func BuildGraphCanvasView(documents []markdown.WorkspaceDocument, selectedGraph string, persistedLayouts map[string]GraphCanvasNodeLayout) (GraphCanvasView, error) {
	trimmedSelectedGraph := strings.TrimSpace(selectedGraph)
	if trimmedSelectedGraph == "" {
		return GraphCanvasView{}, fmt.Errorf("selected graph must not be empty")
	}

	availableGraphs := collectAvailableGraphScopes(documents)
	if len(availableGraphs) == 0 {
		return GraphCanvasView{}, fmt.Errorf("selected graph %q does not exist", trimmedSelectedGraph)
	}
	if !slices.Contains(availableGraphs, trimmedSelectedGraph) {
		return GraphCanvasView{}, fmt.Errorf("selected graph %q does not exist", trimmedSelectedGraph)
	}

	nodesByID := map[string]GraphCanvasNode{}
	allNodesByID := map[string]GraphCanvasNode{}
	crossGraphTargets := map[string]struct{}{}
	orderedIDs := []string{}
	visibleDocuments := make([]markdown.WorkspaceDocument, 0)

	for _, item := range documents {
		node, graphPath, ok, err := buildGraphCanvasNode(item)
		if err != nil {
			return GraphCanvasView{}, err
		}
		if !ok {
			continue
		}

		allNodesByID[node.ID] = node
		if !graphScopeContains(trimmedSelectedGraph, graphPath) {
			continue
		}

		node.orderIndex = len(orderedIDs)
		nodesByID[node.ID] = node
		orderedIDs = append(orderedIDs, node.ID)
		visibleDocuments = append(visibleDocuments, item)
	}

	referenceIndex, err := markdown.BuildReferenceIndex(documents)
	if err != nil {
		return GraphCanvasView{}, fmt.Errorf("build reference index: %w", err)
	}

	for _, item := range visibleDocuments {
		sourceID, sourceGraph, ok := graphCanvasDocumentIdentity(item.Document)
		if !ok {
			continue
		}

		sourceNode, ok := nodesByID[sourceID]
		if !ok {
			continue
		}

		resolved, err := referenceIndex.ResolveInlineReferences(item)
		if err != nil {
			return GraphCanvasView{}, fmt.Errorf("resolve graph canvas references for %s: %w", sourceID, err)
		}

		for _, reference := range resolved {
			targetNode, ok := allNodesByID[reference.Target.ID]
			if !ok {
				targetNode = buildGraphCanvasReferenceNode(reference.Target)
				allNodesByID[targetNode.ID] = targetNode
			}

			if targetNode.Graph != sourceGraph {
				crossGraphTargets[targetNode.ID] = struct{}{}
			}

			if _, exists := nodesByID[targetNode.ID]; !exists {
				targetNode.orderIndex = len(orderedIDs)
				nodesByID[targetNode.ID] = targetNode
				orderedIDs = append(orderedIDs, targetNode.ID)
			}

			sourceNode.references = appendGraphCanvasReference(sourceNode.references, targetNode.ID, reference.Target.Breadcrumb)
		}

		nodesByID[sourceID] = sourceNode
	}

	for id := range crossGraphTargets {
		node := nodesByID[id]
		node.Shape = "circle"
		nodesByID[id] = node
	}

	seedPlan := seedGraphCanvasPositions(nodesByID, orderedIDs)
	for _, id := range orderedIDs {
		node := nodesByID[id]
		if layout, ok := persistedLayouts[id]; ok {
			node.Position = layout.Position
			node.PositionPersisted = true
			if layout.Width != nil && *layout.Width > 0 {
				node.Width = *layout.Width
			}
			if layout.Height != nil && *layout.Height > 0 {
				node.Height = *layout.Height
			}
			if layout.ZIndex != nil {
				node.ZIndex = *layout.ZIndex
			}
		} else {
			node.Position = seedPlan.Positions[id]
		}
		nodesByID[id] = node
	}

	nodes := make([]GraphCanvasNode, 0, len(orderedIDs))
	for _, id := range orderedIDs {
		nodes = append(nodes, nodesByID[id])
	}
	sortGraphCanvasNodes(nodes)

	edges := buildGraphCanvasEdges(nodesByID)

	return GraphCanvasView{
		SelectedGraph:   trimmedSelectedGraph,
		AvailableGraphs: availableGraphs,
		LayerGuidance:   seedPlan.Guidance,
		Nodes:           nodes,
		Edges:           edges,
	}, nil
}

func graphCanvasDocumentIdentity(document markdown.Document) (string, string, bool) {
	if document.Kind() == markdown.HomeType {
		return "", "", false
	}
	return document.ID(), document.Graph(), true
}

func buildGraphCanvasReferenceNode(target markdown.ReferenceTarget) GraphCanvasNode {
	featureSlug := strings.TrimSpace(target.Graph)
	if parts := strings.Split(featureSlug, "/"); len(parts) > 0 && parts[0] != "" {
		featureSlug = parts[0]
	}

	return GraphCanvasNode{
		ID:          target.ID,
		Type:        string(target.Type),
		FeatureSlug: featureSlug,
		Graph:       target.Graph,
		Title:       target.Title,
		Description: "",
		Path:        target.Path,
	}
}

func appendGraphCanvasReference(references []graphCanvasReference, targetID string, context string) []graphCanvasReference {
	for _, reference := range references {
		if reference.TargetID == targetID {
			return references
		}
	}

	return append(references, graphCanvasReference{TargetID: targetID, Context: context})
}

type graphCanvasSeedPlan struct {
	Positions map[string]GraphCanvasPosition
	Guidance  GraphCanvasLayerGuidance
}

func buildGraphCanvasNode(item markdown.WorkspaceDocument) (GraphCanvasNode, string, bool, error) {
	featureSlug, graphPath, ok, err := canvasPathMetadata(item.Path)
	if err != nil {
		return GraphCanvasNode{}, "", false, err
	}
	if !ok {
		return GraphCanvasNode{}, "", false, nil
	}

	d := item.Document

	if d.Kind() == markdown.HomeType {
		return GraphCanvasNode{}, "", false, nil
	}

	previewKind, previewURL, previewName, previewAssetCount := extractCanvasPreview(d.BodyContent())

	node := GraphCanvasNode{
		ID:                d.ID(),
		Type:              string(d.Kind()),
		FeatureSlug:       featureSlug,
		Graph:             graphPath,
		Title:             d.Title(),
		Description:       d.Description(),
		Path:              item.Path,
		Tags:              slices.Clone(d.Tags()),
		CreatedAt:         d.CreatedAt(),
		UpdatedAt:         d.UpdatedAt(),
		PreviewKind:       previewKind,
		PreviewURL:        previewURL,
		PreviewName:       previewName,
		PreviewAssetCount: previewAssetCount,
		NodeColor:         d.Color(),
		links:             cloneNodeLinks(d.Links()),
	}

	if taskDoc, ok := d.(markdown.TaskDocument); ok {
		node.Status = taskDoc.Metadata.Status
		node.Start = taskDoc.Metadata.Start
		node.Due = taskDoc.Metadata.Due
	}

	return node, graphPath, true, nil
}

type canvasPreviewCandidate struct {
	target string
	path   string
	kind   string
	name   string
}

func extractCanvasPreview(body string) (string, string, string, int) {
	candidates := make([]canvasPreviewCandidate, 0)
	seenPaths := make(map[string]struct{})
	for _, match := range markdownImageTargetPattern.FindAllStringSubmatch(body, -1) {
		target := strings.TrimSpace(match[1])
		assetPath := canvasAssetPathFromTarget(target)
		if assetPath == "" {
			continue
		}

		name := filepath.Base(assetPath)
		if isImageFileExtension(filepath.Ext(name)) {
			candidates = append(candidates, canvasPreviewCandidate{target: target, path: assetPath, kind: "image", name: name})
			seenPaths[assetPath] = struct{}{}
		}
	}

	for _, match := range markdownLinkTargetPattern.FindAllStringSubmatch(body, -1) {
		target := strings.TrimSpace(match[1])
		assetPath := canvasAssetPathFromTarget(target)
		if assetPath == "" {
			continue
		}

		name := filepath.Base(assetPath)
		extension := strings.ToLower(filepath.Ext(name))
		kind := "file"
		if isImageFileExtension(extension) {
			kind = "image"
		} else if extension == ".pdf" {
			kind = "pdf"
		}

		candidates = append(candidates, canvasPreviewCandidate{target: target, path: assetPath, kind: kind, name: name})
		seenPaths[assetPath] = struct{}{}
	}

	if len(candidates) == 0 {
		return "", "", "", 0
	}

	first := candidates[0]
	return first.kind, first.target, first.name, len(seenPaths)
}

func canvasAssetPathFromTarget(target string) string {
	if !strings.HasPrefix(target, "/api/files?") {
		return ""
	}

	parsed, err := url.Parse(target)
	if err != nil {
		return ""
	}

	pathValue := strings.TrimSpace(parsed.Query().Get("path"))
	if pathValue == "" {
		return ""
	}

	decoded, err := url.QueryUnescape(pathValue)
	if err != nil {
		return ""
	}

	return decoded
}

func isImageFileExtension(ext string) bool {
	switch strings.ToLower(ext) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp":
		return true
	default:
		return false
	}
}

func canvasPathMetadata(path string) (string, string, bool, error) {
	graphPath, ok, err := markdown.GraphPathFromWorkspacePath(path)
	if err != nil {
		return "", "", false, err
	}
	if !ok {
		return "", "", false, nil
	}

	parts := strings.Split(graphPath, "/")
	return parts[0], graphPath, true, nil
}

func collectAvailableGraphScopes(documents []markdown.WorkspaceDocument) []string {
	seen := map[string]struct{}{}
	graphs := []string{}

	for _, item := range documents {
		_, graphPath, ok, err := canvasPathMetadata(item.Path)
		if err != nil || !ok {
			continue
		}

		parts := strings.Split(graphPath, "/")
		for index := range parts {
			scope := strings.Join(parts[:index+1], "/")
			if _, ok := seen[scope]; ok {
				continue
			}

			seen[scope] = struct{}{}
			graphs = append(graphs, scope)
		}
	}

	slices.Sort(graphs)
	return graphs
}

func graphScopeContains(selectedGraph string, graphPath string) bool {
	return graphPath == selectedGraph || strings.HasPrefix(graphPath, selectedGraph+"/")
}

// GraphCanvasVisibleDocumentIDs returns the IDs the canvas shows for a graph
// scope: documents inside the scope plus inline-reference targets of those
// documents. It mirrors BuildGraphCanvasView without building node payloads,
// layout, or edges.
func GraphCanvasVisibleDocumentIDs(documents []markdown.WorkspaceDocument, selectedGraph string) ([]string, error) {
	trimmedSelectedGraph := strings.TrimSpace(selectedGraph)
	if trimmedSelectedGraph == "" {
		return nil, fmt.Errorf("selected graph must not be empty")
	}

	availableGraphs := collectAvailableGraphScopes(documents)
	if len(availableGraphs) == 0 {
		return nil, fmt.Errorf("selected graph %q does not exist", trimmedSelectedGraph)
	}
	if !slices.Contains(availableGraphs, trimmedSelectedGraph) {
		return nil, fmt.Errorf("selected graph %q does not exist", trimmedSelectedGraph)
	}

	allIDs := make(map[string]struct{}, len(documents))
	visibleDocuments := make([]markdown.WorkspaceDocument, 0, len(documents))
	orderedIDs := make([]string, 0, len(documents))
	seen := make(map[string]struct{}, len(documents))

	for _, item := range documents {
		id, graphPath, ok := graphCanvasDocumentIdentity(item.Document)
		if !ok || id == "" {
			continue
		}
		allIDs[id] = struct{}{}
		if !graphScopeContains(trimmedSelectedGraph, graphPath) {
			continue
		}
		visibleDocuments = append(visibleDocuments, item)
		if _, exists := seen[id]; !exists {
			seen[id] = struct{}{}
			orderedIDs = append(orderedIDs, id)
		}
	}

	referenceIndex, err := markdown.BuildReferenceIndex(documents)
	if err != nil {
		return nil, fmt.Errorf("build reference index: %w", err)
	}
	for _, item := range visibleDocuments {
		resolved, err := referenceIndex.ResolveInlineReferences(item)
		if err != nil {
			return nil, fmt.Errorf("resolve graph canvas references: %w", err)
		}
		for _, reference := range resolved {
			targetID := reference.Target.ID
			if _, exists := allIDs[targetID]; !exists {
				continue
			}
			if _, exists := seen[targetID]; exists {
				continue
			}
			seen[targetID] = struct{}{}
			orderedIDs = append(orderedIDs, targetID)
		}
	}

	return orderedIDs, nil
}

func seedGraphCanvasPositions(nodesByID map[string]GraphCanvasNode, orderedIDs []string) graphCanvasSeedPlan {
	adjacency, indegree := buildGraphCanvasAdjacency(nodesByID)
	layerByID, layerCount := buildGraphCanvasLayerPlan(nodesByID, orderedIDs, adjacency, indegree)
	byLayer := map[int][]string{}

	for _, id := range orderedIDs {
		layer := layerByID[id]
		byLayer[layer] = append(byLayer[layer], id)
	}

	positions := make(map[string]GraphCanvasPosition, len(orderedIDs))
	guides := make([]GraphCanvasLayerGuide, 0, layerCount)
	for layer := 0; layer < layerCount; layer++ {
		ids := byLayer[layer]
		slices.SortFunc(ids, func(left string, right string) int {
			return compareGraphCanvasSeedOrder(nodesByID[left], nodesByID[right])
		})

		guideX := graphCanvasOriginX + float64(layer)*graphCanvasLayerColumnSpacing
		guides = append(guides, GraphCanvasLayerGuide{Layer: layer, X: guideX})
		for row, id := range ids {
			positions[id] = GraphCanvasPosition{
				X: guideX,
				Y: graphCanvasOriginY + float64(row)*graphCanvasNodeRowSpacing,
			}
		}
	}

	return graphCanvasSeedPlan{
		Positions: positions,
		Guidance: GraphCanvasLayerGuidance{
			MagneticThresholdPx: graphCanvasMagneticThresholdPx,
			Guides:              guides,
		},
	}
}

func buildGraphCanvasAdjacency(nodesByID map[string]GraphCanvasNode) (map[string][]string, map[string]int) {
	adjacency := make(map[string][]string, len(nodesByID))
	indegree := make(map[string]int, len(nodesByID))

	for id := range nodesByID {
		indegree[id] = 0
	}

	for _, edge := range graphCanvasEdgesByPair(nodesByID) {
		adjacency[edge.Source] = append(adjacency[edge.Source], edge.Target)
		indegree[edge.Target]++
	}

	for id, targets := range adjacency {
		slices.SortFunc(targets, func(left string, right string) int {
			return compareGraphCanvasSeedOrder(nodesByID[left], nodesByID[right])
		})
		adjacency[id] = targets
	}

	return adjacency, indegree
}

func buildGraphCanvasLayerPlan(nodesByID map[string]GraphCanvasNode, orderedIDs []string, adjacency map[string][]string, indegree map[string]int) (map[string]int, int) {
	unresolved := make(map[string]struct{}, len(orderedIDs))
	ready := make([]string, 0, len(orderedIDs))
	layerByID := make(map[string]int, len(orderedIDs))

	for _, id := range orderedIDs {
		unresolved[id] = struct{}{}
		if indegree[id] == 0 {
			ready = append(ready, id)
		}
	}
	slices.SortFunc(ready, func(left string, right string) int {
		return compareGraphCanvasSeedOrder(nodesByID[left], nodesByID[right])
	})

	layer := 0
	for len(unresolved) > 0 {
		if len(ready) == 0 {
			cycleBreaker := earliestGraphCanvasSeedNode(nodesByID, unresolved)
			ready = append(ready, cycleBreaker)
		}

		current := append([]string(nil), ready...)
		slices.SortFunc(current, func(left string, right string) int {
			return compareGraphCanvasSeedOrder(nodesByID[left], nodesByID[right])
		})

		nextReady := map[string]struct{}{}
		processedAny := false
		for _, id := range current {
			if _, ok := unresolved[id]; !ok {
				continue
			}

			processedAny = true
			delete(unresolved, id)
			layerByID[id] = layer

			for _, targetID := range adjacency[id] {
				if indegree[targetID] > 0 {
					indegree[targetID]--
				}
				if indegree[targetID] == 0 {
					nextReady[targetID] = struct{}{}
				}
			}
		}

		if !processedAny {
			break
		}

		ready = ready[:0]
		for id := range nextReady {
			if _, ok := unresolved[id]; ok {
				ready = append(ready, id)
			}
		}
		slices.SortFunc(ready, func(left string, right string) int {
			return compareGraphCanvasSeedOrder(nodesByID[left], nodesByID[right])
		})
		layer++
	}

	return layerByID, layer
}

func earliestGraphCanvasSeedNode(nodesByID map[string]GraphCanvasNode, unresolved map[string]struct{}) string {
	ids := make([]string, 0, len(unresolved))
	for id := range unresolved {
		ids = append(ids, id)
	}
	slices.SortFunc(ids, func(left string, right string) int {
		return compareGraphCanvasSeedOrder(nodesByID[left], nodesByID[right])
	})
	return ids[0]
}

func graphCanvasEdgeKindRank(kind string) int {
	if kind == "link" {
		return 0
	}
	return 1
}

// graphCanvasPairKey returns an order-independent key so forward and backward
// links or references between the same two nodes collapse into one canvas line.
func graphCanvasPairKey(source string, target string) string {
	if source <= target {
		return source + "\x00" + target
	}
	return target + "\x00" + source
}

func preferGraphCanvasEdge(candidate GraphCanvasEdge, existing GraphCanvasEdge, nodesByID map[string]GraphCanvasNode) bool {
	candidateRank := graphCanvasEdgeKindRank(candidate.Kind)
	existingRank := graphCanvasEdgeKindRank(existing.Kind)
	if candidateRank != existingRank {
		return candidateRank < existingRank
	}

	if compared := compareGraphCanvasNodes(nodesByID[candidate.Source], nodesByID[existing.Source]); compared != 0 {
		return compared < 0
	}

	if compared := compareGraphCanvasNodes(nodesByID[candidate.Target], nodesByID[existing.Target]); compared != 0 {
		return compared < 0
	}

	return candidate.ID < existing.ID
}

// graphCanvasEdgesByPair keeps one relationship per unordered node pair. A hard
// link wins over an inline reference, and ties resolve in stable node order.
func graphCanvasEdgesByPair(nodesByID map[string]GraphCanvasNode) map[string]GraphCanvasEdge {
	chosen := map[string]GraphCanvasEdge{}

	consider := func(candidate GraphCanvasEdge) {
		if _, ok := nodesByID[candidate.Source]; !ok {
			return
		}
		if _, ok := nodesByID[candidate.Target]; !ok {
			return
		}

		key := graphCanvasPairKey(candidate.Source, candidate.Target)
		existing, ok := chosen[key]
		if !ok || preferGraphCanvasEdge(candidate, existing, nodesByID) {
			chosen[key] = candidate
		}
	}

	for _, node := range nodesByID {
		for _, link := range node.links {
			consider(GraphCanvasEdge{
				ID:            graphCanvasEdgeID("link", node.ID, link.Node),
				Source:        node.ID,
				Target:        link.Node,
				Kind:          "link",
				Context:       link.Context,
				Relationships: slices.Clone(link.Relationships),
			})
		}

		for _, reference := range node.references {
			consider(GraphCanvasEdge{
				ID:      graphCanvasEdgeID("reference", node.ID, reference.TargetID),
				Source:  node.ID,
				Target:  reference.TargetID,
				Kind:    "reference",
				Context: reference.Context,
			})
		}
	}

	return chosen
}

func buildGraphCanvasEdges(nodesByID map[string]GraphCanvasNode) []GraphCanvasEdge {
	chosen := graphCanvasEdgesByPair(nodesByID)
	edgeByID := make(map[string]GraphCanvasEdge, len(chosen))
	for _, edge := range chosen {
		edgeByID[edge.ID] = edge
	}

	ids := make([]string, 0, len(edgeByID))
	for id := range edgeByID {
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return []GraphCanvasEdge{}
	}

	slices.SortFunc(ids, func(left string, right string) int {
		leftEdge := edgeByID[left]
		rightEdge := edgeByID[right]
		if leftEdge.Kind != rightEdge.Kind {
			return strings.Compare(leftEdge.Kind, rightEdge.Kind)
		}

		if compared := compareGraphCanvasNodes(nodesByID[leftEdge.Source], nodesByID[rightEdge.Source]); compared != 0 {
			return compared
		}

		if compared := compareGraphCanvasNodes(nodesByID[leftEdge.Target], nodesByID[rightEdge.Target]); compared != 0 {
			return compared
		}

		return strings.Compare(left, right)
	})

	edges := make([]GraphCanvasEdge, 0, len(ids))
	for _, id := range ids {
		edges = append(edges, edgeByID[id])
	}

	return edges
}

func graphCanvasEdgeID(kind string, source string, target string) string {
	return kind + ":" + source + ":" + target
}

func sortGraphCanvasNodes(nodes []GraphCanvasNode) {
	slices.SortFunc(nodes, compareGraphCanvasNodes)
}

func compareGraphCanvasNodes(left GraphCanvasNode, right GraphCanvasNode) int {
	if left.Graph != right.Graph {
		return strings.Compare(left.Graph, right.Graph)
	}
	if left.Type != right.Type {
		return strings.Compare(left.Type, right.Type)
	}
	if left.Title != right.Title {
		return strings.Compare(left.Title, right.Title)
	}
	if left.Path != right.Path {
		return strings.Compare(left.Path, right.Path)
	}
	if left.ID != right.ID {
		return strings.Compare(left.ID, right.ID)
	}

	return left.orderIndex - right.orderIndex
}

func compareGraphCanvasSeedOrder(left GraphCanvasNode, right GraphCanvasNode) int {
	if compared := compareGraphCanvasCreatedAt(left.CreatedAt, right.CreatedAt); compared != 0 {
		return compared
	}

	return compareGraphCanvasNodes(left, right)
}

func compareGraphCanvasCreatedAt(left string, right string) int {
	leftTime, leftOK := parseGraphCanvasTime(left)
	rightTime, rightOK := parseGraphCanvasTime(right)

	switch {
	case leftOK && rightOK:
		if leftTime.Before(rightTime) {
			return -1
		}
		if leftTime.After(rightTime) {
			return 1
		}
	case leftOK:
		return -1
	case rightOK:
		return 1
	}

	return strings.Compare(strings.TrimSpace(left), strings.TrimSpace(right))
}

func parseGraphCanvasTime(value string) (time.Time, bool) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return time.Time{}, false
	}

	parsed, err := time.Parse(time.RFC3339Nano, trimmed)
	if err == nil {
		return parsed, true
	}

	parsed, err = time.Parse(time.RFC3339, trimmed)
	if err == nil {
		return parsed, true
	}

	return time.Time{}, false
}
