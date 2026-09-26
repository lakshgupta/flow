package store

import (
	"bytes"
	"errors"
	"path/filepath"
	"testing"
)

// attachmentsColumnSignature returns name:type:nullable:pk for every column of
// attachments, so a fresh database and a migrated one can be compared field by
// field rather than just by column presence.
func attachmentsColumnSignature(t *testing.T, s *Store) []string {
	t.Helper()

	rows, err := s.DB().Query(`PRAGMA table_info(attachments)`)
	if err != nil {
		t.Fatalf("PRAGMA table_info error = %v", err)
	}
	defer rows.Close()

	signature := make([]string, 0, 6)
	for rows.Next() {
		var (
			index        int
			name         string
			columnType   string
			notNull      int
			defaultValue interface{}
			primaryKey   int
		)
		if err := rows.Scan(&index, &name, &columnType, &notNull, &defaultValue, &primaryKey); err != nil {
			t.Fatalf("scan table_info error = %v", err)
		}
		nullable := "null"
		if notNull == 1 {
			nullable = "notnull"
		}
		signature = append(signature, name+":"+columnType+":"+nullable)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate table_info error = %v", err)
	}
	return signature
}

// TestFreshAndMigratedAttachmentSchemasMatch is the v6 acceptance test: a
// database created whole and one upgraded through migrateToVersion6 must end up
// with byte-identical attachments tables, so the migration path cannot drift
// from the initial schema.
func TestFreshAndMigratedAttachmentSchemasMatch(t *testing.T) {
	fresh, _ := openTestStore(t)
	freshSignature := attachmentsColumnSignature(t, fresh)
	if err := fresh.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	// Build a genuine v5 database: current schema, then rewind attachments to
	// its pre-v6 shape and record exactly version 5, so Open() must run the
	// migration rather than build a fresh schema.
	path := filepath.Join(t.TempDir(), "flow.db")
	migrated, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if _, err := migrated.DB().Exec(`
		DROP TABLE attachments;
		CREATE TABLE attachments (
			path TEXT PRIMARY KEY,
			document_id TEXT NOT NULL,
			mime TEXT NOT NULL,
			created_at TEXT NOT NULL
		);
		CREATE INDEX attachments_document_idx ON attachments(document_id);
		INSERT INTO attachments (path, document_id, mime, created_at)
		VALUES ('data/uploads/legacy.png', 'notes/legacy', 'image/png', '2026-01-01T00:00:00Z');
		DELETE FROM schema_migrations;
		INSERT INTO schema_migrations (version, applied_at) VALUES (5, '2026-01-01T00:00:00Z');
	`); err != nil {
		t.Fatalf("rewind to v5: %v", err)
	}
	if err := migrated.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	upgraded, err := Open(path)
	if err != nil {
		t.Fatalf("Open() after rewind error = %v", err)
	}
	defer func() { _ = upgraded.Close() }()

	upgradedSignature := attachmentsColumnSignature(t, upgraded)
	if len(upgradedSignature) != len(freshSignature) {
		t.Fatalf("schema mismatch:\n fresh:    %v\n upgraded: %v", freshSignature, upgradedSignature)
	}
	for index := range freshSignature {
		if upgradedSignature[index] != freshSignature[index] {
			t.Fatalf("column %d differs: fresh %q vs upgraded %q", index, freshSignature[index], upgradedSignature[index])
		}
	}

	// The pre-v6 row survived with its bytes still NULL: legacy rows keep
	// serving from disk rather than being treated as empty files.
	stored, err := upgraded.GetAttachment("data/uploads/legacy.png")
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if stored.Content != nil {
		t.Fatalf("legacy Content = %v, want nil (file still on disk)", stored.Content)
	}
	if stored.Size != 0 {
		t.Fatalf("legacy Size = %d, want 0", stored.Size)
	}
	if stored.DocumentID != "notes/legacy" {
		t.Fatalf("legacy DocumentID = %q, want notes/legacy", stored.DocumentID)
	}

	// schema_migrations records v6 as its own row, not only the final target.
	var recorded int
	if err := upgraded.DB().QueryRow(`SELECT COUNT(*) FROM schema_migrations WHERE version = 6`).Scan(&recorded); err != nil {
		t.Fatalf("count v6 rows: %v", err)
	}
	if recorded != 1 {
		t.Fatalf("v6 recorded %d time(s), want 1", recorded)
	}
}

// TestAttachmentByteRoundTrip covers the core of v6: RecordAttachment stores
// the bytes and GetAttachment returns them unchanged, including for empty and
// binary (non-UTF-8) payloads.
func TestAttachmentByteRoundTrip(t *testing.T) {
	s, _ := openTestStore(t)

	cases := []struct {
		name    string
		path    string
		content []byte
	}{
		{name: "text", path: "data/uploads/note.txt", content: []byte("hello asset\n")},
		{name: "binary", path: "data/uploads/blob.bin", content: []byte{0x00, 0xff, 0xfe, 0x10, 0x00, 0x7f}},
		{name: "empty", path: "data/uploads/zero.bin", content: []byte{}},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if _, err := s.RecordAttachment(Attachment{
				Path:       testCase.path,
				DocumentID: "notes/owner",
				Mime:       "application/octet-stream",
				Content:    testCase.content,
			}); err != nil {
				t.Fatalf("RecordAttachment() error = %v", err)
			}

			stored, err := s.GetAttachment(testCase.path)
			if err != nil {
				t.Fatalf("GetAttachment() error = %v", err)
			}
			if !bytes.Equal(stored.Content, testCase.content) {
				t.Fatalf("Content = %v, want %v", stored.Content, testCase.content)
			}
			if stored.Size != int64(len(testCase.content)) {
				t.Fatalf("Size = %d, want %d", stored.Size, len(testCase.content))
			}
		})
	}

	// Size is derived when the caller omits it.
	derived, err := s.GetAttachment("data/uploads/note.txt")
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if derived.Size != int64(len("hello asset\n")) {
		t.Fatalf("derived Size = %d, want %d", derived.Size, len("hello asset\n"))
	}
}

// TestRecordAttachmentNilContentPreservesBytes pins the re-record semantics: a
// metadata-only record (no bytes supplied) must not erase an asset that is
// already inlined, because callers repath and reassign owners without holding
// the file.
func TestRecordAttachmentNilContentPreservesBytes(t *testing.T) {
	s, _ := openTestStore(t)

	original := []byte("inlined bytes")
	if _, err := s.RecordAttachment(Attachment{
		Path:       "data/content/notes/pic.png",
		DocumentID: "notes/one",
		Mime:       "image/png",
		Content:    original,
	}); err != nil {
		t.Fatalf("RecordAttachment() error = %v", err)
	}

	// Reassign the owner without passing bytes.
	updated, err := s.RecordAttachment(Attachment{
		Path:       "data/content/notes/pic.png",
		DocumentID: "notes/two",
		Mime:       "image/png",
	})
	if err != nil {
		t.Fatalf("RecordAttachment(reassign) error = %v", err)
	}
	if !bytes.Equal(updated.Content, original) {
		t.Fatalf("Content after re-record = %v, want the original %v", updated.Content, original)
	}
	if updated.Size != int64(len(original)) {
		t.Fatalf("Size after re-record = %d, want %d", updated.Size, len(original))
	}

	// Supplying new bytes does replace them.
	replacement := []byte("re-uploaded")
	if _, err := s.RecordAttachment(Attachment{
		Path:       "data/content/notes/pic.png",
		DocumentID: "notes/two",
		Mime:       "image/png",
		Content:    replacement,
	}); err != nil {
		t.Fatalf("RecordAttachment(replace) error = %v", err)
	}
	stored, err := s.GetAttachment("data/content/notes/pic.png")
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if !bytes.Equal(stored.Content, replacement) {
		t.Fatalf("Content after replacement = %v, want %v", stored.Content, replacement)
	}
}

// TestRepathAttachmentsCarriesBytes covers the byte-drop hazard: renaming a
// document moves the images stored beside it, and the inlined bytes must travel
// with the row instead of being left behind on the old path.
func TestRepathAttachmentsCarriesBytes(t *testing.T) {
	s, _ := openTestStore(t)

	content := []byte{0x89, 0x50, 0x4e, 0x47, 0x00, 0x01}
	if _, err := s.RecordAttachment(Attachment{
		Path:       "data/content/old-name/pic.png",
		DocumentID: "old-name",
		Mime:       "image/png",
		Content:    content,
	}); err != nil {
		t.Fatalf("RecordAttachment() error = %v", err)
	}

	if err := s.RepathAttachments(map[string]string{
		"data/content/old-name/pic.png": "data/content/new-name/pic.png",
	}); err != nil {
		t.Fatalf("RepathAttachments() error = %v", err)
	}

	moved, err := s.GetAttachment("data/content/new-name/pic.png")
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if !bytes.Equal(moved.Content, content) {
		t.Fatalf("moved Content = %v, want the original bytes %v", moved.Content, content)
	}
	if moved.Size != int64(len(content)) {
		t.Fatalf("moved Size = %d, want %d", moved.Size, len(content))
	}
	if _, err := s.GetAttachment("data/content/old-name/pic.png"); !errors.Is(err, ErrAttachmentNotFound) {
		t.Fatalf("old path GetAttachment() error = %v, want ErrAttachmentNotFound", err)
	}
}

// TestListAttachmentsOmitsContent pins the metadata-only listing contract: list
// queries must not pull blobs, so a delete cascade or graph rename over a large
// workspace cannot balloon memory. Size is still reported.
func TestListAttachmentsOmitsContent(t *testing.T) {
	s, _ := openTestStore(t)

	if _, err := s.RecordAttachment(Attachment{
		Path:       "data/uploads/pic.png",
		DocumentID: "notes/one",
		Mime:       "image/png",
		Content:    []byte("some bytes"),
	}); err != nil {
		t.Fatalf("RecordAttachment() error = %v", err)
	}

	listed, err := s.ListAttachments("notes/one")
	if err != nil {
		t.Fatalf("ListAttachments() error = %v", err)
	}
	if len(listed) != 1 {
		t.Fatalf("ListAttachments() = %d rows, want 1", len(listed))
	}
	if listed[0].Content != nil {
		t.Fatalf("listed Content = %v, want nil (listings are metadata-only)", listed[0].Content)
	}
	if listed[0].Size != int64(len("some bytes")) {
		t.Fatalf("listed Size = %d, want %d", listed[0].Size, len("some bytes"))
	}

	all, err := s.ListAllAttachments()
	if err != nil {
		t.Fatalf("ListAllAttachments() error = %v", err)
	}
	if len(all) != 1 || all[0].Content != nil {
		t.Fatalf("ListAllAttachments() = %#v, want one metadata-only row", all)
	}

	// The bytes are still reachable through the explicit getter.
	full, err := s.GetAttachment("data/uploads/pic.png")
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if full.Content == nil {
		t.Fatal("GetAttachment() dropped the bytes")
	}
}
