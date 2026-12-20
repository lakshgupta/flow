import { useEffect, useRef, useState } from "react";

import { RichTextEditor, type RichTextEditorHandle } from "./editor/RichTextEditor";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

type QuickCaptureDialogProps = {
  open: boolean;
  pending: boolean;
  error: string;
  onOpenChange: (open: boolean) => void;
  onSubmit: (title: string, body: string) => void;
};

export function QuickCaptureDialog({
  open,
  pending,
  error,
  onOpenChange,
  onSubmit,
}: QuickCaptureDialogProps) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const editorRef = useRef<RichTextEditorHandle | null>(null);

  useEffect(() => {
    if (open) {
      setTitle("");
      setBody("");
    }
  }, [open]);

  const hasContent = title.trim() !== "" || body.trim() !== "";

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasContent || pending) return;
    // The editor emits changes on a short timer; flush the live content so a
    // fast type-then-save never drops the last words.
    let latestBody = body;
    const editor = editorRef.current;
    if (editor !== null) {
      try {
        latestBody = typeof editor.flush === "function"
          ? (await editor.flush()).markdown
          : editor.getMarkdown();
      } catch {
        latestBody = editor.getMarkdown();
      }
    }
    if (title.trim() === "" && latestBody.trim() === "") return;
    onSubmit(title, latestBody);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="quick-capture-dialog">
        <DialogHeader>
          <DialogTitle>Quick capture</DialogTitle>
          <DialogDescription>
            Save a thought to the Inbox now. Filing it into a graph can wait.
          </DialogDescription>
        </DialogHeader>

        <form
          className="quick-capture-form"
          onSubmit={handleSubmit}
          onKeyDownCapture={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.requestSubmit();
            }
          }}
        >
          <div className="quick-capture-field">
            <Label htmlFor="quick-capture-title">Title</Label>
            <Input
              id="quick-capture-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Optional — the first line becomes the title"
              autoFocus
              disabled={pending}
            />
          </div>

          <div className="quick-capture-field">
            <Label>Note</Label>
            <div
              className={`quick-capture-editor${pending ? " quick-capture-editor-pending" : ""}`}
              aria-busy={pending}
            >
              <RichTextEditor
                ref={editorRef}
                ariaLabel="Quick capture note"
                className="quick-capture-editor-shell"
                value={body}
                onChange={(markdown) => setBody(markdown)}
              />
            </div>
          </div>

          {error !== "" ? (
            <p className="status-line status-line-error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="quick-capture-footer">
            <span className="quick-capture-hint">
              <kbd>Ctrl/Cmd + Enter</kbd> to save
            </span>
            <div className="shell-dialog-actions">
              <Button
                type="button"
                variant="secondary"
                onClick={() => onOpenChange(false)}
                disabled={pending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!hasContent || pending}>
                {pending ? "Saving…" : "Save to Inbox"}
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
