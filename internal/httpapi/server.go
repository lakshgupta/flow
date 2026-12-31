package httpapi

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/lex/flow/internal/buildinfo"
	"github.com/lex/flow/internal/config"
	"github.com/lex/flow/internal/core"
	"github.com/lex/flow/internal/execution"
	"github.com/lex/flow/internal/graph"
	"github.com/lex/flow/internal/index"
	"github.com/lex/flow/internal/markdown"
	"github.com/lex/flow/internal/searchquery"
	"github.com/lex/flow/internal/store"
	"github.com/lex/flow/internal/workspace"
)

const (
	// maxJSONRequestBodyBytes bounds one JSON API request so a bad client cannot
	// make the server decode an unbounded body into memory.
	maxJSONRequestBodyBytes = 16 << 20
	// maxMultipartMemory keeps only a small in-memory share of multipart data;
	// larger parts spill to temporary files.
	maxMultipartMemory = 8 << 20
	// maxUploadRequestBodyBytes bounds one file upload request body.
	maxUploadRequestBodyBytes = workspace.MaxUploadedAssetBytes + (1 << 20)
	// maxGraphFilesRequestBodyBytes allows several bounded graph files in one
	// request while still capping total request memory and temporary storage.
	maxGraphFilesRequestBodyBytes = 4 * workspace.MaxUploadedAssetBytes
)

// Options configures the embedded GUI HTTP handler.
type Options struct {
	Root              workspace.Root
	LaunchScope       workspace.Scope
	GlobalLocatorPath string
	Stop              func() error

	// OnRootChanged, when set, is invoked after the active workspace root is
	// swapped in-place (workspace selection or local-workspace deregistration
	// falling back to global). Desktop mode uses it to keep Wails-bound
	// mutations pointed at the newly selected workspace.
	OnRootChanged func(root workspace.Root)

	// RunRegistry, when non-nil, is the command-run registry the handler uses
	// instead of lazily creating one. It lets a caller (tests) join in-flight
	// runs before tearing down the workspace their persistence writes into.
	RunRegistry *execution.RunRegistry
}

type workspaceChoiceResponse struct {
	Scope         workspace.Scope `json:"scope"`
	WorkspacePath string          `json:"workspacePath"`
}

// commandTasksResponse is the GET /api/commands/{id}/tasks payload.
type commandTasksResponse struct {
	Tasks []execution.TaskInfo `json:"tasks"`
}

// commandRunRequest is the POST /api/commands/{id}/run payload.
type commandRunRequest struct {
	Task string `json:"task"`
}

// commandRunStartResponse is the POST /api/commands/{id}/run response.
type commandRunStartResponse struct {
	RunID string `json:"runId"`
}

// commandRunStatusResponse is the GET /api/command-runs/{runId} payload.
type commandRunStatusResponse struct {
	RunID      string `json:"runId"`
	CommandID  string `json:"commandId"`
	TaskName   string `json:"taskName"`
	Status     string `json:"status"`
	ExitCode   int    `json:"exitCode"`
	Error      string `json:"error"`
	Output     string `json:"output"`
	StartedAt  string `json:"startedAt"`
	FinishedAt string `json:"finishedAt"`
	DurationMS int64  `json:"durationMs"`
}

type workspaceResponse struct {
	Scope                     workspace.Scope           `json:"scope"`
	WorkspacePath             string                    `json:"workspacePath"`
	FlowPath                  string                    `json:"flowPath"`
	ConfigPath                string                    `json:"configPath"`
	IndexPath                 string                    `json:"indexPath"`
	HomePath                  string                    `json:"homePath"`
	GUIPort                   int                       `json:"guiPort"`
	Appearance                string                    `json:"appearance"`
	PanelWidths               panelWidths               `json:"panelWidths"`
	AppVersion                string                    `json:"appVersion"`
	LicenseText               string                    `json:"licenseText"`
	CopyrightText             string                    `json:"copyrightText"`
	Workspaces                []workspaceChoiceResponse `json:"workspaces,omitempty"`
	WorkspaceSelectionEnabled bool                      `json:"workspaceSelectionEnabled"`
}

type panelWidths struct {
	LeftRatio  float64 `json:"leftRatio"`
	RightRatio float64 `json:"rightRatio"`
}

const (
	appLicenseText   = "Apache License 2.0"
	appCopyrightText = "Copyright (c) Flow contributors"
)

type updatePanelWidthsRequest struct {
	LeftRatio  *float64 `json:"leftRatio"`
	RightRatio *float64 `json:"rightRatio"`
}

type HomeResponse struct {
	ID          string `json:"id"`
	Type        string `json:"type"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Path        string `json:"path"`
	Body        string `json:"body"`
	// UpdatedAt is the home document's last-updated timestamp. Clients echo it
	// back as `baseUpdatedAt` on save so an editor left open across another
	// writer's commit is rejected instead of reverting that commit.
	UpdatedAt string `json:"updatedAt,omitempty"`
	// Revision is the durable document revision number, used to detect external
	// changes and as an exact base precondition on save.
	Revision int64 `json:"revision"`
	// Blocks is the home body as stored Editor.js block JSON. The editor loads
	// it directly instead of parsing Body.
	Blocks           json.RawMessage           `json:"blocks,omitempty"`
	InlineReferences []inlineReferenceResponse `json:"inlineReferences,omitempty"`
}

type calendarDocumentResponse struct {
	ID    string `json:"id"`
	Type  string `json:"type"`
	Graph string `json:"graph"`
	Title string `json:"title"`
	Path  string `json:"path"`
	Body  string `json:"body"`
}

type graphTreeNodeResponse struct {
	GraphPath      string `json:"graphPath"`
	DisplayName    string `json:"displayName"`
	DirectCount    int    `json:"directCount"`
	TotalCount     int    `json:"totalCount"`
	HasChildren    bool   `json:"hasChildren"`
	CountLabel     string `json:"countLabel"`
	Color          string `json:"color,omitempty"`
	CanvasDisabled bool   `json:"canvasDisabled,omitempty"`
	// ErrorCount and WarningCount summarize the persisted edge-type violations
	// in this graph, including violations from its sub-graphs (mirroring the
	// graph-validation endpoint scoping). Zero values are omitted.
	ErrorCount   int                     `json:"errorCount,omitempty"`
	WarningCount int                     `json:"warningCount,omitempty"`
	Files        []graphTreeFileResponse `json:"files"`
}

type graphTreeAttachmentResponse struct {
	Name  string `json:"name"`
	URL   string `json:"url"`
	Kind  string `json:"kind"`
	Index int    `json:"index,omitempty"`
}

type graphTreeFileResponse struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Title    string `json:"title"`
	Path     string `json:"path"`
	FileName string `json:"fileName"`
	// Status is the task lifecycle status for task documents, omitted otherwise.
	Status string `json:"status,omitempty"`
	// Attachments are embedded PDF and file links, omitted when none exist.
	Attachments []graphTreeAttachmentResponse `json:"attachments,omitempty"`
}

type graphTreeResponse struct {
	Home   HomeResponse            `json:"home"`
	Graphs []graphTreeNodeResponse `json:"graphs"`
}

type graphCanvasResponse struct {
	SelectedGraph   string                         `json:"selectedGraph"`
	AvailableGraphs []string                       `json:"availableGraphs"`
	LayerGuidance   graph.GraphCanvasLayerGuidance `json:"layerGuidance"`
	Nodes           []graph.GraphCanvasNode        `json:"nodes"`
	Edges           []graph.GraphCanvasEdge        `json:"edges"`
	Sections        []graphCanvasSectionRequest    `json:"sections"`
	Viewport        *graphLayoutViewportRequest    `json:"viewport,omitempty"`
}

// graphCanvasSectionRequest is one manual canvas section: a named group of node
// ids that the canvas draws as a single container.
type graphCanvasSectionRequest struct {
	ID      string   `json:"id"`
	Title   string   `json:"title"`
	NodeIDs []string `json:"nodeIds"`
}

type graphSectionsRequest struct {
	Graph    string                      `json:"graph"`
	Sections []graphCanvasSectionRequest `json:"sections"`
}

type graphSectionsResponse struct {
	Graph    string                      `json:"graph"`
	Sections []graphCanvasSectionRequest `json:"sections"`
}

type graphLayoutViewportRequest struct {
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	Zoom float64 `json:"zoom"`
}

type graphLayoutPositionRequest struct {
	DocumentID string   `json:"documentId"`
	X          float64  `json:"x"`
	Y          float64  `json:"y"`
	Width      *float64 `json:"width,omitempty"`
	Height     *float64 `json:"height,omitempty"`
	ZIndex     *int     `json:"zIndex,omitempty"`
}

type graphLayoutRequest struct {
	Graph     string                       `json:"graph"`
	Positions []graphLayoutPositionRequest `json:"positions"`
	Viewport  *graphLayoutViewportRequest  `json:"viewport,omitempty"`
}

type graphLayoutResponse struct {
	Graph     string                       `json:"graph"`
	Positions []graphLayoutPositionRequest `json:"positions"`
	Viewport  *graphLayoutViewportRequest  `json:"viewport,omitempty"`
}

type DocumentResponse struct {
	ID          string   `json:"id"`
	Type        string   `json:"type"`
	FeatureSlug string   `json:"featureSlug"`
	Graph       string   `json:"graph"`
	Title       string   `json:"title"`
	Description string   `json:"description"`
	Path        string   `json:"path"`
	Tags        []string `json:"tags,omitempty"`
	CreatedAt   string   `json:"createdAt,omitempty"`
	UpdatedAt   string   `json:"updatedAt,omitempty"`
	// Revision is the durable document revision number, used to detect external
	// changes and as an exact base precondition on save.
	Revision int64  `json:"revision"`
	Body     string `json:"body"`
	// Blocks is the document body as stored Editor.js block JSON. The editor
	// loads it directly instead of parsing Body.
	Blocks json.RawMessage         `json:"blocks,omitempty"`
	Status string                  `json:"status,omitempty"`
	Start  string                  `json:"start,omitempty"`
	Due    string                  `json:"due,omitempty"`
	Links  []nodeReferenceResponse `json:"links,omitempty"`
	Name   string                  `json:"name,omitempty"`
	Env    map[string]string       `json:"env,omitempty"`
	Run    string                  `json:"run,omitempty"`
	// Color is the per-node color override (a GraphDirectoryColorId such as "rose" or "sky").
	// An empty string means no override; the node inherits its graph directory's color.
	Color            string                    `json:"color,omitempty"`
	RelatedNoteIDs   []string                  `json:"relatedNoteIds,omitempty"`
	IncomingLinks    []nodeReferenceResponse   `json:"incomingLinks,omitempty"`
	InlineReferences []inlineReferenceResponse `json:"inlineReferences,omitempty"`
}

type inlineReferenceResponse struct {
	Token            string `json:"token"`
	Raw              string `json:"raw"`
	TargetID         string `json:"targetId"`
	TargetType       string `json:"targetType"`
	TargetGraph      string `json:"targetGraph"`
	TargetTitle      string `json:"targetTitle"`
	TargetPath       string `json:"targetPath"`
	TargetBreadcrumb string `json:"targetBreadcrumb"`
}

type referenceTargetResponse struct {
	ID         string `json:"id"`
	Type       string `json:"type"`
	Graph      string `json:"graph"`
	Title      string `json:"title"`
	Path       string `json:"path"`
	Breadcrumb string `json:"breadcrumb"`
}

type backlinkResponse struct {
	ID    string `json:"id"`
	Type  string `json:"type"`
	Graph string `json:"graph"`
	Title string `json:"title"`
	Path  string `json:"path"`
}

type documentSnapshotResponse struct {
	ID        string `json:"id"`
	Exists    bool   `json:"exists"`
	Revision  int64  `json:"revision"`
	UpdatedAt string `json:"updatedAt,omitempty"`
}

type errorResponse struct {
	Error string `json:"error"`
}

type createDocumentRequest struct {
	Type        string                  `json:"type"`
	FeatureSlug string                  `json:"featureSlug"`
	FileName    string                  `json:"fileName"`
	ID          string                  `json:"id"`
	Graph       string                  `json:"graph"`
	Title       string                  `json:"title"`
	Description string                  `json:"description"`
	Tags        []string                `json:"tags"`
	CreatedAt   string                  `json:"createdAt"`
	UpdatedAt   string                  `json:"updatedAt"`
	Body        string                  `json:"body"`
	Blocks      json.RawMessage         `json:"blocks"`
	Status      string                  `json:"status"`
	Start       string                  `json:"start"`
	Due         string                  `json:"due"`
	Links       []nodeReferenceResponse `json:"links"`
	Name        string                  `json:"name"`
	Env         map[string]string       `json:"env"`
	Run         string                  `json:"run"`
}

type updateDocumentRequest struct {
	ID          *string   `json:"id"`
	Graph       *string   `json:"graph"`
	FileName    *string   `json:"fileName"`
	Title       *string   `json:"title"`
	Description *string   `json:"description"`
	Tags        *[]string `json:"tags"`
	CreatedAt   *string   `json:"createdAt"`
	UpdatedAt   *string   `json:"updatedAt"`
	// BaseUpdatedAt is the updatedAt the client read before this change. When set
	// the save is rejected with 409 if another writer has updated the document
	// since, so a client holding a stale copy cannot revert a newer commit.
	BaseUpdatedAt *string `json:"baseUpdatedAt"`
	// BaseRevision is the exact revision the client read before this change.
	// When set, a mismatch with the live revision returns 409 conflict.
	BaseRevision *int64                   `json:"baseRevision"`
	Body         *string                  `json:"body"`
	Blocks       json.RawMessage          `json:"blocks"`
	Status       *string                  `json:"status"`
	Start        *string                  `json:"start"`
	Due          *string                  `json:"due"`
	Links        *[]nodeReferenceResponse `json:"links"`
	Name         *string                  `json:"name"`
	Env          *map[string]string       `json:"env"`
	Run          *string                  `json:"run"`
	// Color is a pointer so that a missing JSON field leaves the color unchanged,
	// while an explicit null or empty string clears the per-node color override.
	Color *string `json:"color"`
}

type HomeUpdateRequest struct {
	Title       *string         `json:"title"`
	Description *string         `json:"description"`
	Body        *string         `json:"body"`
	Blocks      json.RawMessage `json:"blocks"`
	// BaseUpdatedAt is the home document's updatedAt at the time the client read
	// it. The save is rejected with 409 when another writer has updated home
	// since, so an editor left open cannot silently revert a newer commit.
	BaseUpdatedAt *string `json:"baseUpdatedAt"`
	// BaseRevision is the exact revision the client read before this change.
	BaseRevision *int64 `json:"baseRevision"`
}

type updateWorkspaceRequest struct {
	Appearance  *string                   `json:"appearance"`
	PanelWidths *updatePanelWidthsRequest `json:"panelWidths"`
}

type selectWorkspaceRequest struct {
	WorkspacePath string `json:"workspacePath"`
}

type createGraphRequest struct {
	Name string `json:"name"`
}

type createGraphFilesResponse struct {
	Created []DocumentResponse       `json:"created"`
	Failed  []createGraphFileFailure `json:"failed,omitempty"`
}

type createGraphFileFailure struct {
	File  string `json:"file"`
	Error string `json:"error"`
}

type renameGraphRequest struct {
	Name string `json:"name"`
}

type createGraphResponse struct {
	Name string `json:"name"`
}

type updateGraphColorRequest struct {
	Color string `json:"color"`
}

type updateGraphColorResponse struct {
	Name  string `json:"name"`
	Color string `json:"color,omitempty"`
}

type updateGraphCanvasDisabledRequest struct {
	Disabled bool `json:"disabled"`
}

type updateGraphCanvasDisabledResponse struct {
	Name           string `json:"name"`
	CanvasDisabled bool   `json:"canvasDisabled"`
}

type deleteDocumentRequest struct {
	Force bool `json:"force"`
}

type deleteDocumentResponse struct {
	Deleted            bool     `json:"deleted"`
	ID                 string   `json:"id"`
	Path               string   `json:"path"`
	StrippedReferences []string `json:"strippedReferences,omitempty"`
}

type deleteGraphResponse struct {
	Deleted bool   `json:"deleted"`
	Name    string `json:"name"`
}

type uploadFileResponse struct {
	URL string `json:"url"`
}

type rebuildIndexResponse struct {
	Rebuilt bool `json:"rebuilt"`
}

type graphValidationResponse struct {
	Graph        string                       `json:"graph"`
	Violations   []markdown.EdgeTypeViolation `json:"violations"`
	ErrorCount   int                          `json:"errorCount"`
	WarningCount int                          `json:"warningCount"`
}

type mergeDocumentsRequest struct {
	DocumentIDs []string `json:"documentIds"`
}

type nodeReferenceResponse struct {
	Node          string   `json:"node"`
	Context       string   `json:"context,omitempty"`
	Relationships []string `json:"relationships,omitempty"`
}

type addReferenceRequest struct {
	FromID        string   `json:"fromId"`
	ToID          string   `json:"toId"`
	Context       string   `json:"context"`
	Relationships []string `json:"relationships,omitempty"`
}

type removeReferenceRequest struct {
	FromID string `json:"fromId"`
	ToID   string `json:"toId"`
}

type updateReferenceContextRequest struct {
	FromID        string   `json:"fromId"`
	ToID          string   `json:"toId"`
	Context       string   `json:"context"`
	Relationships []string `json:"relationships,omitempty"`
}

// NewMux returns an HTTP handler backed by embedded frontend assets and read/query APIs.
func NewMux(options Options) (http.Handler, error) {
	assets, err := staticFS()
	if err != nil {
		return nil, err
	}

	// Pre-warm the derived index projections from the canonical store before the
	// handler starts serving. Without this the first requests (e.g. /api/workspace
	// and /api/graphs fired in parallel by the frontend on startup) race on the
	// lazy rebuild inside ensureIndexExists and can produce an empty or
	// partially-populated content tree. Rebuilding here is safe: NewMux is called
	// once at startup, before any request arrives, and mirrors what
	// handleSelectWorkspace does on every workspace switch.
	if options.Root.IndexPath != "" && options.Root.FlowPath != "" {
		if err := core.EnsureIndexExists(core.RebuildIndexRequest{IndexPath: options.Root.IndexPath, FlowPath: options.Root.FlowPath}); err != nil {
			return nil, fmt.Errorf("build workspace index: %w", err)
		}
	}

	api := &apiHandler{options: options}
	api.runRegistry = options.RunRegistry
	api.root.Store(options.Root)
	staticHandler := http.FileServer(http.FS(assets))

	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		// Some editor dependencies register unload handlers; allow them to avoid
		// noisy browser policy violation logs in the GUI console.
		writer.Header().Set("Permissions-Policy", "unload=(self)")

		if strings.HasPrefix(request.URL.Path, "/api/") {
			api.ServeHTTP(writer, request)
			return
		}

		staticHandler.ServeHTTP(writer, request)
	}), nil
}

type apiHandler struct {
	options Options
	root    atomic.Value

	// commandRuns tracks command-node task executions for the lifetime of
	// this GUI server. Lazily created on the first run request.
	runRegistryMu    sync.Mutex
	runRegistry      *execution.RunRegistry
	commandPersistMu sync.Mutex
}

func (handler *apiHandler) resolvedRoot() workspace.Root {
	r, _ := handler.root.Load().(workspace.Root)
	return r
}

func (handler *apiHandler) ServeHTTP(writer http.ResponseWriter, request *http.Request) {
	switch {
	case request.URL.Path == "/api/documents" && request.Method == http.MethodPost:
		handler.handleCreateDocument(writer, request)
	case request.URL.Path == "/api/links" && request.Method == http.MethodPost:
		handler.handleAddReference(writer, request)
	case request.URL.Path == "/api/links" && request.Method == http.MethodPatch:
		handler.handleUpdateReferenceContext(writer, request)
	case request.URL.Path == "/api/links" && request.Method == http.MethodDelete:
		handler.handleRemoveReference(writer, request)
	case request.URL.Path == "/api/documents/merge" && request.Method == http.MethodPost:
		handler.handleMergeDocuments(writer, request)
	case request.URL.Path == "/api/document-snapshots" && request.Method == http.MethodGet:
		handler.handleDocumentSnapshots(writer, request)
	case request.URL.Path == "/api/home" && request.Method == http.MethodGet:
		handler.handleHome(writer, request)
	case request.URL.Path == "/api/home" && request.Method == http.MethodPut:
		handler.handleUpdateHome(writer, request)
	case request.URL.Path == "/api/pins" && request.Method == http.MethodGet:
		handler.handlePins(writer, request)
	case request.URL.Path == "/api/pins" && request.Method == http.MethodPost:
		handler.handlePinBlock(writer, request)
	case request.URL.Path == "/api/pins" && request.Method == http.MethodDelete:
		handler.handleUnpinBlock(writer, request)
	case request.URL.Path == "/api/calendar-documents" && request.Method == http.MethodGet:
		handler.handleCalendarDocuments(writer, request)
	case request.URL.Path == "/api/workspace" && request.Method == http.MethodPut:
		handler.handleUpdateWorkspace(writer, request)
	case request.URL.Path == "/api/workspace/download" && request.Method == http.MethodGet:
		handler.handleDownloadWorkspaceArchive(writer, request)
	case request.URL.Path == "/api/workspace/select" && request.Method == http.MethodPut:
		handler.handleSelectWorkspace(writer, request)
	case request.URL.Path == "/api/workspace/local" && request.Method == http.MethodDelete:
		handler.handleDeregisterLocalWorkspace(writer, request)
	case request.URL.Path == "/api/graphs" && request.Method == http.MethodGet:
		handler.handleGraphTree(writer, request)
	case request.URL.Path == "/api/graphs" && request.Method == http.MethodPost:
		handler.handleCreateGraph(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/graphs/") && strings.HasSuffix(request.URL.Path, "/files") && request.Method == http.MethodPost:
		handler.handleCreateGraphFiles(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/graphs/") && strings.HasSuffix(request.URL.Path, "/download") && request.Method == http.MethodGet:
		handler.handleDownloadGraphArchive(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/graphs/") && strings.HasSuffix(request.URL.Path, "/color") && request.Method == http.MethodPut:
		handler.handleUpdateGraphColor(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/graphs/") && strings.HasSuffix(request.URL.Path, "/canvas-disabled") && request.Method == http.MethodPut:
		handler.handleUpdateGraphCanvasDisabled(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/graphs/") && request.Method == http.MethodPatch:
		handler.handleRenameGraph(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/graphs/") && request.Method == http.MethodDelete:
		handler.handleDeleteGraph(writer, request)
	case request.URL.Path == "/api/graph-canvas" && request.Method == http.MethodGet:
		handler.handleGraphCanvas(writer, request)
	case request.URL.Path == "/api/graph-layout" && request.Method == http.MethodPut:
		handler.handleGraphLayout(writer, request)
	case request.URL.Path == "/api/graph-sections" && request.Method == http.MethodPut:
		handler.handleGraphSections(writer, request)
	case request.URL.Path == "/api/workspace" && request.Method == http.MethodGet:
		handler.handleWorkspace(writer, request)
	case request.URL.Path == "/api/graph-validation" && request.Method == http.MethodGet:
		handler.handleGraphValidation(writer, request)
	case request.URL.Path == "/api/index/rebuild" && request.Method == http.MethodPost:
		handler.handleRebuildIndex(writer, request)
	case request.URL.Path == "/api/search" && request.Method == http.MethodGet:
		handler.handleSearch(writer, request)
	case request.URL.Path == "/api/reference-targets" && request.Method == http.MethodGet:
		handler.handleReferenceTargets(writer, request)
	case request.URL.Path == "/api/backlinks" && request.Method == http.MethodGet:
		handler.handleBacklinks(writer, request)
	case request.URL.Path == "/api/files" && request.Method == http.MethodPost:
		handler.handleUploadFile(writer, request)
	case request.URL.Path == "/api/files" && request.Method == http.MethodGet:
		handler.handleWorkspaceFile(writer, request)
	case request.URL.Path == "/api/gui/stop" && request.Method == http.MethodPost:
		handler.handleGUIStop(writer, request)
	case request.URL.Path == "/api/node-view" && request.Method == http.MethodGet:
		handler.handleNodeView(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/documents/") && request.Method == http.MethodPut:
		handler.handleUpdateDocument(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/documents/") && request.Method == http.MethodDelete:
		handler.handleDeleteDocument(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/commands/") && strings.HasSuffix(request.URL.Path, "/tasks") && request.Method == http.MethodGet:
		handler.handleCommandTasks(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/commands/") && strings.HasSuffix(request.URL.Path, "/run") && request.Method == http.MethodPost:
		handler.handleCommandRun(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/command-runs/") && strings.HasSuffix(request.URL.Path, "/cancel") && request.Method == http.MethodPost:
		handler.handleCommandRunCancel(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/command-runs/") && strings.HasSuffix(request.URL.Path, "/stream") && request.Method == http.MethodGet:
		handler.handleCommandRunStream(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/command-runs/") && request.Method == http.MethodGet:
		handler.handleCommandRunStatus(writer, request)
	case strings.HasPrefix(request.URL.Path, "/api/documents/") && request.Method == http.MethodGet:
		handler.handleDocument(writer, request)
	default:
		writeError(writer, http.StatusNotFound, "endpoint not found")
	}
}

func (handler *apiHandler) handleCreateDocument(writer http.ResponseWriter, request *http.Request) {
	var payload createDocumentRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	workspaceDocument, err := core.CreateDocument(createDocumentRequestFromPayload(payload), handler.createDocument)
	if err != nil {
		writeMutationError(writer, err)
		return
	}

	response, err := LoadDocumentResponse(handler.resolvedRoot(), documentIDForResponse(workspaceDocument.Document))
	if err != nil {
		writeMutationError(writer, err)
		return
	}

	writeJSON(writer, http.StatusCreated, response)
}

func (handler *apiHandler) handleWorkspace(writer http.ResponseWriter, _ *http.Request) {
	workspaceConfig, err := readWorkspaceConfig(handler.resolvedRoot())
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(writer, http.StatusOK, workspaceResponse{
		Scope:         handler.resolvedRoot().Scope,
		WorkspacePath: handler.resolvedRoot().WorkspacePath,
		FlowPath:      handler.resolvedRoot().FlowPath,
		ConfigPath:    handler.resolvedRoot().ConfigPath,
		IndexPath:     handler.resolvedRoot().IndexPath,
		HomePath:      filepath.ToSlash(filepath.Join(workspace.DataDirName, workspace.HomeFileName)),
		GUIPort:       workspaceConfig.GUI.Port,
		Appearance:    workspaceConfig.GUI.Appearance,
		PanelWidths: panelWidths{
			LeftRatio:  workspaceConfig.GUI.PanelWidths.LeftRatio,
			RightRatio: workspaceConfig.GUI.PanelWidths.RightRatio,
		},
		AppVersion:                buildinfo.ProjectVersion(),
		LicenseText:               appLicenseText,
		CopyrightText:             appCopyrightText,
		Workspaces:                workspaceChoicesForResponse(handler.resolvedRoot(), handler.options.GlobalLocatorPath),
		WorkspaceSelectionEnabled: workspaceSelectionEnabled(handler.options),
	})
}

func (handler *apiHandler) handleSelectWorkspace(writer http.ResponseWriter, request *http.Request) {
	if !workspaceSelectionEnabled(handler.options) {
		writeError(writer, http.StatusForbidden, "workspace selection is disabled for this GUI session")
		return
	}

	var payload selectWorkspaceRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	selectedPath := strings.TrimSpace(payload.WorkspacePath)
	if selectedPath == "" {
		writeError(writer, http.StatusBadRequest, "workspacePath must not be empty")
		return
	}

	choices := workspaceChoicesForResponse(handler.resolvedRoot(), handler.options.GlobalLocatorPath)
	selectedScope := workspace.LocalScope
	matched := false
	for _, choice := range choices {
		if choice.WorkspacePath == selectedPath {
			selectedScope = choice.Scope
			matched = true
			break
		}
	}

	if !matched {
		writeError(writer, http.StatusBadRequest, "workspace is not tracked")
		return
	}

	resolved, err := workspace.ResolveLocal(selectedPath)
	if err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}
	resolved.Scope = selectedScope

	if info, statErr := os.Stat(resolved.FlowPath); statErr != nil || !info.IsDir() {
		writeError(writer, http.StatusBadRequest, "selected workspace is not initialized")
		return
	}

	// Switching workspaces must reflect external file-system changes immediately.
	// Rebuild the selected workspace index before returning workspace/graph views.
	if err := core.RebuildIndex(core.RebuildIndexRequest{IndexPath: resolved.IndexPath, FlowPath: resolved.FlowPath}); err != nil {
		writeError(writer, http.StatusInternalServerError, fmt.Sprintf("rebuild selected workspace index: %v", err))
		return
	}

	handler.root.Store(resolved)
	if handler.options.OnRootChanged != nil {
		handler.options.OnRootChanged(resolved)
	}
	handler.handleWorkspace(writer, request)
}

func (handler *apiHandler) handleDeregisterLocalWorkspace(writer http.ResponseWriter, request *http.Request) {
	if !workspaceSelectionEnabled(handler.options) {
		writeError(writer, http.StatusForbidden, "workspace selection is disabled for this GUI session")
		return
	}

	if strings.TrimSpace(handler.options.GlobalLocatorPath) == "" {
		writeError(writer, http.StatusBadRequest, "global workspace locator is not configured")
		return
	}

	workspacePath := strings.TrimSpace(request.URL.Query().Get("workspacePath"))
	if workspacePath == "" {
		writeError(writer, http.StatusBadRequest, "workspacePath must not be empty")
		return
	}

	absWorkspacePath, err := filepath.Abs(workspacePath)
	if err != nil {
		writeError(writer, http.StatusBadRequest, fmt.Sprintf("resolve workspace path: %v", err))
		return
	}

	if err := workspace.DeregisterLocalWorkspace(handler.options.GlobalLocatorPath, absWorkspacePath); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	if handler.resolvedRoot().WorkspacePath == absWorkspacePath {
		globalRoot, err := workspace.ResolveGlobal(handler.options.GlobalLocatorPath)
		if err != nil {
			writeError(writer, http.StatusInternalServerError, err.Error())
			return
		}
		handler.root.Store(globalRoot)
		if handler.options.OnRootChanged != nil {
			handler.options.OnRootChanged(globalRoot)
		}
	}

	handler.handleWorkspace(writer, request)
}

func workspaceSelectionEnabled(options Options) bool {
	launchScope := options.LaunchScope
	if launchScope == "" {
		launchScope = options.Root.Scope
	}

	return launchScope == workspace.GlobalScope
}

func workspaceChoicesForResponse(current workspace.Root, locatorPath string) []workspaceChoiceResponse {
	choices := []workspaceChoiceResponse{{Scope: current.Scope, WorkspacePath: current.WorkspacePath}}

	if strings.TrimSpace(locatorPath) == "" {
		return choices
	}

	locator, err := workspace.ReadGlobalLocator(locatorPath)
	if err != nil {
		return choices
	}

	seen := map[string]struct{}{current.WorkspacePath: {}}
	appendChoice := func(scope workspace.Scope, pathValue string) {
		if strings.TrimSpace(pathValue) == "" {
			return
		}
		if _, exists := seen[pathValue]; exists {
			return
		}
		seen[pathValue] = struct{}{}
		choices = append(choices, workspaceChoiceResponse{Scope: scope, WorkspacePath: pathValue})
	}

	appendChoice(workspace.GlobalScope, locator.WorkspacePath)
	for _, localPath := range locator.LocalWorkspaces {
		appendChoice(workspace.LocalScope, localPath)
	}

	return choices
}

func (handler *apiHandler) handleUpdateWorkspace(writer http.ResponseWriter, request *http.Request) {
	var payload updateWorkspaceRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	workspaceConfig, err := readWorkspaceConfig(handler.resolvedRoot())
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	if payload.PanelWidths != nil {
		if payload.PanelWidths.LeftRatio != nil {
			workspaceConfig.GUI.PanelWidths.LeftRatio = *payload.PanelWidths.LeftRatio
		}
		if payload.PanelWidths.RightRatio != nil {
			workspaceConfig.GUI.PanelWidths.RightRatio = *payload.PanelWidths.RightRatio
		}
	}
	if payload.Appearance != nil {
		workspaceConfig.GUI.Appearance = strings.TrimSpace(*payload.Appearance)
	}

	if !handler.persistWorkspaceConfigForRequest(writer, workspaceConfig) {
		return
	}

	handler.handleWorkspace(writer, request)
}

func (handler *apiHandler) handleGraphValidation(writer http.ResponseWriter, request *http.Request) {
	selectedGraph := strings.TrimSpace(request.URL.Query().Get("graph"))

	// Serve the persisted per-graph violation list from the derived index. The
	// index is rebuilt after every mutation, so the stored rows are always
	// current. Fall back to on-demand validation only when the index cannot
	// provide them (e.g. a legacy index built before persistence existed).
	violations, err := index.ReadGraphEdgeViolationsWorkspace(handler.resolvedRoot().IndexPath, handler.resolvedRoot().FlowPath)
	if err != nil {
		documents, _, loadErr := workspace.LoadDocumentsBestEffort(handler.resolvedRoot().FlowPath)
		if loadErr != nil {
			writeError(writer, http.StatusInternalServerError, loadErr.Error())
			return
		}
		violations = markdown.ValidateEdgeTypeCompatibility(documents)
	}

	if selectedGraph != "" {
		// Prefix-scope like the graph canvas: a parent graph includes violations
		// from its sub-graphs (e.g. viewing "execution" also shows "execution/parser").
		filtered := violations[:0]
		for _, violation := range violations {
			if violation.Graph == selectedGraph || strings.HasPrefix(violation.Graph, selectedGraph+"/") {
				filtered = append(filtered, violation)
			}
		}
		violations = filtered
	}

	errorCount := 0
	warningCount := 0
	for _, violation := range violations {
		if violation.Severity == markdown.EdgeTypeSeverityError {
			errorCount++
		} else {
			warningCount++
		}
	}

	writeJSON(writer, http.StatusOK, graphValidationResponse{
		Graph:        selectedGraph,
		Violations:   violations,
		ErrorCount:   errorCount,
		WarningCount: warningCount,
	})
}

func (handler *apiHandler) handleRebuildIndex(writer http.ResponseWriter, _ *http.Request) {
	if err := core.RebuildIndex(core.RebuildIndexRequest{IndexPath: handler.resolvedRoot().IndexPath, FlowPath: handler.resolvedRoot().FlowPath}); err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(writer, http.StatusOK, rebuildIndexResponse{Rebuilt: true})
}

func (handler *apiHandler) handleDocumentSnapshots(writer http.ResponseWriter, request *http.Request) {
	ids := make([]string, 0, 8)
	seen := map[string]struct{}{}
	for _, value := range request.URL.Query()["ids"] {
		for _, part := range strings.Split(value, ",") {
			id := strings.TrimSpace(part)
			if id == "" {
				continue
			}
			if _, duplicate := seen[id]; duplicate {
				continue
			}
			seen[id] = struct{}{}
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		writeError(writer, http.StatusBadRequest, "ids must not be empty")
		return
	}
	if len(ids) > 200 {
		writeError(writer, http.StatusBadRequest, "too many document ids")
		return
	}

	snapshots, err := workspace.LoadDocumentSnapshots(handler.resolvedRoot().FlowPath, ids)
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	response := make([]documentSnapshotResponse, 0, len(snapshots))
	for _, snapshot := range snapshots {
		item := documentSnapshotResponse{
			ID:       snapshot.ID,
			Exists:   snapshot.Exists,
			Revision: snapshot.Revision,
		}
		if !snapshot.UpdatedAt.IsZero() {
			item.UpdatedAt = snapshot.UpdatedAt.UTC().Format(time.RFC3339Nano)
		}
		response = append(response, item)
	}

	writeJSON(writer, http.StatusOK, response)
}

func (handler *apiHandler) handleHome(writer http.ResponseWriter, _ *http.Request) {
	home, err := LoadHomeResponse(handler.resolvedRoot())
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(writer, http.StatusOK, home)
}

func (handler *apiHandler) handleUpdateHome(writer http.ResponseWriter, request *http.Request) {
	var payload HomeUpdateRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	root := handler.resolvedRoot()
	if err := WriteHomeDocument(root, payload); err != nil {
		// writeMutationError so a stale-base save is a 409 conflict the client
		// can reload-and-retry, not a 500 it would retry blindly.
		writeMutationError(writer, err)
		return
	}

	home, err := LoadHomeResponse(root)
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(writer, http.StatusOK, home)
}

func (handler *apiHandler) handleCalendarDocuments(writer http.ResponseWriter, _ *http.Request) {
	documents, err := loadCalendarDocumentResponses(handler.resolvedRoot())
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(writer, http.StatusOK, documents)
}

func (handler *apiHandler) handleCreateGraph(writer http.ResponseWriter, request *http.Request) {
	var payload createGraphRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	if err := core.CreateGraph(core.CreateGraphRequest{
		Name:      payload.Name,
		IndexPath: handler.resolvedRoot().IndexPath,
		FlowPath:  handler.resolvedRoot().FlowPath,
	}, func(name string) error {
		return workspace.CreateGraph(handler.resolvedRoot(), workspace.CreateGraphInput{Name: name})
	}); err != nil {
		var invalidMutation workspace.InvalidMutationError
		if errors.As(err, &invalidMutation) {
			writeError(writer, http.StatusBadRequest, err.Error())
			return
		}

		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(writer, http.StatusCreated, createGraphResponse{Name: payload.Name})
}

// graphExists reports whether a graph path exists in the canonical store (graph
// membership is a store column, not a directory listing).
func (handler *apiHandler) graphExists(graphName string) bool {
	return workspace.GraphExists(handler.resolvedRoot(), graphName)
}

func (handler *apiHandler) handleCreateGraphFiles(writer http.ResponseWriter, request *http.Request) {
	graphName, ok := graphNameFromGraphFilesRequestPath(request.URL.Path)
	if !ok {
		writeError(writer, http.StatusBadRequest, "graph name must not be empty")
		return
	}

	if !handler.graphExists(graphName) {
		writeError(writer, http.StatusNotFound, fmt.Sprintf("graph %q not found", graphName))
		return
	}

	request.Body = http.MaxBytesReader(writer, request.Body, maxGraphFilesRequestBodyBytes)
	if err := request.ParseMultipartForm(maxMultipartMemory); err != nil {
		writeMultipartRequestError(writer, err, maxGraphFilesRequestBodyBytes)
		return
	}

	fileHeaders := request.MultipartForm.File["files"]
	if len(fileHeaders) == 0 {
		for _, entries := range request.MultipartForm.File {
			fileHeaders = append(fileHeaders, entries...)
		}
	}

	if len(fileHeaders) == 0 {
		writeError(writer, http.StatusBadRequest, "no files were provided")
		return
	}

	response := createGraphFilesResponse{Created: make([]DocumentResponse, 0, len(fileHeaders))}
	for _, header := range fileHeaders {
		created, err := handler.createGraphFileNote(graphName, header)
		if err != nil {
			response.Failed = append(response.Failed, createGraphFileFailure{File: header.Filename, Error: err.Error()})
			continue
		}

		response.Created = append(response.Created, created)
	}

	if len(response.Created) == 0 {
		writeJSON(writer, http.StatusBadRequest, response)
		return
	}

	writeJSON(writer, http.StatusCreated, response)
}

func (handler *apiHandler) createGraphFileNote(graphName string, header *multipart.FileHeader) (DocumentResponse, error) {
	originalFileName := filepath.Base(strings.TrimSpace(header.Filename))
	if originalFileName == "" || originalFileName == "." {
		return DocumentResponse{}, fmt.Errorf("invalid file name")
	}

	source, err := header.Open()
	if err != nil {
		return DocumentResponse{}, fmt.Errorf("open uploaded file: %w", err)
	}
	defer source.Close()

	content, err := io.ReadAll(io.LimitReader(source, workspace.MaxUploadedAssetBytes+1))
	if err != nil {
		return DocumentResponse{}, fmt.Errorf("read uploaded file: %w", err)
	}
	if len(content) > workspace.MaxUploadedAssetBytes {
		return DocumentResponse{}, workspace.ErrAssetTooLarge
	}

	// The graph directory is only an addressing scheme now: the bytes land in
	// the store under the same `.flow`-relative path, with no file on disk.
	assetRelativeDir := filepath.ToSlash(filepath.Join(workspace.DataDirName, workspace.GraphsDirName, filepath.FromSlash(graphName)))
	asset, err := workspace.SaveAsset(handler.resolvedRoot(), assetRelativeDir, originalFileName, content, "")
	if err != nil {
		return DocumentResponse{}, err
	}
	assetFileName := filepath.Base(filepath.FromSlash(asset.RelativePath))

	noteSlug := makeUniqueNoteSlug(handler.resolvedRoot(), graphName, strings.TrimSuffix(assetFileName, filepath.Ext(assetFileName)))
	title := titleFromFileName(originalFileName)
	assetURL := asset.URL
	body := noteBodyForAsset(assetURL, title, filepath.Ext(assetFileName))

	createdDocument, err := core.CreateDocument(core.CreateDocumentRequest{
		Type:        markdown.NoteType,
		FeatureSlug: graphName,
		FileName:    noteSlug,
		ID:          filepath.ToSlash(filepath.Join(graphName, noteSlug)),
		Graph:       graphName,
		Title:       title,
		Description: "",
		Body:        body,
	}, handler.createDocument)
	if err != nil {
		return DocumentResponse{}, err
	}

	return LoadDocumentResponse(handler.resolvedRoot(), documentIDForResponse(createdDocument.Document))
}

// createDocumentRequestFromPayload keeps HTTP-specific decoding at the edge
// before handing the canonical create request to shared core workflows.
func createDocumentRequestFromPayload(payload createDocumentRequest) core.CreateDocumentRequest {
	return core.CreateDocumentRequest{
		Type:        markdown.DocumentType(strings.TrimSpace(payload.Type)),
		FeatureSlug: strings.TrimSpace(payload.FeatureSlug),
		FileName:    strings.TrimSpace(payload.FileName),
		ID:          strings.TrimSpace(payload.ID),
		Graph:       strings.TrimSpace(payload.Graph),
		Title:       payload.Title,
		Description: payload.Description,
		Tags:        payload.Tags,
		CreatedAt:   payload.CreatedAt,
		UpdatedAt:   payload.UpdatedAt,
		Body:        payload.Body,
		Blocks:      payload.Blocks,
		Status:      payload.Status,
		Start:       payload.Start,
		Due:         payload.Due,
		Links:       nodeLinksFromPayload(payload.Links),
		Name:        payload.Name,
		Env:         payload.Env,
		Run:         payload.Run,
	}
}

// rawBlockJSON returns stored block JSON as a JSON array for a response, or nil
// when the document has no stored blocks.
func rawBlockJSON(value string) json.RawMessage {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return nil
	}
	return json.RawMessage(trimmed)
}

// createDocument adapts shared document-create requests onto canonical
// workspace mutations so HTTP stays a thin transport layer.
func (handler *apiHandler) createDocument(request core.CreateDocumentRequest) (markdown.WorkspaceDocument, error) {
	return workspace.CreateDocumentFromCoreRequest(handler.resolvedRoot(), request)
}

// updateDocument adapts shared document-update requests onto canonical
// workspace mutations so HTTP stays a thin transport layer.
func (handler *apiHandler) updateDocument(documentID string, patch core.UpdateDocumentPatch) (markdown.WorkspaceDocument, error) {
	return workspace.UpdateDocumentByIDFromCorePatch(handler.resolvedRoot(), documentID, patch)
}

func (handler *apiHandler) handleUploadFile(writer http.ResponseWriter, request *http.Request) {
	request.Body = http.MaxBytesReader(writer, request.Body, maxUploadRequestBodyBytes)
	if err := request.ParseMultipartForm(maxMultipartMemory); err != nil {
		writeMultipartRequestError(writer, err, maxUploadRequestBodyBytes)
		return
	}

	fileHeaders := request.MultipartForm.File["file"]
	if len(fileHeaders) == 0 {
		writeError(writer, http.StatusBadRequest, "no file was provided")
		return
	}

	header := fileHeaders[0]
	if err := workspace.ValidateFileName(header.Filename); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	source, err := header.Open()
	if err != nil {
		writeError(writer, http.StatusInternalServerError, fmt.Sprintf("open uploaded file: %v", err))
		return
	}
	defer source.Close()

	// The workspace layer writes the file and records it in the store's
	// attachments table in one step, so an uploaded asset is never untracked.
	asset, err := workspace.SaveUploadedAsset(
		handler.resolvedRoot(),
		header.Filename,
		source,
		strings.TrimSpace(request.URL.Query().Get("documentPath")),
	)
	if err != nil {
		if errors.Is(err, workspace.ErrInvalidAssetPath) {
			writeError(writer, http.StatusBadRequest, err.Error())
			return
		}
		if errors.Is(err, workspace.ErrAssetTooLarge) {
			writeError(writer, http.StatusRequestEntityTooLarge, err.Error())
			return
		}
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(writer, http.StatusCreated, uploadFileResponse{URL: asset.URL})
}

func (handler *apiHandler) handleWorkspaceFile(writer http.ResponseWriter, request *http.Request) {
	pathValue := strings.TrimSpace(request.URL.Query().Get("path"))
	if pathValue == "" {
		writeError(writer, http.StatusBadRequest, "path must not be empty")
		return
	}

	cleaned := filepath.Clean(filepath.FromSlash(pathValue))
	if cleaned == "." || strings.HasPrefix(cleaned, "..") {
		writeError(writer, http.StatusBadRequest, "path is invalid")
		return
	}

	absolutePath := filepath.Join(handler.resolvedRoot().FlowPath, cleaned)
	relativeToFlow, err := filepath.Rel(handler.resolvedRoot().FlowPath, absolutePath)
	if err != nil || strings.HasPrefix(relativeToFlow, "..") {
		writeError(writer, http.StatusBadRequest, "path is invalid")
		return
	}

	// The store holds an inlined asset's bytes; a legacy row or untracked file
	// falls back to disk so purged workspaces and old files both keep serving.
	data, contentType, err := workspace.ReadAsset(handler.resolvedRoot(), filepath.ToSlash(cleaned))
	if err != nil {
		if errors.Is(err, workspace.ErrAssetNotFound) {
			writeError(writer, http.StatusNotFound, "file not found")
			return
		}
		writeError(writer, http.StatusInternalServerError, fmt.Sprintf("read file: %v", err))
		return
	}

	if contentType != "" {
		writer.Header().Set("Content-Type", contentType)
	}
	writer.WriteHeader(http.StatusOK)
	if _, writeErr := writer.Write(data); writeErr != nil {
		// Best-effort write; the webview connection may have been closed.
	}
}

func (handler *apiHandler) handleGraphTree(writer http.ResponseWriter, _ *http.Request) {
	// Fetch independent index projections in parallel to reduce tail latency.
	// The index package pools its read handles (bounded, and invalidated when a
	// rebuild replaces the file), so these queries can run concurrently without
	// sharing a connection. Errors are best-effort: a stale or legacy index never
	// breaks the tree.
	var (
		nodes               []index.GraphNode
		files               []index.GraphTreeFile
		home                HomeResponse
		persistedViolations []markdown.EdgeTypeViolation
	)
	var wg sync.WaitGroup
	wg.Add(4)
	go func() {
		defer wg.Done()
		n, err := index.ReadGraphNodesWorkspace(handler.resolvedRoot().IndexPath, handler.resolvedRoot().FlowPath)
		if err == nil {
			nodes = n
		}
	}()
	go func() {
		defer wg.Done()
		f, err := index.ReadGraphTreeFilesWorkspace(handler.resolvedRoot().IndexPath, handler.resolvedRoot().FlowPath)
		if err == nil {
			files = f
		}
	}()
	go func() {
		defer wg.Done()
		h, err := LoadHomeResponse(handler.resolvedRoot())
		if err == nil {
			home = h
		} else {
			home = HomeResponse{ID: "home", Type: "home", Title: "Home", Path: filepath.ToSlash(filepath.Join(workspace.DataDirName, workspace.HomeFileName))}
		}
	}()
	go func() {
		defer wg.Done()
		v, err := index.ReadGraphEdgeViolationsWorkspace(handler.resolvedRoot().IndexPath, handler.resolvedRoot().FlowPath)
		if err == nil {
			persistedViolations = v
		}
	}()
	wg.Wait()

	filesByGraph := make(map[string][]graphTreeFileResponse)
	for _, file := range files {
		if strings.TrimSpace(file.Graph) == "" {
			continue
		}
		attachments := make([]graphTreeAttachmentResponse, 0, len(file.Attachments))
		for _, attachment := range file.Attachments {
			attachments = append(attachments, graphTreeAttachmentResponse{
				Name:  attachment.Name,
				URL:   attachment.URL,
				Kind:  attachment.Kind,
				Index: attachment.Index,
			})
		}
		filesByGraph[file.Graph] = append(filesByGraph[file.Graph], graphTreeFileResponse{
			ID:          file.ID,
			Type:        file.Type,
			Title:       file.Title,
			Path:        file.Path,
			FileName:    file.FileName,
			Status:      file.Status,
			Attachments: attachments,
		})
	}

	for graphPath := range filesByGraph {
		slices.SortFunc(filesByGraph[graphPath], func(left graphTreeFileResponse, right graphTreeFileResponse) int {
			return strings.Compare(left.FileName, right.FileName)
		})
	}

	response := graphTreeResponse{Home: home, Graphs: make([]graphTreeNodeResponse, 0, len(nodes))}
	graphDirectoryColors := map[string]string{}
	if colors, colorErr := pruneWorkspaceGraphDirectoryColors(handler.resolvedRoot(), nodes); colorErr == nil {
		graphDirectoryColors = colors
	}
	graphCanvasEnabled := map[string]bool{}
	if enabled, enabledErr := pruneWorkspaceGraphCanvasEnabled(handler.resolvedRoot(), nodes); enabledErr == nil {
		graphCanvasEnabled = enabled
	}

	// Edge-type violations are advisory derived data: already fetched in parallel
	// above, so no additional I/O. Counts are prefix-scoped like the
	// graph-validation endpoint, so a row's badge matches what opening the graph
	// shows in the header indicator.
	violationsByGraph := map[string]struct{ errors, warnings int }{}
	for _, violation := range persistedViolations {
		counts := violationsByGraph[violation.Graph]
		if violation.Severity == markdown.EdgeTypeSeverityError {
			counts.errors++
		} else {
			counts.warnings++
		}
		violationsByGraph[violation.Graph] = counts
	}
	graphViolationCounts := func(graphPath string) (int, int) {
		errorCount, warningCount := 0, 0
		for violationGraph, counts := range violationsByGraph {
			if violationGraph == graphPath || strings.HasPrefix(violationGraph, graphPath+"/") {
				errorCount += counts.errors
				warningCount += counts.warnings
			}
		}
		return errorCount, warningCount
	}

	if len(nodes) > 0 {
		for _, node := range nodes {
			errorCount, warningCount := graphViolationCounts(node.GraphPath)
			response.Graphs = append(response.Graphs, graphTreeNodeResponse{
				GraphPath:      node.GraphPath,
				DisplayName:    node.DisplayName,
				DirectCount:    node.DirectCount,
				TotalCount:     node.TotalCount,
				HasChildren:    node.HasChildren,
				CountLabel:     fmt.Sprintf("%d direct / %d total", node.DirectCount, node.TotalCount),
				Color:          graphDirectoryColors[node.GraphPath],
				CanvasDisabled: !graphCanvasEnabled[node.GraphPath],
				ErrorCount:     errorCount,
				WarningCount:   warningCount,
				Files:          filesByGraph[node.GraphPath],
			})
		}
	} else if len(filesByGraph) > 0 {
		graphPaths := make([]string, 0, len(filesByGraph))
		for graphPath := range filesByGraph {
			graphPaths = append(graphPaths, graphPath)
		}
		slices.Sort(graphPaths)

		for _, graphPath := range graphPaths {
			directCount := len(filesByGraph[graphPath])
			errorCount, warningCount := graphViolationCounts(graphPath)
			response.Graphs = append(response.Graphs, graphTreeNodeResponse{
				GraphPath:      graphPath,
				DisplayName:    graphPath,
				DirectCount:    directCount,
				TotalCount:     directCount,
				HasChildren:    false,
				CountLabel:     fmt.Sprintf("%d direct / %d total", directCount, directCount),
				Color:          graphDirectoryColors[graphPath],
				CanvasDisabled: !graphCanvasEnabled[graphPath],
				ErrorCount:     errorCount,
				WarningCount:   warningCount,
				Files:          filesByGraph[graphPath],
			})
		}
	}

	writeJSON(writer, http.StatusOK, response)
}

func pruneWorkspaceGraphDirectoryColors(root workspace.Root, nodes []index.GraphNode) (map[string]string, error) {
	return pruneWorkspaceGraphMap(root, nodes,
		func(cfg config.Workspace) map[string]string { return cfg.GUI.GraphDirectoryColors },
		func(cfg *config.Workspace, m map[string]string) { cfg.GUI.GraphDirectoryColors = m },
	)
}

func pruneWorkspaceGraphCanvasEnabled(root workspace.Root, nodes []index.GraphNode) (map[string]bool, error) {
	return pruneWorkspaceGraphMap(root, nodes,
		func(cfg config.Workspace) map[string]bool { return cfg.GUI.GraphCanvasEnabled },
		func(cfg *config.Workspace, m map[string]bool) { cfg.GUI.GraphCanvasEnabled = m },
	)
}

func pruneWorkspaceGraphMap[V any](root workspace.Root, nodes []index.GraphNode, getMap func(config.Workspace) map[string]V, setMap func(*config.Workspace, map[string]V)) (map[string]V, error) {
	workspaceConfig, err := readWorkspaceConfig(root)
	if err != nil {
		return nil, err
	}

	currentMap := getMap(workspaceConfig)
	if len(currentMap) == 0 {
		return map[string]V{}, nil
	}

	// Graph nodes are read from index projection data. If unavailable, avoid destructive
	// pruning and preserve configured values until a reliable graph projection is present.
	if len(nodes) == 0 {
		return currentMap, nil
	}

	validGraphPaths := make(map[string]struct{}, len(nodes))
	for _, node := range nodes {
		validGraphPaths[node.GraphPath] = struct{}{}
	}

	nextMap := make(map[string]V, len(currentMap))
	changed := false
	for graphPath, value := range currentMap {
		if _, ok := validGraphPaths[graphPath]; !ok {
			changed = true
			continue
		}
		nextMap[graphPath] = value
	}

	if !changed {
		return currentMap, nil
	}

	setMap(&workspaceConfig, nextMap)
	if err := PersistWorkspaceConfig(root, workspaceConfig); err != nil {
		return nil, err
	}

	return nextMap, nil
}

func (handler *apiHandler) handleGraphCanvas(writer http.ResponseWriter, request *http.Request) {
	selectedGraph := strings.TrimSpace(request.URL.Query().Get("graph"))
	if selectedGraph == "" {
		writeError(writer, http.StatusBadRequest, "graph query parameter must not be empty")
		return
	}

	documents, _, err := workspace.LoadDocumentsBestEffort(handler.resolvedRoot().FlowPath)
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	layoutPositions, err := workspace.GraphLayoutPositions(handler.resolvedRoot(), selectedGraph)
	if err != nil {
		status := http.StatusInternalServerError
		if strings.Contains(err.Error(), "must not be empty") {
			status = http.StatusBadRequest
		}

		writeError(writer, status, err.Error())
		return
	}

	persistedLayouts := make(map[string]graph.GraphCanvasNodeLayout, len(layoutPositions))
	for _, position := range layoutPositions {
		persistedLayouts[position.DocumentID] = graph.GraphCanvasNodeLayout{
			Position: graph.GraphCanvasPosition{X: position.X, Y: position.Y},
			Width:    position.Width,
			Height:   position.Height,
			ZIndex:   position.ZIndex,
		}
	}

	viewport, hasViewport, err := workspace.GraphLayoutViewport(handler.resolvedRoot(), selectedGraph)
	if err != nil {
		status := http.StatusInternalServerError
		if strings.Contains(err.Error(), "must not be empty") {
			status = http.StatusBadRequest
		}

		writeError(writer, status, err.Error())
		return
	}

	storedSections, err := workspace.GraphCanvasSections(handler.resolvedRoot(), selectedGraph)
	if err != nil {
		status := http.StatusInternalServerError
		if strings.Contains(err.Error(), "must not be empty") {
			status = http.StatusBadRequest
		}

		writeError(writer, status, err.Error())
		return
	}

	sections := make([]graphCanvasSectionRequest, 0, len(storedSections))
	for _, section := range storedSections {
		sections = append(sections, graphCanvasSectionRequest{
			ID:      section.SectionID,
			Title:   section.Title,
			NodeIDs: section.NodeIDs,
		})
	}

	view, err := graph.BuildGraphCanvasView(documents, selectedGraph, persistedLayouts)
	if err != nil {
		// If the graph exists as an empty directory (no documents yet), return an empty canvas
		// rather than an error so the frontend can show create actions.
		nodes, nodeErr := index.ReadGraphNodesWorkspace(handler.resolvedRoot().IndexPath, handler.resolvedRoot().FlowPath)
		if nodeErr == nil {
			for _, node := range nodes {
				if node.GraphPath == selectedGraph {
					response := graphCanvasResponse{
						SelectedGraph:   selectedGraph,
						AvailableGraphs: []string{selectedGraph},
						Nodes:           []graph.GraphCanvasNode{},
						Edges:           []graph.GraphCanvasEdge{},
						Sections:        sections,
					}
					if hasViewport {
						response.Viewport = &graphLayoutViewportRequest{X: viewport.X, Y: viewport.Y, Zoom: viewport.Zoom}
					}
					writeJSON(writer, http.StatusOK, response)
					return
				}
			}
		}
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	response := graphCanvasResponse{
		SelectedGraph:   view.SelectedGraph,
		AvailableGraphs: view.AvailableGraphs,
		LayerGuidance:   view.LayerGuidance,
		Nodes:           view.Nodes,
		Edges:           view.Edges,
		Sections:        sections,
	}
	if hasViewport {
		response.Viewport = &graphLayoutViewportRequest{X: viewport.X, Y: viewport.Y, Zoom: viewport.Zoom}
	}

	writeJSON(writer, http.StatusOK, response)
}

func (handler *apiHandler) handleGraphLayout(writer http.ResponseWriter, request *http.Request) {
	var payload graphLayoutRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	selectedGraph := strings.TrimSpace(payload.Graph)
	if selectedGraph == "" {
		writeError(writer, http.StatusBadRequest, "graph must not be empty")
		return
	}
	if len(payload.Positions) == 0 && payload.Viewport == nil {
		writeError(writer, http.StatusBadRequest, "positions and viewport must not both be empty")
		return
	}

	root := handler.resolvedRoot()
	documents, err := index.ReadGraphCanvasDocuments(root.IndexPath, root.FlowPath)
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	visibleIDs, err := graph.GraphCanvasVisibleDocumentIDs(documents, selectedGraph)
	if err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	visibleDocumentIDs := make(map[string]struct{}, len(visibleIDs))
	for _, id := range visibleIDs {
		visibleDocumentIDs[id] = struct{}{}
	}

	positions := make([]store.GraphLayoutPosition, 0, len(payload.Positions))
	responsePositions := make([]graphLayoutPositionRequest, 0, len(payload.Positions))
	for _, position := range payload.Positions {
		documentID := strings.TrimSpace(position.DocumentID)
		if documentID == "" {
			writeError(writer, http.StatusBadRequest, "documentId must not be empty")
			return
		}

		if _, ok := visibleDocumentIDs[documentID]; !ok {
			writeError(writer, http.StatusBadRequest, fmt.Sprintf("document %q is not visible in graph %q", documentID, selectedGraph))
			return
		}

		positions = append(positions, store.GraphLayoutPosition{
			GraphPath:  selectedGraph,
			DocumentID: documentID,
			X:          position.X,
			Y:          position.Y,
			Width:      position.Width,
			Height:     position.Height,
			ZIndex:     position.ZIndex,
		})
		responsePositions = append(responsePositions, graphLayoutPositionRequest{
			DocumentID: documentID,
			X:          position.X,
			Y:          position.Y,
			Width:      position.Width,
			Height:     position.Height,
			ZIndex:     position.ZIndex,
		})
	}

	if err := workspace.WriteGraphLayoutPositions(handler.resolvedRoot(), positions); err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	var responseViewport *graphLayoutViewportRequest
	if payload.Viewport != nil {
		viewport := store.GraphLayoutViewport{
			GraphPath: selectedGraph,
			X:         payload.Viewport.X,
			Y:         payload.Viewport.Y,
			Zoom:      payload.Viewport.Zoom,
		}
		if err := workspace.WriteGraphLayoutViewport(handler.resolvedRoot(), viewport); err != nil {
			if strings.Contains(err.Error(), "zoom must be greater than zero") {
				writeError(writer, http.StatusBadRequest, err.Error())
				return
			}
			writeError(writer, http.StatusInternalServerError, err.Error())
			return
		}

		responseViewport = &graphLayoutViewportRequest{X: viewport.X, Y: viewport.Y, Zoom: viewport.Zoom}
	}

	writeJSON(writer, http.StatusOK, graphLayoutResponse{Graph: selectedGraph, Positions: responsePositions, Viewport: responseViewport})
}

// handleGraphSections replaces the manual canvas sections of one graph. The
// payload is the complete section set: sections omitted from it are removed, so
// rename, reorder, create, and delete all share this one write.
func (handler *apiHandler) handleGraphSections(writer http.ResponseWriter, request *http.Request) {
	var payload graphSectionsRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	selectedGraph := strings.TrimSpace(payload.Graph)
	if selectedGraph == "" {
		writeError(writer, http.StatusBadRequest, "graph must not be empty")
		return
	}

	root := handler.resolvedRoot()
	documents, err := index.ReadGraphCanvasDocuments(root.IndexPath, root.FlowPath)
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	visibleIDs, err := graph.GraphCanvasVisibleDocumentIDs(documents, selectedGraph)
	if err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	visibleDocumentIDs := make(map[string]struct{}, len(visibleIDs))
	for _, id := range visibleIDs {
		visibleDocumentIDs[id] = struct{}{}
	}

	sections := make([]store.GraphCanvasSection, 0, len(payload.Sections))
	responseSections := make([]graphCanvasSectionRequest, 0, len(payload.Sections))
	for _, section := range payload.Sections {
		sectionID := strings.TrimSpace(section.ID)
		if sectionID == "" {
			writeError(writer, http.StatusBadRequest, "section id must not be empty")
			return
		}

		title := strings.TrimSpace(section.Title)
		if title == "" {
			writeError(writer, http.StatusBadRequest, "section title must not be empty")
			return
		}

		nodeIDs := make([]string, 0, len(section.NodeIDs))
		for _, rawNodeID := range section.NodeIDs {
			nodeID := strings.TrimSpace(rawNodeID)
			if nodeID == "" {
				continue
			}
			if _, ok := visibleDocumentIDs[nodeID]; !ok {
				writeError(writer, http.StatusBadRequest, fmt.Sprintf("document %q is not visible in graph %q", nodeID, selectedGraph))
				return
			}
			if slices.Contains(nodeIDs, nodeID) {
				continue
			}
			nodeIDs = append(nodeIDs, nodeID)
		}
		if len(nodeIDs) == 0 {
			writeError(writer, http.StatusBadRequest, fmt.Sprintf("section %q must contain at least one node", sectionID))
			return
		}

		sections = append(sections, store.GraphCanvasSection{
			GraphPath: selectedGraph,
			SectionID: sectionID,
			Title:     title,
			NodeIDs:   nodeIDs,
		})
		responseSections = append(responseSections, graphCanvasSectionRequest{ID: sectionID, Title: title, NodeIDs: nodeIDs})
	}

	if err := workspace.ReplaceGraphCanvasSections(handler.resolvedRoot(), selectedGraph, sections); err != nil {
		status := http.StatusInternalServerError
		if strings.Contains(err.Error(), "canvas section") {
			status = http.StatusBadRequest
		}
		writeError(writer, status, err.Error())
		return
	}

	writeJSON(writer, http.StatusOK, graphSectionsResponse{Graph: selectedGraph, Sections: responseSections})
}

// commandRunRegistry lazily creates the run registry for this server.
func (handler *apiHandler) commandRunRegistry() *execution.RunRegistry {
	handler.runRegistryMu.Lock()
	defer handler.runRegistryMu.Unlock()
	if handler.runRegistry == nil {
		handler.runRegistry = execution.NewRunRegistry()
	}
	return handler.runRegistry
}

// resolveCommandForAPI maps a command selector to its parsed document with
// transport-appropriate error codes (404 unknown, 422 workspace invalid).
func (handler *apiHandler) resolveCommandForAPI(writer http.ResponseWriter, selector string) (markdown.CommandDocument, bool) {
	document, err := execution.ResolveCommandDocument(handler.resolvedRoot(), selector)
	if err != nil {
		if strings.Contains(err.Error(), "not found") {
			writeError(writer, http.StatusNotFound, err.Error())
		} else {
			writeError(writer, http.StatusUnprocessableEntity, err.Error())
		}
		return markdown.CommandDocument{}, false
	}
	return document, true
}

// handleCommandTasks serves GET /api/commands/{id}/tasks: the runnable task
// inventory of a Taskfile command node.
func (handler *apiHandler) handleCommandTasks(writer http.ResponseWriter, request *http.Request) {
	selector := strings.TrimSuffix(strings.TrimPrefix(request.URL.Path, "/api/commands/"), "/tasks")
	if strings.TrimSpace(selector) == "" {
		writeError(writer, http.StatusBadRequest, "command id must not be empty")
		return
	}

	document, ok := handler.resolveCommandForAPI(writer, selector)
	if !ok {
		return
	}

	tasks, err := execution.ListTaskfileTasks(handler.resolvedRoot(), document)
	if err != nil {
		writeError(writer, http.StatusUnprocessableEntity, err.Error())
		return
	}

	writeJSON(writer, http.StatusOK, commandTasksResponse{Tasks: tasks})
}

// handleCommandRun serves POST /api/commands/{id}/run: validates the task
// name, starts the run in the background, and returns the run id.
func (handler *apiHandler) handleCommandRun(writer http.ResponseWriter, request *http.Request) {
	selector := strings.TrimSuffix(strings.TrimPrefix(request.URL.Path, "/api/commands/"), "/run")
	if strings.TrimSpace(selector) == "" {
		writeError(writer, http.StatusBadRequest, "command id must not be empty")
		return
	}

	var payload commandRunRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	document, ok := handler.resolveCommandForAPI(writer, selector)
	if !ok {
		return
	}

	// Single active run per command node: a second run would interleave
	// output and make the persisted Output section ambiguous. The frontend
	// disables the run buttons while a run is active; this guards the API.
	if active, ok := handler.commandRunRegistry().ActiveRunForCommand(document.Metadata.ID); ok {
		writeError(writer, http.StatusConflict, fmt.Sprintf("command %s already has a running task %q (run %s); cancel it or wait for completion", document.Metadata.ID, active.TaskName, active.ID))
		return
	}

	tasks, err := execution.ListTaskfileTasks(handler.resolvedRoot(), document)
	if err != nil {
		writeError(writer, http.StatusUnprocessableEntity, err.Error())
		return
	}

	available := make([]string, 0, len(tasks))
	hasDefault := false
	for _, info := range tasks {
		available = append(available, info.Name)
		if info.Name == "default" {
			hasDefault = true
		}
	}
	sort.Strings(available)

	taskName := strings.TrimSpace(payload.Task)
	if taskName == "" && !hasDefault {
		writeError(writer, http.StatusBadRequest, fmt.Sprintf("command node has no default task; available tasks: %s", strings.Join(available, ", ")))
		return
	}
	if taskName != "" && !slices.Contains(available, taskName) {
		writeError(writer, http.StatusBadRequest, fmt.Sprintf("task %q not found in command node; available tasks: %s", taskName, strings.Join(available, ", ")))
		return
	}

	run, err := handler.commandRunRegistry().RunTaskfileTask(handler.resolvedRoot(), document, taskName, execution.TaskRunOptions{
		OnComplete: handler.persistCommandOutput(selector),
	})
	if err != nil {
		writeError(writer, http.StatusUnprocessableEntity, err.Error())
		return
	}

	writeJSON(writer, http.StatusAccepted, commandRunStartResponse{RunID: run.ID})
}

// handleCommandRunCancel serves POST /api/command-runs/{runId}/cancel: it
// aborts a running task through the registry. Unknown or already-terminal
// runs answer 409 without side effects.
func (handler *apiHandler) handleCommandRunCancel(writer http.ResponseWriter, request *http.Request) {
	runID := strings.TrimSuffix(strings.TrimPrefix(request.URL.Path, "/api/command-runs/"), "/cancel")
	if strings.TrimSpace(runID) == "" {
		writeError(writer, http.StatusBadRequest, "run id must not be empty")
		return
	}

	run, ok := handler.commandRunRegistry().CancelRun(runID)
	if !ok {
		writeError(writer, http.StatusConflict, fmt.Sprintf("run %q is not running; nothing to cancel", runID))
		return
	}

	writeJSON(writer, http.StatusOK, commandRunStatusResponse{
		RunID:      run.ID,
		CommandID:  run.CommandID,
		TaskName:   run.TaskName,
		Status:     string(run.Status),
		ExitCode:   run.ExitCode,
		Error:      run.Error,
		Output:     run.Output,
		StartedAt:  run.StartedAt.Format(time.RFC3339Nano),
		FinishedAt: run.FinishedAt.Format(time.RFC3339Nano),
		DurationMS: run.Duration.Milliseconds(),
	})
} // persistCommandOutput returns the OnComplete hook that appends the latest
// run output to the node body's reserved Output section through the normal
// Markdown-first mutation path. Only the most recently finished run of the
// command node may write (concurrent runs finish in unpredictable order).
// Failures are best-effort: the run result is unaffected (accepted design
// limitation).
func (handler *apiHandler) persistCommandOutput(selector string) func(execution.TaskRun) {
	registry := handler.commandRunRegistry()
	return func(run execution.TaskRun) {
		handler.commandPersistMu.Lock()
		defer handler.commandPersistMu.Unlock()

		if latest, ok := registry.LatestTerminalRunForCommand(run.CommandID); !ok || latest.ID != run.ID {
			return
		}

		root := handler.resolvedRoot()
		document, err := execution.ResolveCommandDocument(root, selector)
		if err != nil {
			return
		}

		updatedBody := execution.WriteOutputSection(document.Body, run.Output)
		if updatedBody == document.Body {
			return
		}

		_, _ = handler.updateDocument(document.Metadata.ID, core.UpdateDocumentPatch{Body: &updatedBody})
	}
}

// commandRunSSEStatus is the SSE event payload for a run snapshot; the JSON
// shape matches commandRunStatusResponse so clients share one decoder.
type commandRunSSEStatus struct {
	commandRunStatusResponse
}

// commandRunSSECoalesceDelay bounds how often a burst of run notifications is
// turned into a snapshot. Every snapshot re-serializes up to the capped output
// buffer, so an unthrottled chatty task would spend its CPU on JSON instead of
// the task.
const commandRunSSECoalesceDelay = 50 * time.Millisecond

// handleCommandRunStream serves GET /api/command-runs/{runId}/stream: a
// Server-Sent Events stream of run snapshots. The first event is sent
// immediately (so subscribers see the current state without waiting for a
// change); further events are pushed whenever the registry signals a change
// for this run (output chunks, status transitions), coalescing bursts into
// one snapshot per drain. The stream ends after the first terminal snapshot.
// The polling endpoint remains as a fallback for environments without SSE.
func (handler *apiHandler) handleCommandRunStream(writer http.ResponseWriter, request *http.Request) {
	runID := strings.TrimSuffix(strings.TrimPrefix(request.URL.Path, "/api/command-runs/"), "/stream")
	if strings.TrimSpace(runID) == "" {
		writeError(writer, http.StatusBadRequest, "run id must not be empty")
		return
	}

	registry := handler.commandRunRegistry()
	if _, ok := registry.Snapshot(runID); !ok {
		writeError(writer, http.StatusNotFound, fmt.Sprintf("run %q not found", runID))
		return
	}

	flusher, ok := writer.(http.Flusher)
	if !ok {
		writeError(writer, http.StatusInternalServerError, "streaming unsupported")
		return
	}

	notify := registry.Subscribe()
	defer registry.Unsubscribe(notify)

	writer.Header().Set("Content-Type", "text/event-stream")
	writer.Header().Set("Cache-Control", "no-cache")
	writer.Header().Set("Connection", "keep-alive")
	writer.Header().Set("X-Accel-Buffering", "no")
	writer.WriteHeader(http.StatusOK)

	writeSnapshot := func() (terminal bool) {
		run, ok := registry.Snapshot(runID)
		if !ok {
			return true
		}
		payload, err := json.Marshal(commandRunSSEStatus{commandRunStatusResponse{
			RunID:      run.ID,
			CommandID:  run.CommandID,
			TaskName:   run.TaskName,
			Status:     string(run.Status),
			ExitCode:   run.ExitCode,
			Error:      run.Error,
			Output:     run.Output,
			StartedAt:  run.StartedAt.UTC().Format(time.RFC3339Nano),
			FinishedAt: formatOptionalTime(run.FinishedAt),
			DurationMS: run.Duration.Milliseconds(),
		}})
		if err != nil {
			return true
		}
		if _, err := fmt.Fprintf(writer, "event: run\ndata: %s\n\n", payload); err != nil {
			return true
		}
		flusher.Flush()
		return run.Status != execution.TaskRunStatusRunning
	}

	// First event immediately: the subscriber sees the current snapshot even
	// if the run already finished before it connected.
	if writeSnapshot() {
		return
	}

	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-request.Context().Done():
			return
		case <-ticker.C:
			// Comment line as keepalive: resets proxies' idle timers without
			// emitting a client-visible event.
			if _, err := fmt.Fprint(writer, ": keepalive\n\n"); err != nil {
				return
			}
			flusher.Flush()
		case <-notify:
			// Wait out the burst before snapshotting: a task that writes many
			// output chunks per second would otherwise force one full JSON
			// snapshot of the output buffer per chunk. Cancellation stays
			// responsive during the wait.
			select {
			case <-request.Context().Done():
				return
			case <-time.After(commandRunSSECoalesceDelay):
			}
			// Drain any signals that arrived during the wait into one snapshot.
			for drained := true; drained; {
				select {
				case <-notify:
				default:
					drained = false
				}
			}
			if writeSnapshot() {
				return
			}
		}
	}
}

func formatOptionalTime(value time.Time) string {
	if value.IsZero() {
		return ""
	}
	return value.UTC().Format(time.RFC3339Nano)
}

// handleCommandRunStatus serves GET /api/command-runs/{runId}.
func (handler *apiHandler) handleCommandRunStatus(writer http.ResponseWriter, request *http.Request) {
	runID := strings.TrimPrefix(request.URL.Path, "/api/command-runs/")
	if strings.TrimSpace(runID) == "" {
		writeError(writer, http.StatusBadRequest, "run id must not be empty")
		return
	}

	run, ok := handler.commandRunRegistry().Snapshot(runID)
	if !ok {
		writeError(writer, http.StatusNotFound, fmt.Sprintf("run %q not found", runID))
		return
	}

	writeJSON(writer, http.StatusOK, commandRunStatusResponse{
		RunID:      run.ID,
		CommandID:  run.CommandID,
		TaskName:   run.TaskName,
		Status:     string(run.Status),
		ExitCode:   run.ExitCode,
		Error:      run.Error,
		Output:     run.Output,
		StartedAt:  run.StartedAt.UTC().Format(time.RFC3339Nano),
		FinishedAt: formatOptionalTime(run.FinishedAt),
		DurationMS: run.Duration.Milliseconds(),
	})
}

func (handler *apiHandler) handleDocument(writer http.ResponseWriter, request *http.Request) {
	documentID := strings.TrimPrefix(request.URL.Path, "/api/documents/")
	if strings.TrimSpace(documentID) == "" {
		writeError(writer, http.StatusBadRequest, "document id must not be empty")
		return
	}

	parseFailure, found, err := index.ReadDocumentParseFailureWorkspace(handler.resolvedRoot().IndexPath, handler.resolvedRoot().FlowPath, documentID)
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}
	if found {
		writeError(writer, http.StatusUnprocessableEntity, fmt.Sprintf("document file %s has invalid format: %s", parseFailure.Path, parseFailure.ParseError))
		return
	}

	response, ok, err := buildDocumentReadResponse(handler.resolvedRoot(), documentID)
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	if !ok {
		writeError(writer, http.StatusNotFound, fmt.Sprintf("document %q not found", documentID))
		return
	}

	writeJSON(writer, http.StatusOK, response)
}

func (handler *apiHandler) handleUpdateDocument(writer http.ResponseWriter, request *http.Request) {
	documentID := strings.TrimPrefix(request.URL.Path, "/api/documents/")
	if strings.TrimSpace(documentID) == "" {
		writeError(writer, http.StatusBadRequest, "document id must not be empty")
		return
	}

	var payload updateDocumentRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	workspaceDocument, err := core.UpdateDocument(core.UpdateDocumentRequest{
		DocumentID: documentID,
		Patch:      updateDocumentPatchFromPayload(payload),
	}, handler.updateDocument)
	if err != nil {
		writeMutationError(writer, err)
		return
	}

	response, err := LoadDocumentResponse(handler.resolvedRoot(), documentIDForResponse(workspaceDocument.Document))
	if err != nil {
		writeMutationError(writer, err)
		return
	}

	writeJSON(writer, http.StatusOK, response)
}

// updateDocumentPatchFromPayload keeps HTTP decoding and pointer semantics at
// the transport edge before passing a canonical patch into shared core logic.
func updateDocumentPatchFromPayload(payload updateDocumentRequest) core.UpdateDocumentPatch {
	return core.UpdateDocumentPatch{
		ID:          payload.ID,
		Graph:       payload.Graph,
		FileName:    payload.FileName,
		Title:       payload.Title,
		Description: payload.Description,
		Tags:        payload.Tags,
		CreatedAt:   payload.CreatedAt,
		UpdatedAt:   payload.UpdatedAt,
		// The declared base is carried through unchanged so the store can reject a
		// stale whole-document save instead of reverting a newer commit.
		BaseUpdatedAt: payload.BaseUpdatedAt,
		BaseRevision:  payload.BaseRevision,
		Body:          payload.Body,
		Blocks:        payload.Blocks,
		Status:        payload.Status,
		Start:         payload.Start,
		Due:           payload.Due,
		Links:         nodeLinksPatchFromPayload(payload.Links),
		Name:          payload.Name,
		Env:           payload.Env,
		Run:           payload.Run,
		Color:         payload.Color,
	}
}

func (handler *apiHandler) handleRenameGraph(writer http.ResponseWriter, request *http.Request) {
	graphName, ok := graphNameFromGraphRequestPath(request.URL.Path)
	if !ok {
		writeError(writer, http.StatusBadRequest, "graph name must not be empty")
		return
	}

	if strings.TrimSpace(graphName) == "" {
		writeError(writer, http.StatusBadRequest, "graph name must not be empty")
		return
	}

	var payload renameGraphRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}
	payload.Name = strings.TrimSpace(payload.Name)

	if err := core.RenameGraph(core.RenameGraphRequest{
		CurrentName: graphName,
		NextName:    payload.Name,
		AfterRename: func() error {
			return RemapGraphDirectoryColors(handler.resolvedRoot(), graphName, payload.Name)
		},
	}, func(currentName string, nextName string) error {
		return workspace.RenameGraph(handler.resolvedRoot(), currentName, nextName)
	}); err != nil {
		var invalidMutation workspace.InvalidMutationError
		var documentNotFound workspace.DocumentNotFoundError
		switch {
		case errors.As(err, &invalidMutation), errors.As(err, &documentNotFound):
			writeMutationError(writer, err)
		default:
			writeError(writer, http.StatusInternalServerError, err.Error())
		}
		return
	}

	writeJSON(writer, http.StatusOK, createGraphResponse{Name: payload.Name})
}

func (handler *apiHandler) handleDeleteGraph(writer http.ResponseWriter, request *http.Request) {
	graphName, ok := graphNameFromGraphRequestPath(request.URL.Path)
	if !ok {
		writeError(writer, http.StatusBadRequest, "graph name must not be empty")
		return
	}

	if strings.TrimSpace(graphName) == "" {
		writeError(writer, http.StatusBadRequest, "graph name must not be empty")
		return
	}

	if err := core.DeleteGraph(core.DeleteGraphRequest{
		Name: graphName,
		AfterDelete: func() error {
			return DeleteGraphDirectoryColors(handler.resolvedRoot(), graphName)
		},
	}, func(name string) error {
		return workspace.DeleteGraph(handler.resolvedRoot(), name)
	}); err != nil {
		var invalidMutation workspace.InvalidMutationError
		var documentNotFound workspace.DocumentNotFoundError
		switch {
		case errors.As(err, &invalidMutation), errors.As(err, &documentNotFound):
			writeMutationError(writer, err)
		default:
			writeError(writer, http.StatusInternalServerError, err.Error())
		}
		return
	}

	writeJSON(writer, http.StatusOK, deleteGraphResponse{Deleted: true, Name: graphName})
}

func (handler *apiHandler) handleUpdateGraphColor(writer http.ResponseWriter, request *http.Request) {
	graphName, ok := graphNameFromGraphColorRequestPath(request.URL.Path)
	if !ok {
		writeError(writer, http.StatusBadRequest, "graph name must not be empty")
		return
	}

	if !handler.graphExists(graphName) {
		writeError(writer, http.StatusNotFound, fmt.Sprintf("graph %q not found", graphName))
		return
	}

	var payload updateGraphColorRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	workspaceConfig, err := readWorkspaceConfig(handler.resolvedRoot())
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	color := strings.TrimSpace(payload.Color)
	if color == "" {
		if len(workspaceConfig.GUI.GraphDirectoryColors) > 0 {
			delete(workspaceConfig.GUI.GraphDirectoryColors, graphName)
		}
	} else {
		if workspaceConfig.GUI.GraphDirectoryColors == nil {
			workspaceConfig.GUI.GraphDirectoryColors = map[string]string{}
		}
		workspaceConfig.GUI.GraphDirectoryColors[graphName] = color
	}

	if !handler.persistWorkspaceConfigForRequest(writer, workspaceConfig) {
		return
	}

	writeJSON(writer, http.StatusOK, updateGraphColorResponse{Name: graphName, Color: workspaceConfig.GUI.GraphDirectoryColors[graphName]})
}

func (handler *apiHandler) handleUpdateGraphCanvasDisabled(writer http.ResponseWriter, request *http.Request) {
	graphName, ok := graphNameFromGraphCanvasDisabledRequestPath(request.URL.Path)
	if !ok {
		writeError(writer, http.StatusBadRequest, "graph name must not be empty")
		return
	}

	if !handler.graphExists(graphName) {
		writeError(writer, http.StatusNotFound, fmt.Sprintf("graph %q not found", graphName))
		return
	}

	var payload updateGraphCanvasDisabledRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	workspaceConfig, err := readWorkspaceConfig(handler.resolvedRoot())
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	if payload.Disabled {
		if len(workspaceConfig.GUI.GraphCanvasEnabled) > 0 {
			delete(workspaceConfig.GUI.GraphCanvasEnabled, graphName)
		}
	} else {
		if workspaceConfig.GUI.GraphCanvasEnabled == nil {
			workspaceConfig.GUI.GraphCanvasEnabled = map[string]bool{}
		}
		workspaceConfig.GUI.GraphCanvasEnabled[graphName] = true
	}

	// Canvas enablement is store-backed configuration state; the derived index
	// only projects it, so a single store write is enough.
	if err := workspace.SaveWorkspaceConfig(handler.resolvedRoot(), workspaceConfig); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	writeJSON(writer, http.StatusOK, updateGraphCanvasDisabledResponse{Name: graphName, CanvasDisabled: !workspaceConfig.GUI.GraphCanvasEnabled[graphName]})
}

func (handler *apiHandler) handleDeleteDocument(writer http.ResponseWriter, request *http.Request) {
	documentID := strings.TrimPrefix(request.URL.Path, "/api/documents/")
	if strings.TrimSpace(documentID) == "" {
		writeError(writer, http.StatusBadRequest, "document id must not be empty")
		return
	}

	var payload deleteDocumentRequest
	// ContentLength is -1 for chunked/unknown-length bodies, which may still
	// carry a payload, so only skip decoding when the body is provably empty.
	if request.Body != nil && request.ContentLength != 0 {
		if err := decodeJSONRequest(request, &payload); err != nil {
			writeError(writer, http.StatusBadRequest, err.Error())
			return
		}
	}

	relativePath, strippedReferences, err := core.DeleteDocument(core.DeleteDocumentRequest{DocumentID: strings.TrimSpace(documentID), Force: payload.Force}, func(id string) (string, []string, error) {
		if payload.Force {
			return workspace.ForceDeleteDocumentByID(handler.resolvedRoot(), id)
		}
		relativePath, err := workspace.DeleteDocumentByID(handler.resolvedRoot(), id)
		return relativePath, nil, err
	})
	if err != nil {
		writeMutationError(writer, err)
		return
	}

	writeJSON(writer, http.StatusOK, deleteDocumentResponse{Deleted: true, ID: strings.TrimSpace(documentID), Path: relativePath, StrippedReferences: strippedReferences})
}

func (handler *apiHandler) handleMergeDocuments(writer http.ResponseWriter, request *http.Request) {
	var payload mergeDocumentsRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	merged, err := workspace.MergeDocuments(handler.resolvedRoot(), workspace.MergeDocumentsInput{
		DocumentIDs: payload.DocumentIDs,
	})
	if err != nil {
		writeMutationError(writer, err)
		return
	}

	response, err := LoadDocumentResponse(handler.resolvedRoot(), documentIDForResponse(merged.Document))
	if err != nil {
		writeMutationError(writer, err)
		return
	}

	writeJSON(writer, http.StatusOK, response)
}

func (handler *apiHandler) handleAddReference(writer http.ResponseWriter, request *http.Request) {
	var payload addReferenceRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	if err := workspace.AddLink(handler.resolvedRoot(), payload.FromID, payload.ToID, payload.Context, normalizeRelationshipPayload(payload.Relationships)); err != nil {
		writeMutationError(writer, err)
		return
	}

	response, err := LoadDocumentResponse(handler.resolvedRoot(), payload.FromID)
	if err != nil {
		writeMutationError(writer, err)
		return
	}

	writeJSON(writer, http.StatusOK, response)
}

func (handler *apiHandler) handleRemoveReference(writer http.ResponseWriter, request *http.Request) {
	var payload removeReferenceRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	if err := workspace.RemoveLink(handler.resolvedRoot(), payload.FromID, payload.ToID); err != nil {
		writeMutationError(writer, err)
		return
	}

	response, err := LoadDocumentResponse(handler.resolvedRoot(), payload.FromID)
	if err != nil {
		writeMutationError(writer, err)
		return
	}

	writeJSON(writer, http.StatusOK, response)
}

func (handler *apiHandler) handleUpdateReferenceContext(writer http.ResponseWriter, request *http.Request) {
	var payload updateReferenceContextRequest
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}

	if err := workspace.UpdateLinkContext(handler.resolvedRoot(), payload.FromID, payload.ToID, payload.Context, normalizeRelationshipPayload(payload.Relationships)); err != nil {
		writeMutationError(writer, err)
		return
	}

	response, err := LoadDocumentResponse(handler.resolvedRoot(), payload.FromID)
	if err != nil {
		writeMutationError(writer, err)
		return
	}

	writeJSON(writer, http.StatusOK, response)
}

func (handler *apiHandler) handleSearch(writer http.ResponseWriter, request *http.Request) {
	anyQuery := strings.TrimSpace(request.URL.Query().Get("q"))
	if anyQuery == "" {
		anyQuery = strings.TrimSpace(request.URL.Query().Get("query"))
	}

	filters := index.SearchFilters{
		Any:         anyQuery,
		Tag:         strings.TrimSpace(request.URL.Query().Get("tag")),
		Title:       strings.TrimSpace(request.URL.Query().Get("title")),
		Description: strings.TrimSpace(request.URL.Query().Get("description")),
		Content:     strings.TrimSpace(request.URL.Query().Get("content")),
		Graph:       strings.TrimSpace(request.URL.Query().Get("graph")),
		Feature:     strings.TrimSpace(request.URL.Query().Get("feature")),
		Type:        strings.TrimSpace(request.URL.Query().Get("type")),
	}

	limit := 10
	if rawLimit := strings.TrimSpace(request.URL.Query().Get("limit")); rawLimit != "" {
		parsedLimit, err := strconv.Atoi(rawLimit)
		if err != nil {
			writeError(writer, http.StatusBadRequest, "limit must be an integer")
			return
		}

		if parsedLimit <= 0 {
			writeError(writer, http.StatusBadRequest, "limit must be positive")
			return
		}

		limit = parsedLimit
	}

	results, err := index.SearchWorkspaceWithFilters(handler.resolvedRoot().IndexPath, handler.resolvedRoot().FlowPath, filters, limit)
	if err != nil {
		var syntaxErr *searchquery.SyntaxError
		if errors.As(err, &syntaxErr) {
			writeJSON(writer, http.StatusBadRequest, map[string]any{
				"error":    syntaxErr.Error(),
				"position": syntaxErr.Position,
			})
			return
		}

		status := http.StatusInternalServerError
		if strings.Contains(err.Error(), "must not be empty") {
			status = http.StatusBadRequest
		}

		writeError(writer, status, err.Error())
		return
	}

	writeJSON(writer, http.StatusOK, results)
}

func (handler *apiHandler) handleReferenceTargets(writer http.ResponseWriter, request *http.Request) {
	query := strings.TrimSpace(request.URL.Query().Get("q"))
	if query == "" {
		query = strings.TrimSpace(request.URL.Query().Get("query"))
	}

	limit := 8
	if rawLimit := strings.TrimSpace(request.URL.Query().Get("limit")); rawLimit != "" {
		parsedLimit, err := strconv.Atoi(rawLimit)
		if err != nil {
			writeError(writer, http.StatusBadRequest, "limit must be an integer")
			return
		}
		limit = parsedLimit
	}

	documents, _, err := workspace.LoadDocumentsBestEffort(handler.resolvedRoot().FlowPath)
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	targets, err := markdown.LookupReferenceTargets(documents, query, strings.TrimSpace(request.URL.Query().Get("graph")), limit)
	if err != nil {
		status := http.StatusInternalServerError
		if strings.Contains(err.Error(), "must not be empty") {
			status = http.StatusBadRequest
		}
		writeError(writer, status, err.Error())
		return
	}

	responses := make([]referenceTargetResponse, len(targets))
	for index, target := range targets {
		responses[index] = referenceTargetResponse{
			ID:         target.ID,
			Type:       string(target.Type),
			Graph:      target.Graph,
			Title:      target.Title,
			Path:       target.Path,
			Breadcrumb: target.Breadcrumb,
		}
	}

	writeJSON(writer, http.StatusOK, responses)
}

func (handler *apiHandler) handleBacklinks(writer http.ResponseWriter, request *http.Request) {
	targetID := strings.TrimSpace(request.URL.Query().Get("id"))
	if targetID == "" {
		writeError(writer, http.StatusBadRequest, "id must not be empty")
		return
	}

	backlinks, err := index.ReadBacklinksWorkspace(handler.resolvedRoot().IndexPath, handler.resolvedRoot().FlowPath, targetID)
	if err != nil {
		status := http.StatusInternalServerError
		if strings.Contains(err.Error(), "must not be empty") {
			status = http.StatusBadRequest
		}
		writeError(writer, status, err.Error())
		return
	}

	response := make([]backlinkResponse, len(backlinks))
	for i, backlink := range backlinks {
		response[i] = backlinkResponse{
			ID:    backlink.ID,
			Type:  backlink.Type,
			Graph: backlink.Graph,
			Title: backlink.Title,
			Path:  backlink.Path,
		}
	}

	writeJSON(writer, http.StatusOK, response)
}

func (handler *apiHandler) handleNodeView(writer http.ResponseWriter, request *http.Request) {
	id := strings.TrimSpace(request.URL.Query().Get("id"))
	graph := strings.TrimSpace(request.URL.Query().Get("graph"))

	view, err := index.ReadNodeViewWorkspace(handler.resolvedRoot().IndexPath, handler.resolvedRoot().FlowPath, id, graph)
	if err != nil {
		switch {
		case strings.Contains(err.Error(), "must not be empty"):
			writeError(writer, http.StatusBadRequest, err.Error())
		case strings.Contains(err.Error(), "not found"):
			writeError(writer, http.StatusNotFound, err.Error())
		default:
			writeError(writer, http.StatusInternalServerError, err.Error())
		}
		return
	}

	writeJSON(writer, http.StatusOK, view)
}

func (handler *apiHandler) handleGUIStop(writer http.ResponseWriter, _ *http.Request) {
	if handler.options.Stop == nil {
		writeError(writer, http.StatusNotImplemented, "gui stop is not available")
		return
	}

	if err := handler.options.Stop(); err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(writer, http.StatusAccepted, map[string]bool{"stopping": true})
}

func readWorkspaceConfig(root workspace.Root) (config.Workspace, error) {
	return workspace.WorkspaceConfig(root)
}

func graphNameFromGraphRequestPath(path string) (string, bool) {
	graphNameRaw := strings.TrimPrefix(path, "/api/graphs/")
	if graphNameRaw == "" {
		return "", false
	}

	decoded, err := url.PathUnescape(graphNameRaw)
	if err != nil {
		return "", false
	}

	return strings.TrimSpace(decoded), strings.TrimSpace(decoded) != ""
}

func graphNameFromGraphColorRequestPath(path string) (string, bool) {
	if !strings.HasSuffix(path, "/color") {
		return "", false
	}

	trimmed := strings.TrimSuffix(path, "/color")
	return graphNameFromGraphRequestPath(trimmed)
}

func graphNameFromGraphCanvasDisabledRequestPath(path string) (string, bool) {
	if !strings.HasSuffix(path, "/canvas-disabled") {
		return "", false
	}

	trimmed := strings.TrimSuffix(path, "/canvas-disabled")
	return graphNameFromGraphRequestPath(trimmed)
}

func graphNameFromGraphFilesRequestPath(path string) (string, bool) {
	if !strings.HasSuffix(path, "/files") {
		return "", false
	}

	trimmed := strings.TrimSuffix(path, "/files")
	return graphNameFromGraphRequestPath(trimmed)
}

func graphNameFromGraphDownloadRequestPath(path string) (string, bool) {
	if !strings.HasSuffix(path, "/download") {
		return "", false
	}

	trimmed := strings.TrimSuffix(path, "/download")
	return graphNameFromGraphRequestPath(trimmed)
}

func (handler *apiHandler) handleDownloadGraphArchive(writer http.ResponseWriter, request *http.Request) {
	graphName, ok := graphNameFromGraphDownloadRequestPath(request.URL.Path)
	if !ok {
		writeError(writer, http.StatusBadRequest, "graph path is required")
		return
	}

	if !handler.graphExists(graphName) {
		writeError(writer, http.StatusNotFound, "graph not found")
		return
	}

	archive, err := buildGraphArchive(handler.resolvedRoot(), graphName)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			writeError(writer, http.StatusNotFound, "graph not found")
			return
		}
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	archiveName := strings.ReplaceAll(strings.TrimSpace(graphName), "/", "-")
	if archiveName == "" {
		archiveName = "graph"
	}

	writer.Header().Set("Content-Type", "application/zip")
	writer.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=\"%s.zip\"", archiveName))
	writer.Header().Set("Content-Length", strconv.Itoa(len(archive)))
	_, _ = writer.Write(archive)
}

// storedArchiveDocuments renders every canonical store document as Markdown,
// keyed by its `.flow`-relative path. Markdown is export-only, so archives are
// built from the store rather than from on-disk backups, which a store-only
// workspace never writes.
func storedArchiveDocuments(root workspace.Root) (map[string][]byte, error) {
	documents, err := workspace.LoadDocuments(root.FlowPath)
	if err != nil {
		return nil, err
	}

	rendered := make(map[string][]byte, len(documents))
	for _, item := range documents {
		data, err := markdown.SerializeDocument(item.Document)
		if err != nil {
			return nil, fmt.Errorf("render %s: %w", item.Path, err)
		}
		rendered[item.Path] = data
	}

	return rendered, nil
}

// writeZipEntry adds one archive entry with deflate compression.
func writeZipEntry(zipWriter *zip.Writer, name string, data []byte) error {
	header := &zip.FileHeader{Name: name, Method: zip.Deflate}
	entry, err := zipWriter.CreateHeader(header)
	if err != nil {
		return err
	}
	_, err = entry.Write(data)
	return err
}

// buildGraphArchive zips one graph. Documents come from the canonical store
// (rendered as Markdown); any on-disk files under the graph directory (image
// assets) are added on top.
func buildGraphArchive(root workspace.Root, graphPath string) ([]byte, error) {
	cleanGraphPath := filepath.Clean(filepath.FromSlash(strings.TrimSpace(graphPath)))
	if cleanGraphPath == "." || strings.HasPrefix(cleanGraphPath, "..") {
		return nil, fmt.Errorf("invalid graph path")
	}

	baseGraphsDir := filepath.Join(root.FlowPath, workspace.DataDirName, workspace.GraphsDirName)
	targetGraphDir := filepath.Join(baseGraphsDir, cleanGraphPath)

	documents, err := storedArchiveDocuments(root)
	if err != nil {
		return nil, err
	}

	graphsPrefix := filepath.ToSlash(filepath.Join(workspace.DataDirName, workspace.GraphsDirName))
	documentPrefix := graphsPrefix + "/" + filepath.ToSlash(cleanGraphPath)

	var buffer bytes.Buffer
	zipWriter := zip.NewWriter(&buffer)
	written := map[string]struct{}{}

	for _, relativePath := range sortedArchivePaths(documents) {
		if relativePath != documentPrefix && !strings.HasPrefix(relativePath, documentPrefix+"/") {
			continue
		}
		archivePath := strings.TrimPrefix(relativePath, graphsPrefix+"/")
		if err := writeZipEntry(zipWriter, archivePath, documents[relativePath]); err != nil {
			_ = zipWriter.Close()
			return nil, fmt.Errorf("build graph archive: %w", err)
		}
		written[archivePath] = struct{}{}
	}

	// Inlined assets come from the store, so a purged graph still archives its
	// images; on-disk files are added afterwards only to cover untracked ones.
	if err := addStoredAttachments(zipWriter, root, documentPrefix, graphsPrefix, "", written); err != nil {
		_ = zipWriter.Close()
		return nil, fmt.Errorf("build graph archive: %w", err)
	}

	if err := addDiskEntries(zipWriter, targetGraphDir, baseGraphsDir, written); err != nil {
		_ = zipWriter.Close()
		return nil, fmt.Errorf("build graph archive: %w", err)
	}

	if len(written) == 0 {
		_ = zipWriter.Close()
		return nil, os.ErrNotExist
	}

	if err := zipWriter.Close(); err != nil {
		return nil, fmt.Errorf("finalize graph archive: %w", err)
	}

	return buffer.Bytes(), nil
}

// addDiskEntries copies on-disk files under dir into the archive, keyed relative
// to baseDir, skipping paths already written from the store. A missing directory
// is not an error: a store-only workspace has no Markdown backup tree.
func addDiskEntries(zipWriter *zip.Writer, dir string, baseDir string, written map[string]struct{}) error {
	info, err := os.Stat(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if !info.IsDir() {
		return nil
	}

	return filepath.WalkDir(dir, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			return nil
		}

		// Markdown on disk is a backup/export artifact, never a content source:
		// documents are rendered from the canonical store above, so reading a
		// `.md` file here would put the file tree back on the normal path.
		if strings.EqualFold(filepath.Ext(path), ".md") {
			return nil
		}

		relativePath, relErr := filepath.Rel(baseDir, path)
		if relErr != nil {
			return relErr
		}
		zipPath := filepath.ToSlash(relativePath)
		if _, exists := written[zipPath]; exists {
			return nil
		}

		data, readErr := os.ReadFile(path)
		if readErr != nil {
			return readErr
		}
		if err := writeZipEntry(zipWriter, zipPath, data); err != nil {
			return err
		}
		written[zipPath] = struct{}{}
		return nil
	})
}

// addStoredAttachments writes every inlined attachment into the archive, with
// bytes read from the store rather than the filesystem. filterPrefix limits the
// selection to `.flow`-relative paths under that prefix (empty selects all),
// trimPrefix is removed from the archive key, and prepend is added to it, so the
// key matches how documents are keyed in the same archive. Paths already written
// are skipped.
func addStoredAttachments(zipWriter *zip.Writer, root workspace.Root, filterPrefix string, trimPrefix string, prepend string, written map[string]struct{}) error {
	attachments, err := workspace.StoredAttachments(root)
	if err != nil {
		return err
	}

	for _, attachment := range attachments {
		relativePath := filepath.ToSlash(attachment.Path)
		if filterPrefix != "" && relativePath != filterPrefix && !strings.HasPrefix(relativePath, filterPrefix+"/") {
			continue
		}

		archivePath := relativePath
		if trimPrefix != "" {
			archivePath = strings.TrimPrefix(archivePath, strings.TrimSuffix(trimPrefix, "/")+"/")
		}
		if prepend != "" {
			archivePath = filepath.ToSlash(filepath.Join(prepend, archivePath))
		}
		if archivePath == "" {
			continue
		}
		if _, exists := written[archivePath]; exists {
			continue
		}
		if err := writeZipEntry(zipWriter, archivePath, attachment.Content); err != nil {
			return err
		}
		written[archivePath] = struct{}{}
	}

	return nil
}

// sortedArchivePaths returns the document paths in deterministic order.
func sortedArchivePaths(documents map[string][]byte) []string {
	paths := make([]string, 0, len(documents))
	for path := range documents {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	return paths
}

func (handler *apiHandler) handleDownloadWorkspaceArchive(writer http.ResponseWriter, _ *http.Request) {
	archive, err := buildWorkspaceArchive(handler.resolvedRoot())
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	workspaceName := filepath.Base(handler.resolvedRoot().WorkspacePath)
	if workspaceName == "" || workspaceName == "." || workspaceName == string(filepath.Separator) {
		workspaceName = "workspace"
	}

	writer.Header().Set("Content-Type", "application/zip")
	writer.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=\"%s-workspace.zip\"", workspaceName))
	writer.Header().Set("Content-Length", strconv.Itoa(len(archive)))
	_, _ = writer.Write(archive)
}

// buildWorkspaceArchive zips the whole workspace. Documents are rendered from
// the canonical store (Markdown is export-only); every other on-disk file
// (config, assets) is added on top so nothing is lost.
func buildWorkspaceArchive(root workspace.Root) ([]byte, error) {
	workspaceDir := root.FlowPath
	info, err := os.Stat(workspaceDir)
	if err != nil {
		return nil, fmt.Errorf("read workspace: %w", err)
	}
	if !info.IsDir() {
		return nil, fmt.Errorf("workspace path is not a directory")
	}

	documents, err := storedArchiveDocuments(root)
	if err != nil {
		return nil, err
	}

	var buffer bytes.Buffer
	zipWriter := zip.NewWriter(&buffer)
	written := map[string]struct{}{}

	for _, relativePath := range sortedArchivePaths(documents) {
		archivePath := filepath.ToSlash(filepath.Join(workspace.DirName, relativePath))
		if err := writeZipEntry(zipWriter, archivePath, documents[relativePath]); err != nil {
			_ = zipWriter.Close()
			return nil, fmt.Errorf("build workspace archive: %w", err)
		}
		written[archivePath] = struct{}{}
	}

	// Inlined assets come from the store under `.flow/data/…`, so an archive of
	// a fully purged workspace still carries every referenced image; on-disk
	// files are added afterwards only to cover untracked ones.
	if err := addStoredAttachments(zipWriter, root, "", "", workspace.DirName, written); err != nil {
		_ = zipWriter.Close()
		return nil, fmt.Errorf("build workspace archive: %w", err)
	}

	if err := addDiskEntries(zipWriter, workspaceDir, filepath.Dir(workspaceDir), written); err != nil {
		_ = zipWriter.Close()
		return nil, fmt.Errorf("build workspace archive: %w", err)
	}

	if err := zipWriter.Close(); err != nil {
		return nil, fmt.Errorf("finalize workspace archive: %w", err)
	}

	return buffer.Bytes(), nil
}

func titleFromFileName(name string) string {
	base := strings.TrimSuffix(filepath.Base(name), filepath.Ext(name))
	base = strings.ReplaceAll(base, "_", " ")
	base = strings.ReplaceAll(base, "-", " ")
	base = strings.TrimSpace(base)
	if base == "" {
		return "Untitled File"
	}

	words := strings.Fields(strings.ToLower(base))
	for index, word := range words {
		if word == "" {
			continue
		}
		words[index] = strings.ToUpper(word[:1]) + word[1:]
	}

	return strings.Join(words, " ")
}

func noteBodyForAsset(assetURL string, title string, extension string) string {
	lowerExt := strings.ToLower(extension)
	if isImageExtension(lowerExt) {
		return fmt.Sprintf("![%s](%s)\n", title, assetURL)
	}

	if lowerExt == ".pdf" {
		return fmt.Sprintf("[%s](%s)\n", title, assetURL)
	}

	return fmt.Sprintf("[%s](%s)\n", title, assetURL)
}

func isImageExtension(extension string) bool {
	switch strings.ToLower(extension) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp":
		return true
	default:
		return false
	}
}

// makeUniqueNoteSlug returns a note slug under graphPath that no existing
// document claims. Document content lives in the store, so uniqueness is checked
// against the store (via the same `graph/slug` id CreateDocument will use)
// rather than stat'ing a markdown file that no longer exists.
func makeUniqueNoteSlug(root workspace.Root, graphPath string, candidate string) string {
	base := strings.TrimSpace(candidate)
	if base == "" {
		base = "file-note"
	}

	for index := 0; ; index++ {
		slug := base
		if index > 0 {
			slug = fmt.Sprintf("%s-%d", base, index+1)
		}

		documentID := filepath.ToSlash(filepath.Join(graphPath, slug))
		if !workspace.DocumentIDExists(root, documentID) {
			return slug
		}
	}
}

func RemapGraphDirectoryColors(root workspace.Root, currentGraph string, nextGraph string) error {
	workspaceConfig, err := readWorkspaceConfig(root)
	if err != nil {
		return err
	}

	if len(workspaceConfig.GUI.GraphDirectoryColors) == 0 {
		return nil
	}

	nextColors := make(map[string]string, len(workspaceConfig.GUI.GraphDirectoryColors))
	for graphPath, color := range workspaceConfig.GUI.GraphDirectoryColors {
		remapped := graphPath
		if graphPath == currentGraph {
			remapped = nextGraph
		} else if strings.HasPrefix(graphPath, currentGraph+"/") {
			remapped = nextGraph + strings.TrimPrefix(graphPath, currentGraph)
		}
		nextColors[remapped] = color
	}

	workspaceConfig.GUI.GraphDirectoryColors = nextColors
	if err := PersistWorkspaceConfig(root, workspaceConfig); err != nil {
		return err
	}

	return nil
}

func DeleteGraphDirectoryColors(root workspace.Root, graphName string) error {
	workspaceConfig, err := readWorkspaceConfig(root)
	if err != nil {
		return err
	}

	if len(workspaceConfig.GUI.GraphDirectoryColors) == 0 {
		return nil
	}

	nextColors := make(map[string]string, len(workspaceConfig.GUI.GraphDirectoryColors))
	for graphPath, color := range workspaceConfig.GUI.GraphDirectoryColors {
		if graphPath == graphName || strings.HasPrefix(graphPath, graphName+"/") {
			continue
		}
		nextColors[graphPath] = color
	}

	workspaceConfig.GUI.GraphDirectoryColors = nextColors
	if err := PersistWorkspaceConfig(root, workspaceConfig); err != nil {
		return err
	}

	return nil
}

func (handler *apiHandler) persistWorkspaceConfigForRequest(writer http.ResponseWriter, workspaceConfig config.Workspace) bool {
	if err := workspace.SaveWorkspaceConfig(handler.resolvedRoot(), workspaceConfig); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return false
	}

	return true
}

func PersistWorkspaceConfig(root workspace.Root, workspaceConfig config.Workspace) error {
	return workspace.SaveWorkspaceConfig(root, workspaceConfig)
}

func buildDocumentResponse(item markdown.WorkspaceDocument, noteView graph.NoteGraphView, documents []markdown.WorkspaceDocument) (DocumentResponse, bool, error) {
	inlineReferences, err := resolveInlineReferenceResponses(documents, item)
	if err != nil {
		return DocumentResponse{}, false, err
	}

	featureSlug, err := featureSlugFromPath(item.Path)
	if err != nil {
		return DocumentResponse{}, false, err
	}

	d := item.Document
	// The store row's timestamp wins over the document's frontmatter one: it is
	// always present for store-backed documents and is the value the store's
	// stale-base guard compares against, so a client can echo it back verbatim.
	updatedAt := d.UpdatedAt()
	if item.StoreUpdatedAt != "" {
		updatedAt = item.StoreUpdatedAt
	}
	base := DocumentResponse{
		ID:               d.ID(),
		Type:             string(d.Kind()),
		FeatureSlug:      featureSlug,
		Graph:            d.Graph(),
		Title:            d.Title(),
		Description:      d.Description(),
		Path:             item.Path,
		Tags:             slices.Clone(d.Tags()),
		CreatedAt:        d.CreatedAt(),
		UpdatedAt:        updatedAt,
		Revision:         item.StoreRevision,
		Body:             d.BodyContent(),
		Blocks:           rawBlockJSON(item.BlocksJSON),
		Links:            convertLinks(d.Links()),
		Color:            d.Color(),
		InlineReferences: inlineReferences,
	}

	switch v := d.(type) {
	case markdown.TaskDocument:
		base.Status = v.Metadata.Status
		base.Start = v.Metadata.Start
		base.Due = v.Metadata.Due
	case markdown.CommandDocument:
		base.Name = v.Metadata.Name
		base.Env = markdown.CloneMap(v.Metadata.Env)
		base.Run = v.Metadata.Run
	case markdown.NoteDocument:
		node := noteView.Nodes[d.ID()]
		base.RelatedNoteIDs = slices.Clone(node.RelatedNoteIDs)
	}

	base.IncomingLinks = directionalIncomingLinks(documents, d.ID())

	return base, true, nil
}

// directionalIncomingLinks scans every workspace document's declared links and
// returns the entries that target documentID. Links are one-way declarations,
// so this is the authoritative source for an incoming-link list; symmetric
// related-note views must not be used for direction display.
func directionalIncomingLinks(documents []markdown.WorkspaceDocument, documentID string) []nodeReferenceResponse {
	incomingByNodeID := map[string]nodeReferenceResponse{}

	for _, item := range documents {
		source := item.Document
		if source.ID() == documentID {
			continue
		}

		for _, link := range source.Links() {
			if link.Node != documentID {
				continue
			}

			if _, ok := incomingByNodeID[source.ID()]; !ok {
				incomingByNodeID[source.ID()] = nodeReferenceResponse{
					Node:          source.ID(),
					Context:       link.Context,
					Relationships: slices.Clone(link.Relationships),
				}
			}
			break
		}
	}

	if len(incomingByNodeID) == 0 {
		return nil
	}

	result := make([]nodeReferenceResponse, 0, len(incomingByNodeID))
	for _, item := range documents {
		link, ok := incomingByNodeID[item.Document.ID()]
		if !ok {
			continue
		}
		result = append(result, link)
	}

	return result
}

func featureSlugFromPath(path string) (string, error) {
	graphPath, ok, err := markdown.GraphPathFromWorkspacePath(path)
	if err != nil {
		return "", err
	}
	if ok {
		parts := strings.Split(graphPath, "/")
		return parts[0], nil
	}

	if path == filepath.ToSlash(filepath.Join(workspace.DataDirName, workspace.HomeFileName)) {
		return "", nil
	}

	return "", fmt.Errorf("document path %q is not in canonical data/content/<graph-path>/<file>.md layout", path)
}

func convertLinks(links []markdown.NodeLink) []nodeReferenceResponse {
	if len(links) == 0 {
		return nil
	}

	result := make([]nodeReferenceResponse, len(links))
	for i, link := range links {
		result[i] = nodeReferenceResponse{
			Node:          link.Node,
			Context:       link.Context,
			Relationships: slices.Clone(link.Relationships),
		}
	}

	return result
}

func nodeLinksFromPayload(links []nodeReferenceResponse) []markdown.NodeLink {
	if len(links) == 0 {
		return nil
	}

	result := make([]markdown.NodeLink, len(links))
	for i, link := range links {
		result[i] = markdown.NodeLink{
			Node:          link.Node,
			Context:       link.Context,
			Relationships: normalizeRelationshipPayload(link.Relationships),
		}
	}

	return result
}

func normalizeRelationshipPayload(relationships []string) []string {
	if len(relationships) == 0 {
		return nil
	}

	seen := map[string]struct{}{}
	result := make([]string, 0, len(relationships))

	appendUnique := func(value string) {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			return
		}

		key := strings.ToLower(trimmed)
		if _, ok := seen[key]; ok {
			return
		}

		seen[key] = struct{}{}
		result = append(result, trimmed)
	}

	for _, relationship := range relationships {
		appendUnique(relationship)
	}

	if len(result) == 0 {
		return nil
	}

	return result
}

func nodeLinksPatchFromPayload(links *[]nodeReferenceResponse) *[]markdown.NodeLink {
	if links == nil {
		return nil
	}

	converted := nodeLinksFromPayload(*links)
	return &converted
}

func writeJSON(writer http.ResponseWriter, statusCode int, value any) {
	writer.Header().Set("Content-Type", "application/json")
	writer.WriteHeader(statusCode)
	_ = json.NewEncoder(writer).Encode(value)
}

func writeError(writer http.ResponseWriter, statusCode int, message string) {
	writeJSON(writer, statusCode, errorResponse{Error: message})
}

func writeMutationError(writer http.ResponseWriter, err error) {
	var invalidMutation workspace.InvalidMutationError
	var documentNotFound workspace.DocumentNotFoundError

	switch {
	case errors.As(err, &invalidMutation):
		writeError(writer, http.StatusBadRequest, err.Error())
	case errors.As(err, &documentNotFound):
		writeError(writer, http.StatusNotFound, err.Error())
	case errors.Is(err, store.ErrStaleDocument):
		// Optimistic-concurrency conflict: the caller's copy is behind a newer
		// commit, so the write was rejected instead of reverting it. 409 so the
		// client reloads and retries rather than treating it as a server fault.
		writeError(writer, http.StatusConflict, err.Error())
	default:
		writeError(writer, http.StatusInternalServerError, err.Error())
	}
}

func writeMultipartRequestError(writer http.ResponseWriter, err error, maxBytes int64) {
	var maxBytesError *http.MaxBytesError
	if errors.As(err, &maxBytesError) {
		writeError(writer, http.StatusRequestEntityTooLarge, fmt.Sprintf("request body is too large; maximum size is %d MiB", maxBytes>>20))
		return
	}
	writeError(writer, http.StatusBadRequest, fmt.Sprintf("parse multipart form: %v", err))
}

func decodeJSONRequest(request *http.Request, destination any) error {
	if request.Body != nil {
		request.Body = http.MaxBytesReader(nil, request.Body, maxJSONRequestBodyBytes)
	}
	decoder := json.NewDecoder(request.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(destination); err != nil {
		return fmt.Errorf("decode json body: %w", err)
	}

	if err := decoder.Decode(&struct{}{}); err != io.EOF {
		if err == nil {
			return fmt.Errorf("decode json body: unexpected trailing data")
		}
		return fmt.Errorf("decode json body: %w", err)
	}

	return nil
}

func LoadDocumentResponse(root workspace.Root, documentID string) (DocumentResponse, error) {
	parseFailure, found, err := index.ReadDocumentParseFailureWorkspace(root.IndexPath, root.FlowPath, documentID)
	if err != nil {
		return DocumentResponse{}, err
	}
	if found {
		return DocumentResponse{}, fmt.Errorf("document file %s has invalid format: %s", parseFailure.Path, parseFailure.ParseError)
	}

	response, ok, err := buildDocumentReadResponse(root, documentID)
	if err != nil {
		return DocumentResponse{}, err
	}

	if !ok {
		return DocumentResponse{}, workspace.DocumentNotFoundError{Selector: documentID}
	}

	return response, nil
}

// buildDocumentReadResponse loads the requested document in full and the rest of
// the workspace as a metadata-only projection, then builds the response — the
// same shape the previous full-workspace load produced, without decoding every
// other document's body. Returns ok=false when the document does not exist.
func buildDocumentReadResponse(root workspace.Root, documentID string) (DocumentResponse, bool, error) {
	matchedItem, documents, found, err := workspace.LoadDocumentReadModel(root.FlowPath, documentID)
	if err != nil {
		return DocumentResponse{}, false, err
	}
	if !found {
		return DocumentResponse{}, false, nil
	}

	noteView, err := graph.BuildNoteGraphView(documents)
	if err != nil {
		return DocumentResponse{}, false, err
	}

	response, ok, err := buildDocumentResponse(matchedItem, noteView, documents)
	if err != nil {
		return DocumentResponse{}, false, err
	}

	return response, ok, nil
}

func resolveInlineReferenceResponses(documents []markdown.WorkspaceDocument, item markdown.WorkspaceDocument) ([]inlineReferenceResponse, error) {
	referenceIndex, err := markdown.BuildReferenceIndex(documents)
	if err != nil {
		return nil, err
	}
	resolved, err := referenceIndex.ResolveInlineReferences(item)
	if err != nil {
		return nil, err
	}
	if len(resolved) == 0 {
		return nil, nil
	}

	responses := make([]inlineReferenceResponse, len(resolved))
	for index, reference := range resolved {
		responses[index] = inlineReferenceResponse{
			Token:            reference.Token,
			Raw:              reference.Raw,
			TargetID:         reference.Target.ID,
			TargetType:       string(reference.Target.Type),
			TargetGraph:      reference.Target.Graph,
			TargetTitle:      reference.Target.Title,
			TargetPath:       reference.Target.Path,
			TargetBreadcrumb: reference.Target.Breadcrumb,
		}
	}

	return responses, nil
}

func loadCalendarDocumentResponses(root workspace.Root) ([]calendarDocumentResponse, error) {
	documents, _, err := workspace.LoadDocumentsBestEffort(root.FlowPath)
	if err != nil {
		return nil, err
	}

	responses := make([]calendarDocumentResponse, 0, len(documents))
	for _, item := range documents {
		response, ok := buildCalendarDocumentResponse(item)
		if ok {
			responses = append(responses, response)
		}
	}

	slices.SortFunc(responses, func(left, right calendarDocumentResponse) int {
		return strings.Compare(left.Path, right.Path)
	})

	return responses, nil
}

func buildCalendarDocumentResponse(item markdown.WorkspaceDocument) (calendarDocumentResponse, bool) {
	d := item.Document
	if d.Kind() == markdown.HomeType {
		title := strings.TrimSpace(d.Title())
		if title == "" {
			title = markdown.DeriveHomeTitle(d.BodyContent())
		}
		return calendarDocumentResponse{
			ID:    "home",
			Type:  string(markdown.HomeType),
			Title: title,
			Path:  item.Path,
			Body:  markdown.NormalizeMarkdownText(d.BodyContent()),
		}, true
	}

	return calendarDocumentResponse{
		ID:    d.ID(),
		Type:  string(d.Kind()),
		Graph: d.Graph(),
		Title: d.Title(),
		Path:  item.Path,
		Body:  d.BodyContent(),
	}, true
}

func documentIDForResponse(document markdown.Document) string {
	return document.ID()
}

func LoadHomeResponse(root workspace.Root) (HomeResponse, error) {
	relativePath := filepath.ToSlash(filepath.Join(workspace.DataDirName, workspace.HomeFileName))

	documents, _, err := workspace.LoadDocumentsBestEffort(root.FlowPath)
	if err != nil {
		return HomeResponse{}, fmt.Errorf("load workspace documents: %w", err)
	}

	var homeItem *markdown.WorkspaceDocument
	for index := range documents {
		if documents[index].Path == relativePath {
			homeItem = &documents[index]
			break
		}
	}
	if homeItem == nil {
		return HomeResponse{ID: "home", Type: string(markdown.HomeType), Title: "Home", Description: "", Path: relativePath, Body: ""}, nil
	}

	homeDocument, ok := homeItem.Document.(markdown.HomeDocument)
	if !ok {
		return HomeResponse{}, fmt.Errorf("home.md must use type %q", markdown.HomeType)
	}

	id := strings.TrimSpace(homeDocument.Metadata.ID)
	if id == "" {
		id = "home"
	}
	title := strings.TrimSpace(homeDocument.Metadata.Title)
	if title == "" {
		title = markdown.DeriveHomeTitle(homeDocument.Body)
	}

	updatedAt := homeDocument.Metadata.UpdatedAt
	if homeItem.StoreUpdatedAt != "" {
		updatedAt = homeItem.StoreUpdatedAt
	}
	home := HomeResponse{
		ID:          id,
		Type:        string(markdown.HomeType),
		Title:       title,
		Description: homeDocument.Metadata.Description,
		Path:        relativePath,
		Body:        markdown.NormalizeMarkdownText(homeDocument.Body),
		UpdatedAt:   updatedAt,
		Revision:    homeItem.StoreRevision,
		Blocks:      rawBlockJSON(homeItem.BlocksJSON),
	}

	inlineReferences, err := resolveInlineReferenceResponses(documents, *homeItem)
	if err != nil {
		return HomeResponse{}, fmt.Errorf("resolve home inline references: %w", err)
	}
	home.InlineReferences = inlineReferences

	return home, nil
}

func WriteHomeDocument(root workspace.Root, payload HomeUpdateRequest) error {
	title := "Home"
	if payload.Title != nil && strings.TrimSpace(*payload.Title) != "" {
		title = *payload.Title
	}

	description := ""
	if payload.Description != nil {
		description = *payload.Description
	}

	body := ""
	if payload.Body != nil {
		body = markdown.NormalizeMarkdownText(*payload.Body)
	}

	blocks := ""
	if len(payload.Blocks) > 0 {
		blocks = string(payload.Blocks)
	}

	baseUpdatedAt := ""
	if payload.BaseUpdatedAt != nil {
		baseUpdatedAt = *payload.BaseUpdatedAt
	}
	baseRevision := int64(0)
	if payload.BaseRevision != nil {
		baseRevision = *payload.BaseRevision
	}

	if _, err := workspace.SaveHomeDocument(root, workspace.HomeUpdateInput{
		Title:         title,
		Description:   description,
		Body:          body,
		Blocks:        blocks,
		BaseUpdatedAt: baseUpdatedAt,
		BaseRevision:  baseRevision,
	}); err != nil {
		return fmt.Errorf("save home document: %w", err)
	}

	return nil
}
