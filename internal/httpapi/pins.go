package httpapi

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/lex/flow/internal/core"
	"github.com/lex/flow/internal/store"
)

// handlePins serves the Pinned page (no documentId) and the editor's pinned
// ids for one document (documentId set).
func (handler *apiHandler) handlePins(writer http.ResponseWriter, request *http.Request) {
	query := request.URL.Query()
	if documentID := strings.TrimSpace(query.Get("documentId")); documentID != "" {
		ids, err := core.PinnedBlockIDs(handler.resolvedRoot().DatabasePath, documentID)
		if err != nil {
			writeError(writer, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(writer, http.StatusOK, map[string]any{"blockIds": ids})
		return
	}

	offset := 0
	limit := 0
	if raw := strings.TrimSpace(query.Get("offset")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 0 {
			writeError(writer, http.StatusBadRequest, "offset must be a non-negative integer")
			return
		}
		offset = parsed
	}
	if raw := strings.TrimSpace(query.Get("limit")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed <= 0 {
			writeError(writer, http.StatusBadRequest, "limit must be a positive integer")
			return
		}
		limit = parsed
	}

	page, err := core.ListPinnedBlocks(handler.resolvedRoot().DatabasePath, offset, limit)
	if err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(writer, http.StatusOK, page)
}

// handlePinBlock pins one block of a document.
func (handler *apiHandler) handlePinBlock(writer http.ResponseWriter, request *http.Request) {
	var payload struct {
		DocumentID string `json:"documentId"`
		BlockID    string `json:"blockId"`
	}
	if err := decodeJSONRequest(request, &payload); err != nil {
		writeError(writer, http.StatusBadRequest, err.Error())
		return
	}
	payload.DocumentID = strings.TrimSpace(payload.DocumentID)
	payload.BlockID = strings.TrimSpace(payload.BlockID)
	if payload.DocumentID == "" || payload.BlockID == "" {
		writeError(writer, http.StatusBadRequest, "documentId and blockId are required")
		return
	}

	err := core.PinBlock(handler.resolvedRoot().DatabasePath, payload.DocumentID, payload.BlockID)
	switch {
	case errors.Is(err, store.ErrNotFound), errors.Is(err, core.ErrPinnedBlockNotFound):
		writeError(writer, http.StatusNotFound, err.Error())
		return
	case err != nil:
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(writer, http.StatusOK, map[string]any{"pinned": true})
}

// handleUnpinBlock removes one pin. An absent pin is a successful no-op so a
// stale Pinned page can always be cleaned up.
func (handler *apiHandler) handleUnpinBlock(writer http.ResponseWriter, request *http.Request) {
	query := request.URL.Query()
	documentID := strings.TrimSpace(query.Get("documentId"))
	blockID := strings.TrimSpace(query.Get("blockId"))
	if documentID == "" || blockID == "" {
		writeError(writer, http.StatusBadRequest, "documentId and blockId are required")
		return
	}

	if err := core.UnpinBlock(handler.resolvedRoot().DatabasePath, documentID, blockID); err != nil {
		writeError(writer, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(writer, http.StatusOK, map[string]any{"pinned": false})
}
