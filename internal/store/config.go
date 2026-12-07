package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

// WorkspaceConfig is the singleton workspace configuration row. Map-shaped
// settings (canvas flags and integration hosts/projects) are stored as JSON so
// this package stays free of the config model; internal/core owns their
// encoding, defaults, and validation.
type WorkspaceConfig struct {
	Port                   int
	Appearance             string
	PanelLeftRatio         float64
	PanelRightRatio        float64
	CommandTimeout         string
	GraphCanvasEnabledJSON string
	JiraJSON               string
	AhaJSON                string
	UpdatedAt              string
}

// GetWorkspaceConfig returns the persisted configuration row. ok is false when
// the workspace has never been configured, in which case the caller applies
// defaults.
func (s *Store) GetWorkspaceConfig() (WorkspaceConfig, bool, error) {
	var config WorkspaceConfig
	err := s.db.QueryRow(`
		SELECT port, appearance, panel_left_ratio, panel_right_ratio, command_timeout,
		       graph_canvas_enabled_json, jira_json, aha_json, updated_at
		FROM workspace_config WHERE singleton_key = 1`).
		Scan(
			&config.Port,
			&config.Appearance,
			&config.PanelLeftRatio,
			&config.PanelRightRatio,
			&config.CommandTimeout,
			&config.GraphCanvasEnabledJSON,
			&config.JiraJSON,
			&config.AhaJSON,
			&config.UpdatedAt,
		)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return WorkspaceConfig{}, false, nil
		}
		return WorkspaceConfig{}, false, fmt.Errorf("store: read workspace config: %w", err)
	}

	return config, true, nil
}

// SaveWorkspaceConfig upserts the singleton configuration row in one
// transaction.
func (s *Store) SaveWorkspaceConfig(config WorkspaceConfig) error {
	config, err := normalizeWorkspaceConfig(config)
	if err != nil {
		return err
	}

	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWriteError(func() error { return s.saveWorkspaceConfig(config) })
}

func (s *Store) saveWorkspaceConfig(config WorkspaceConfig) error {
	transaction, err := s.db.Begin()
	if err != nil {
		return fmt.Errorf("store: begin workspace config write: %w", err)
	}
	defer func() { _ = transaction.Rollback() }()

	if err := saveWorkspaceConfigTx(transaction, config); err != nil {
		return err
	}

	if err := transaction.Commit(); err != nil {
		return fmt.Errorf("store: commit workspace config write: %w", err)
	}

	return nil
}

func saveWorkspaceConfigTx(transaction *sql.Tx, config WorkspaceConfig) error {
	if _, err := transaction.Exec(
		`INSERT INTO workspace_config (
			singleton_key, port, appearance, panel_left_ratio, panel_right_ratio,
			command_timeout, graph_canvas_enabled_json, jira_json, aha_json, updated_at
		) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(singleton_key) DO UPDATE SET
			port = excluded.port,
			appearance = excluded.appearance,
			panel_left_ratio = excluded.panel_left_ratio,
			panel_right_ratio = excluded.panel_right_ratio,
			command_timeout = excluded.command_timeout,
			graph_canvas_enabled_json = excluded.graph_canvas_enabled_json,
			jira_json = excluded.jira_json,
			aha_json = excluded.aha_json,
			updated_at = excluded.updated_at`,
		config.Port,
		config.Appearance,
		config.PanelLeftRatio,
		config.PanelRightRatio,
		config.CommandTimeout,
		config.GraphCanvasEnabledJSON,
		config.JiraJSON,
		config.AhaJSON,
		config.UpdatedAt,
	); err != nil {
		return fmt.Errorf("store: write workspace config: %w", err)
	}

	return nil
}

func normalizeWorkspaceConfig(config WorkspaceConfig) (WorkspaceConfig, error) {
	config.Appearance = strings.TrimSpace(config.Appearance)
	config.CommandTimeout = strings.TrimSpace(config.CommandTimeout)
	config.GraphCanvasEnabledJSON = strings.TrimSpace(config.GraphCanvasEnabledJSON)
	config.JiraJSON = strings.TrimSpace(config.JiraJSON)
	config.AhaJSON = strings.TrimSpace(config.AhaJSON)
	config.UpdatedAt = strings.TrimSpace(config.UpdatedAt)

	if config.Port < 1 || config.Port > 65535 {
		return WorkspaceConfig{}, fmt.Errorf("store: workspace config port %d is out of range", config.Port)
	}

	if config.Appearance == "" {
		return WorkspaceConfig{}, fmt.Errorf("store: workspace config appearance must not be empty")
	}

	if config.GraphCanvasEnabledJSON == "" {
		config.GraphCanvasEnabledJSON = "{}"
	}
	if config.JiraJSON == "" {
		config.JiraJSON = "{}"
	}
	if config.AhaJSON == "" {
		config.AhaJSON = "{}"
	}

	if config.UpdatedAt == "" {
		config.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	}

	return config, nil
}

// ReadWorkspaceGraphDirectoryColors returns persisted graph directory colors
// keyed by graph path.
func (s *Store) ReadWorkspaceGraphDirectoryColors() (map[string]string, error) {
	rows, err := s.db.Query(`SELECT graph_path, color FROM workspace_graph_directory_colors ORDER BY graph_path`)
	if err != nil {
		return nil, fmt.Errorf("store: query workspace graph directory colors: %w", err)
	}
	defer rows.Close()

	colors := map[string]string{}
	for rows.Next() {
		var graphPath string
		var color string
		if err := rows.Scan(&graphPath, &color); err != nil {
			return nil, fmt.Errorf("store: scan workspace graph directory color: %w", err)
		}
		colors[graphPath] = color
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: iterate workspace graph directory colors: %w", err)
	}

	return colors, nil
}

// ReplaceWorkspaceGraphDirectoryColors atomically replaces persisted graph
// directory colors.
func (s *Store) ReplaceWorkspaceGraphDirectoryColors(colors map[string]string) error {
	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWriteError(func() error {
		transaction, err := s.db.Begin()
		if err != nil {
			return fmt.Errorf("store: begin workspace graph directory colors write: %w", err)
		}
		defer func() { _ = transaction.Rollback() }()

		if _, err := transaction.Exec(`DELETE FROM workspace_graph_directory_colors`); err != nil {
			return fmt.Errorf("store: clear workspace graph directory colors: %w", err)
		}

		for graphPath, color := range colors {
			trimmedGraphPath := strings.TrimSpace(graphPath)
			trimmedColor := strings.TrimSpace(color)
			if trimmedGraphPath == "" || trimmedColor == "" {
				continue
			}

			if _, err := transaction.Exec(
				`INSERT INTO workspace_graph_directory_colors (graph_path, color, updated_at) VALUES (?, ?, ?)`,
				trimmedGraphPath,
				trimmedColor,
				time.Now().UTC().Format(time.RFC3339Nano),
			); err != nil {
				return fmt.Errorf("store: write workspace graph directory color for %q: %w", trimmedGraphPath, err)
			}
		}

		if err := transaction.Commit(); err != nil {
			return fmt.Errorf("store: commit workspace graph directory colors write: %w", err)
		}

		return nil
	})
}

// GraphLayoutPosition stores a persisted graph node position for one graph.
type GraphLayoutPosition struct {
	GraphPath  string
	DocumentID string
	X          float64
	Y          float64
	Width      *float64
	Height     *float64
	ZIndex     *int
	UpdatedAt  string
}

// GraphLayoutViewport stores a persisted graph canvas viewport for one graph.
type GraphLayoutViewport struct {
	GraphPath string
	X         float64
	Y         float64
	Zoom      float64
	UpdatedAt string
}

// ReadGraphLayoutPositions returns persisted layout rows for one graph path.
func (s *Store) ReadGraphLayoutPositions(graphPath string) ([]GraphLayoutPosition, error) {
	trimmedGraphPath := strings.TrimSpace(graphPath)
	if trimmedGraphPath == "" {
		return nil, fmt.Errorf("store: graph path must not be empty")
	}

	rows, err := s.db.Query(`SELECT graph_path, document_id, x, y, width, height, z_index, updated_at FROM graph_layout_positions WHERE graph_path = ? ORDER BY document_id`, trimmedGraphPath)
	if err != nil {
		return nil, fmt.Errorf("store: query graph layout positions: %w", err)
	}
	defer rows.Close()

	return scanGraphLayoutPositions(rows)
}

// ReadAllGraphLayoutPositions returns every persisted layout row.
func (s *Store) ReadAllGraphLayoutPositions() ([]GraphLayoutPosition, error) {
	rows, err := s.db.Query(`SELECT graph_path, document_id, x, y, width, height, z_index, updated_at FROM graph_layout_positions ORDER BY graph_path, document_id`)
	if err != nil {
		return nil, fmt.Errorf("store: query graph layout positions: %w", err)
	}
	defer rows.Close()

	return scanGraphLayoutPositions(rows)
}

func scanGraphLayoutPositions(rows *sql.Rows) ([]GraphLayoutPosition, error) {
	positions := []GraphLayoutPosition{}
	for rows.Next() {
		var position GraphLayoutPosition
		var width sql.NullFloat64
		var height sql.NullFloat64
		var zIndex sql.NullInt64
		if err := rows.Scan(&position.GraphPath, &position.DocumentID, &position.X, &position.Y, &width, &height, &zIndex, &position.UpdatedAt); err != nil {
			return nil, fmt.Errorf("store: scan graph layout position: %w", err)
		}
		if width.Valid {
			value := width.Float64
			position.Width = &value
		}
		if height.Valid {
			value := height.Float64
			position.Height = &value
		}
		if zIndex.Valid {
			value := int(zIndex.Int64)
			position.ZIndex = &value
		}
		positions = append(positions, position)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: iterate graph layout positions: %w", err)
	}

	return positions, nil
}

// WriteGraphLayoutPositions upserts persisted layout rows in one transaction.
func (s *Store) WriteGraphLayoutPositions(positions []GraphLayoutPosition) error {
	if len(positions) == 0 {
		return nil
	}

	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWriteError(func() error {
		transaction, err := s.db.Begin()
		if err != nil {
			return fmt.Errorf("store: begin graph layout transaction: %w", err)
		}
		defer func() { _ = transaction.Rollback() }()

		for _, position := range positions {
			normalized, err := normalizeGraphLayoutPosition(position)
			if err != nil {
				return err
			}

			if err := insertGraphLayoutPosition(transaction, normalized); err != nil {
				return err
			}
		}

		if err := transaction.Commit(); err != nil {
			return fmt.Errorf("store: commit graph layout transaction: %w", err)
		}

		return nil
	})
}

// ReadGraphLayoutViewport returns a persisted canvas viewport for one graph.
func (s *Store) ReadGraphLayoutViewport(graphPath string) (GraphLayoutViewport, bool, error) {
	trimmedGraphPath := strings.TrimSpace(graphPath)
	if trimmedGraphPath == "" {
		return GraphLayoutViewport{}, false, fmt.Errorf("store: graph path must not be empty")
	}

	var viewport GraphLayoutViewport
	err := s.db.QueryRow(`SELECT graph_path, x, y, zoom, updated_at FROM graph_layout_viewports WHERE graph_path = ?`, trimmedGraphPath).
		Scan(&viewport.GraphPath, &viewport.X, &viewport.Y, &viewport.Zoom, &viewport.UpdatedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return GraphLayoutViewport{}, false, nil
		}

		return GraphLayoutViewport{}, false, fmt.Errorf("store: query graph layout viewport: %w", err)
	}

	return viewport, true, nil
}

// ReadAllGraphLayoutViewports returns every persisted canvas viewport.
func (s *Store) ReadAllGraphLayoutViewports() ([]GraphLayoutViewport, error) {
	rows, err := s.db.Query(`SELECT graph_path, x, y, zoom, updated_at FROM graph_layout_viewports ORDER BY graph_path`)
	if err != nil {
		return nil, fmt.Errorf("store: query graph layout viewports: %w", err)
	}
	defer rows.Close()

	viewports := []GraphLayoutViewport{}
	for rows.Next() {
		var viewport GraphLayoutViewport
		if err := rows.Scan(&viewport.GraphPath, &viewport.X, &viewport.Y, &viewport.Zoom, &viewport.UpdatedAt); err != nil {
			return nil, fmt.Errorf("store: scan graph layout viewport: %w", err)
		}
		viewports = append(viewports, viewport)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: iterate graph layout viewports: %w", err)
	}

	return viewports, nil
}

// WriteGraphLayoutViewport upserts one persisted canvas viewport for a graph.
func (s *Store) WriteGraphLayoutViewport(viewport GraphLayoutViewport) error {
	normalized, err := normalizeGraphLayoutViewport(viewport)
	if err != nil {
		return err
	}

	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWriteError(func() error {
		if _, err := s.db.Exec(
			`INSERT INTO graph_layout_viewports (graph_path, x, y, zoom, updated_at) VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT(graph_path) DO UPDATE SET x = excluded.x, y = excluded.y, zoom = excluded.zoom, updated_at = excluded.updated_at`,
			normalized.GraphPath,
			normalized.X,
			normalized.Y,
			normalized.Zoom,
			normalized.UpdatedAt,
		); err != nil {
			return fmt.Errorf("store: write graph layout viewport for %q: %w", normalized.GraphPath, err)
		}

		return nil
	})
}

func normalizeGraphLayoutPosition(position GraphLayoutPosition) (GraphLayoutPosition, error) {
	position.GraphPath = strings.TrimSpace(position.GraphPath)
	position.DocumentID = strings.TrimSpace(position.DocumentID)
	position.UpdatedAt = strings.TrimSpace(position.UpdatedAt)

	if position.GraphPath == "" {
		return GraphLayoutPosition{}, fmt.Errorf("store: graph path must not be empty")
	}

	if position.DocumentID == "" {
		return GraphLayoutPosition{}, fmt.Errorf("store: document id must not be empty")
	}

	if position.Width != nil && *position.Width <= 0 {
		return GraphLayoutPosition{}, fmt.Errorf("store: layout width must be greater than zero")
	}
	if position.Height != nil && *position.Height <= 0 {
		return GraphLayoutPosition{}, fmt.Errorf("store: layout height must be greater than zero")
	}

	if position.UpdatedAt == "" {
		position.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	}

	return position, nil
}

func normalizeGraphLayoutViewport(viewport GraphLayoutViewport) (GraphLayoutViewport, error) {
	viewport.GraphPath = strings.TrimSpace(viewport.GraphPath)
	viewport.UpdatedAt = strings.TrimSpace(viewport.UpdatedAt)

	if viewport.GraphPath == "" {
		return GraphLayoutViewport{}, fmt.Errorf("store: graph path must not be empty")
	}

	if viewport.Zoom <= 0 {
		return GraphLayoutViewport{}, fmt.Errorf("store: layout zoom must be greater than zero")
	}

	if viewport.UpdatedAt == "" {
		viewport.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	}

	return viewport, nil
}

func insertGraphLayoutPosition(transaction *sql.Tx, position GraphLayoutPosition) error {
	var width any
	if position.Width != nil {
		width = *position.Width
	}

	var height any
	if position.Height != nil {
		height = *position.Height
	}

	var zIndex any
	if position.ZIndex != nil {
		zIndex = *position.ZIndex
	}

	if _, err := transaction.Exec(
		`INSERT INTO graph_layout_positions (graph_path, document_id, x, y, width, height, z_index, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(graph_path, document_id) DO UPDATE SET x = excluded.x, y = excluded.y, width = excluded.width, height = excluded.height, z_index = excluded.z_index, updated_at = excluded.updated_at`,
		position.GraphPath,
		position.DocumentID,
		position.X,
		position.Y,
		width,
		height,
		zIndex,
		position.UpdatedAt,
	); err != nil {
		return fmt.Errorf("store: write graph layout position for %q in %q: %w", position.DocumentID, position.GraphPath, err)
	}

	return nil
}

// GraphCanvasSection stores one manual canvas section for a graph. A section is
// a named group of node ids; its container rectangle is derived from the live
// member positions, so only membership and the title are persisted. SortOrder
// keeps overlapping sections in the order the user created them.
type GraphCanvasSection struct {
	GraphPath string
	SectionID string
	Title     string
	NodeIDs   []string
	SortOrder int
	UpdatedAt string
}

// ReadGraphCanvasSections returns the persisted canvas sections for one graph in
// their stored order.
func (s *Store) ReadGraphCanvasSections(graphPath string) ([]GraphCanvasSection, error) {
	trimmedGraphPath := strings.TrimSpace(graphPath)
	if trimmedGraphPath == "" {
		return nil, fmt.Errorf("store: graph path must not be empty")
	}

	rows, err := s.db.Query(
		`SELECT graph_path, section_id, title, node_ids_json, sort_order, updated_at
		 FROM graph_canvas_sections WHERE graph_path = ? ORDER BY sort_order, section_id`,
		trimmedGraphPath,
	)
	if err != nil {
		return nil, fmt.Errorf("store: query graph canvas sections: %w", err)
	}
	defer rows.Close()

	sections := []GraphCanvasSection{}
	for rows.Next() {
		var section GraphCanvasSection
		var nodeIDsJSON string
		if err := rows.Scan(
			&section.GraphPath,
			&section.SectionID,
			&section.Title,
			&nodeIDsJSON,
			&section.SortOrder,
			&section.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("store: scan graph canvas section: %w", err)
		}

		nodeIDs := []string{}
		if strings.TrimSpace(nodeIDsJSON) != "" {
			if err := json.Unmarshal([]byte(nodeIDsJSON), &nodeIDs); err != nil {
				return nil, fmt.Errorf("store: decode node ids for graph canvas section %q: %w", section.SectionID, err)
			}
		}
		section.NodeIDs = nodeIDs
		sections = append(sections, section)
	}

	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: iterate graph canvas sections: %w", err)
	}

	return sections, nil
}

// ReplaceGraphCanvasSections makes sections the complete persisted set for one
// graph: the write removes sections that are no longer present, then upserts the
// rest inside one transaction.
func (s *Store) ReplaceGraphCanvasSections(graphPath string, sections []GraphCanvasSection) error {
	trimmedGraphPath := strings.TrimSpace(graphPath)
	if trimmedGraphPath == "" {
		return fmt.Errorf("store: graph path must not be empty")
	}

	normalized := make([]GraphCanvasSection, 0, len(sections))
	seen := map[string]struct{}{}
	for index, section := range sections {
		section.GraphPath = trimmedGraphPath
		section.SectionID = strings.TrimSpace(section.SectionID)
		section.Title = strings.TrimSpace(section.Title)
		section.SortOrder = index
		section.UpdatedAt = strings.TrimSpace(section.UpdatedAt)

		if section.SectionID == "" {
			return fmt.Errorf("store: canvas section id must not be empty")
		}
		if _, ok := seen[section.SectionID]; ok {
			return fmt.Errorf("store: duplicate canvas section id %q", section.SectionID)
		}
		seen[section.SectionID] = struct{}{}

		if section.Title == "" {
			return fmt.Errorf("store: canvas section title must not be empty")
		}

		nodeIDs := make([]string, 0, len(section.NodeIDs))
		for _, nodeID := range section.NodeIDs {
			trimmedNodeID := strings.TrimSpace(nodeID)
			if trimmedNodeID == "" || slices.Contains(nodeIDs, trimmedNodeID) {
				continue
			}
			nodeIDs = append(nodeIDs, trimmedNodeID)
		}
		if len(nodeIDs) == 0 {
			return fmt.Errorf("store: canvas section %q must contain at least one node", section.SectionID)
		}
		section.NodeIDs = nodeIDs

		if section.UpdatedAt == "" {
			section.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
		}

		normalized = append(normalized, section)
	}

	lock := writeLockFor(s.path)
	lock.Lock()
	defer lock.Unlock()

	return retryWriteError(func() error {
		transaction, err := s.db.Begin()
		if err != nil {
			return fmt.Errorf("store: begin graph canvas sections transaction: %w", err)
		}
		defer func() { _ = transaction.Rollback() }()

		if _, err := transaction.Exec(`DELETE FROM graph_canvas_sections WHERE graph_path = ?`, trimmedGraphPath); err != nil {
			return fmt.Errorf("store: clear graph canvas sections for %q: %w", trimmedGraphPath, err)
		}

		for _, section := range normalized {
			nodeIDsJSON, err := json.Marshal(section.NodeIDs)
			if err != nil {
				return fmt.Errorf("store: encode node ids for graph canvas section %q: %w", section.SectionID, err)
			}

			if _, err := transaction.Exec(
				`INSERT INTO graph_canvas_sections (graph_path, section_id, title, node_ids_json, sort_order, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
				section.GraphPath,
				section.SectionID,
				section.Title,
				string(nodeIDsJSON),
				section.SortOrder,
				section.UpdatedAt,
			); err != nil {
				return fmt.Errorf("store: write graph canvas section for %q in %q: %w", section.SectionID, section.GraphPath, err)
			}
		}

		if err := transaction.Commit(); err != nil {
			return fmt.Errorf("store: commit graph canvas sections transaction: %w", err)
		}

		return nil
	})
}
