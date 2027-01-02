import { memo, type ReactNode } from "react";
import { AlertTriangle, FileText, FolderTree, ShieldAlert, Trash2 } from "lucide-react";

import { formatDocumentType } from "../lib/docUtils";
import type { GraphCreateType } from "../types";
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

type DeleteDocumentDialogActions = {
  setOpen: (open: boolean) => void;
  cancel: () => void;
  confirm: () => void;
  confirmForce: () => void;
};

export type DeleteDocumentDialogProps = {
  open: boolean;
  target: { title: string } | null;
  savingDocument: boolean;
  deletingDocument: boolean;
  error: string;
  actions: DeleteDocumentDialogActions;
};

function ConfirmDialogHeader({
  icon,
  title,
  description,
}: {
  icon: ReactNode;
  title: string;
  description: ReactNode;
}) {
  return (
    <DialogHeader className="gap-3">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-destructive/10 text-destructive ring-1 ring-destructive/20">
          {icon}
        </span>
        <div className="flex min-w-0 flex-col gap-1.5">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </div>
      </div>
    </DialogHeader>
  );
}

function ConfirmDialogWarning({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive">
      <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

function DeleteDocumentDialogComponent({
  open,
  target,
  savingDocument,
  deletingDocument,
  error,
  actions,
}: DeleteDocumentDialogProps) {
  return (
    <Dialog open={open} onOpenChange={actions.setOpen}>
      <DialogContent>
        <ConfirmDialogHeader
          icon={<FileText className="size-5" aria-hidden="true" />}
          title="Delete document?"
          description={target === null
            ? "This removes the selected document from the workspace."
            : `This removes ${target.title} from the workspace.`}
        />
        <ConfirmDialogWarning>This action cannot be undone.</ConfirmDialogWarning>
        {error !== "" ? (
          <div className="shell-dialog-error-block">
            <p className="status-line status-line-error">{error}</p>
            <p className="status-line">
              Force delete strips the dangling [[...]] references from the
              referencing documents and deletes the node anyway.
            </p>
          </div>
        ) : null}
        <div className="shell-dialog-actions">
          <Button onClick={actions.cancel} type="button" variant="secondary">
            Cancel
          </Button>
          {error !== "" ? (
            <Button
              disabled={savingDocument || deletingDocument || target === null}
              onClick={actions.confirmForce}
              type="button"
              variant="secondary"
            >
              <ShieldAlert className="size-4" aria-hidden="true" />
              {deletingDocument ? "Deleting..." : "Force delete & strip references"}
            </Button>
          ) : null}
          <Button
            disabled={savingDocument || deletingDocument || target === null}
            onClick={actions.confirm}
            type="button"
            variant="destructive"
          >
            <Trash2 className="size-4" aria-hidden="true" />
            {deletingDocument ? "Deleting..." : "Delete document"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type DeleteGraphDialogActions = {
  setOpen: (open: boolean) => void;
  cancel: () => void;
  confirm: () => void;
};

export type DeleteGraphDialogProps = {
  open: boolean;
  graphPath: string | null;
  deleting: boolean;
  error: string;
  actions: DeleteGraphDialogActions;
};

function DeleteGraphDialogComponent({
  open,
  graphPath,
  deleting,
  error,
  actions,
}: DeleteGraphDialogProps) {
  const isSubgraph = (graphPath ?? "").includes("/");
  const label = isSubgraph ? "subgraph" : "graph";
  return (
    <Dialog open={open} onOpenChange={actions.setOpen}>
      <DialogContent>
        <ConfirmDialogHeader
          icon={<FolderTree className="size-5" aria-hidden="true" />}
          title={isSubgraph ? "Delete subgraph?" : "Delete graph?"}
          description={graphPath === null
            ? `This removes the selected ${label} and every document in it.`
            : `This removes the ${label} "${graphPath}" and every document in it, including nested subgraphs.`}
        />
        <ConfirmDialogWarning>This action cannot be undone.</ConfirmDialogWarning>
        {error !== "" ? (
          <div className="shell-dialog-error-block">
            <p className="status-line status-line-error">{error}</p>
          </div>
        ) : null}
        <div className="shell-dialog-actions">
          <Button onClick={actions.cancel} type="button" variant="secondary">
            Cancel
          </Button>
          <Button
            disabled={deleting || graphPath === null}
            onClick={actions.confirm}
            type="button"
            variant="destructive"
          >
            <Trash2 className="size-4" aria-hidden="true" />
            {deleting ? "Deleting..." : isSubgraph ? "Delete subgraph" : "Delete graph"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type CreateNodeDialogActions = {
  setOpen: (open: boolean) => void;
  setFileName: (value: string) => void;
  cancel: () => void;
  confirm: () => void;
};

export type CreateNodeDialogProps = {
  dialog: { type: GraphCreateType } | null;
  fileName: string;
  fileNameError: string;
  pending: boolean;
  actions: CreateNodeDialogActions;
};

function CreateNodeDialogComponent({
  dialog,
  fileName,
  fileNameError,
  pending,
  actions,
}: CreateNodeDialogProps) {
  return (
    <Dialog open={dialog !== null} onOpenChange={actions.setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New {dialog ? formatDocumentType(dialog.type) : ""}</DialogTitle>
          <DialogDescription>
            Choose a file name for the new document. Use letters, numbers, hyphens, underscores, dots, and slashes.
          </DialogDescription>
        </DialogHeader>
        <div className="shell-dialog-actions" style={{ flexDirection: "column", alignItems: "stretch", gap: "0.5rem" }}>
          <Label htmlFor="create-node-filename">File name</Label>
          <Input
            id="create-node-filename"
            value={fileName}
            onChange={(event) => actions.setFileName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                actions.confirm();
              }
            }}
            placeholder="my-task"
            autoFocus
          />
          {fileNameError !== "" ? <p className="status-line status-line-error">{fileNameError}</p> : null}
          <div className="shell-dialog-actions">
            <Button onClick={actions.cancel} type="button" variant="secondary">
              Cancel
            </Button>
            <Button onClick={actions.confirm} type="button" disabled={pending}>
              {pending ? "Creating..." : "Create"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type RenameDialogActions = {
  setOpen: (open: boolean) => void;
  setValue: (value: string) => void;
  cancel: () => void;
  confirm: () => void;
};

export type RenameDialogProps = {
  dialog: { kind: "graph"; graphPath: string } | { kind: "node"; fileName: string } | null;
  value: string;
  error: string;
  pending: boolean;
  actions: RenameDialogActions;
};

function RenameDialogComponent({
  dialog,
  value,
  error,
  pending,
  actions,
}: RenameDialogProps) {
  return (
    <Dialog open={dialog !== null} onOpenChange={actions.setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{dialog?.kind === "graph" ? "Rename graph" : "Rename node"}</DialogTitle>
          <DialogDescription>
            {dialog?.kind === "graph"
              ? "Choose the new graph path for this content tree entry."
              : "Choose the new file name for this node. The .md extension is optional."}
          </DialogDescription>
        </DialogHeader>
        <div className="shell-dialog-actions" style={{ flexDirection: "column", alignItems: "stretch", gap: "0.5rem" }}>
          <Label htmlFor="rename-input">{dialog?.kind === "graph" ? "Graph path" : "File name"}</Label>
          <Input
            id="rename-input"
            value={value}
            onChange={(event) => actions.setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                actions.confirm();
              }
            }}
            placeholder={dialog?.kind === "graph" ? "projects/backend" : "my-task"}
            autoFocus
          />
          {error !== "" ? <p className="status-line status-line-error">{error}</p> : null}
          <div className="shell-dialog-actions">
            <Button onClick={actions.cancel} type="button" variant="secondary">
              Cancel
            </Button>
            <Button onClick={actions.confirm} type="button" disabled={pending}>
              {pending ? "Renaming..." : "Rename"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export const DeleteDocumentDialog = memo(DeleteDocumentDialogComponent);
export const DeleteGraphDialog = memo(DeleteGraphDialogComponent);
export const CreateNodeDialog = memo(CreateNodeDialogComponent);
export const RenameDialog = memo(RenameDialogComponent);