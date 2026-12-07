import { useEffect, useState } from "react";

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

  useEffect(() => {
    if (open) {
      setTitle("");
      setBody("");
    }
  }, [open]);

  const hasContent = title.trim() !== "" || body.trim() !== "";

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasContent || pending) return;
    onSubmit(title, body);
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

        <form className="quick-capture-form" onSubmit={handleSubmit}>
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
            <Label htmlFor="quick-capture-body">Note</Label>
            <textarea
              id="quick-capture-body"
              className="quick-capture-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder="Write the thought…"
              rows={5}
              disabled={pending}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
            />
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
