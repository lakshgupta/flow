package store

import (
	"errors"
	"testing"
)

func TestAttachmentRecordsAndListsByDocument(t *testing.T) {
	s, _ := openTestStore(t)

	first, err := s.RecordAttachment(Attachment{
		Path:       "data/content/notes/diagram.png",
		DocumentID: "notes/one",
		Mime:       "image/png",
	})
	if err != nil {
		t.Fatalf("RecordAttachment() error = %v", err)
	}
	if first.CreatedAt.IsZero() {
		t.Fatal("RecordAttachment() did not stamp CreatedAt")
	}

	for _, attachment := range []Attachment{
		{Path: "data/content/notes/photo.jpg", DocumentID: "notes/one", Mime: "image/jpeg"},
		{Path: "data/content/notes/other.pdf", DocumentID: "notes/two", Mime: "application/pdf"},
		{Path: "data/uploads/loose.png", DocumentID: "", Mime: "image/png"},
	} {
		if _, err := s.RecordAttachment(attachment); err != nil {
			t.Fatalf("RecordAttachment(%s) error = %v", attachment.Path, err)
		}
	}

	attachments, err := s.ListAttachments("notes/one")
	if err != nil {
		t.Fatalf("ListAttachments() error = %v", err)
	}
	if len(attachments) != 2 {
		t.Fatalf("attachments for notes/one = %d, want 2", len(attachments))
	}

	loose, err := s.ListAttachments("")
	if err != nil {
		t.Fatalf("ListAttachments(\"\") error = %v", err)
	}
	if len(loose) != 1 || loose[0].Path != "data/uploads/loose.png" {
		t.Fatalf("unassociated attachments = %#v, want the data/uploads row", loose)
	}

	all, err := s.ListAllAttachments()
	if err != nil {
		t.Fatalf("ListAllAttachments() error = %v", err)
	}
	if len(all) != 4 {
		t.Fatalf("all attachments = %d, want 4", len(all))
	}

	// Recording an existing path again reassigns the owner without resetting
	// when it was first recorded.
	updated, err := s.RecordAttachment(Attachment{
		Path:       "data/content/notes/diagram.png",
		DocumentID: "notes/two",
		Mime:       "image/png",
	})
	if err != nil {
		t.Fatalf("RecordAttachment(reassign) error = %v", err)
	}
	if !updated.CreatedAt.Equal(first.CreatedAt) {
		t.Fatalf("CreatedAt changed on re-record: %v -> %v", first.CreatedAt, updated.CreatedAt)
	}
	reassigned, err := s.GetAttachment("data/content/notes/diagram.png")
	if err != nil {
		t.Fatalf("GetAttachment() error = %v", err)
	}
	if reassigned.DocumentID != "notes/two" {
		t.Fatalf("DocumentID = %q, want notes/two", reassigned.DocumentID)
	}
	if !reassigned.CreatedAt.Equal(first.CreatedAt) {
		t.Fatalf("stored CreatedAt = %v, want %v", reassigned.CreatedAt, first.CreatedAt)
	}
}

func TestAttachmentRepathAndDeleteCascade(t *testing.T) {
	s, _ := openTestStore(t)

	if _, err := s.RecordAttachment(Attachment{Path: "data/content/notes/a.png", DocumentID: "notes/one", Mime: "image/png"}); err != nil {
		t.Fatalf("RecordAttachment(a.png) error = %v", err)
	}
	if _, err := s.RecordAttachment(Attachment{Path: "data/uploads/b.png", Mime: "image/png"}); err != nil {
		t.Fatalf("RecordAttachment(b.png) error = %v", err)
	}

	// A repath moves the row and leaves the old path empty; an untracked path is
	// simply ignored.
	if err := s.RepathAttachments(map[string]string{
		"data/content/notes/a.png": "data/content/moved/a.png",
		"data/content/never.png":   "data/content/moved/never.png",
	}); err != nil {
		t.Fatalf("RepathAttachments() error = %v", err)
	}

	if _, err := s.GetAttachment("data/content/notes/a.png"); !errors.Is(err, ErrAttachmentNotFound) {
		t.Fatalf("GetAttachment(old) error = %v, want ErrAttachmentNotFound", err)
	}
	moved, err := s.GetAttachment("data/content/moved/a.png")
	if err != nil {
		t.Fatalf("GetAttachment(moved) error = %v", err)
	}
	if moved.DocumentID != "notes/one" {
		t.Fatalf("moved DocumentID = %q, want notes/one", moved.DocumentID)
	}
	if _, err := s.GetAttachment("data/content/moved/never.png"); !errors.Is(err, ErrAttachmentNotFound) {
		t.Fatalf("GetAttachment(untracked) error = %v, want no row", err)
	}

	// Deleting the document drops its attachment rows with it.
	if _, err := s.CreateDocument(newNote("notes/one", "notes")); err != nil {
		t.Fatalf("CreateDocument() error = %v", err)
	}
	if err := s.DeleteDocument("notes/one"); err != nil {
		t.Fatalf("DeleteDocument() error = %v", err)
	}

	remaining, err := s.ListAllAttachments()
	if err != nil {
		t.Fatalf("ListAllAttachments() error = %v", err)
	}
	if len(remaining) != 1 || remaining[0].Path != "data/uploads/b.png" {
		t.Fatalf("attachments after delete = %#v, want only the unassociated upload", remaining)
	}
}
