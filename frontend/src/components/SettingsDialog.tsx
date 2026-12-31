import {
  ChevronDown,
  CircleHelp,
  FolderTree,
  Info,
  Keyboard,
  Monitor,
  Moon,
  Palette,
  PaintbrushVertical,
  SlidersHorizontal,
  Sun,
  Trash2,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import { memo, useEffect, useState, type ReactNode } from "react";

import { HelpSettingsPanel } from "./HelpSettingsPanel";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group";

import type { WorkspaceResponse } from "../types";

export type SettingsTab = "general" | "workspaces" | "about" | "theme" | "keyboard" | "help" | "stop";

type SettingsDialogActions = {
  setOpen: (open: boolean) => void;
  setTab: (tab: SettingsTab) => void;
  rebuildIndex: () => void;
  downloadWorkspaceData: () => void;
  deregisterWorkspace: (workspacePath: string) => void;
  deregisterWorkspaces?: (workspacePaths: string[]) => void;
  changeAppearance: (appearance: "light" | "dark" | "solarized-dark" | "system") => void;
  stopGUI: () => void;
};

export type SettingsDialogProps = {
  open: boolean;
  settingsTab: SettingsTab;
  workspace: WorkspaceResponse | null;
  trackedLocalWorkspaces: Array<{ scope: string; workspacePath: string }>;
  switchingWorkspace: boolean;
  rebuildingIndex: boolean;
  stoppingGUI: boolean;
  appearance: "light" | "dark" | "solarized-dark" | "system";
  actions: SettingsDialogActions;
};

type ShortcutEntry = {
  keys: string;
  action: string;
};

type ShortcutGroup = {
  title: string;
  shortcuts: ShortcutEntry[];
};

type SettingsTabMeta = {
  value: SettingsTab;
  label: string;
  description: string;
  icon: LucideIcon;
  group: "Workspace" | "Interface" | "Flow";
};

/**
 * One definition per pane drives both the navigation and the pane header, so a
 * label can never drift from the heading it opens and no pane repeats the name
 * in a second breadcrumb.
 */
const SETTINGS_TABS: SettingsTabMeta[] = [
  {
    value: "general",
    label: "General",
    description: "Details for the workspace you have open, plus the maintenance actions that rebuild it.",
    icon: SlidersHorizontal,
    group: "Workspace",
  },
  {
    value: "workspaces",
    label: "Workspaces",
    description: "Local workspaces Flow remembers. De-registering one never deletes its files.",
    icon: FolderTree,
    group: "Workspace",
  },
  {
    value: "theme",
    label: "Appearance",
    description: "Pick the theme you write in. System follows your operating system.",
    icon: PaintbrushVertical,
    group: "Interface",
  },
  {
    value: "keyboard",
    label: "Keyboard",
    description: "Every shortcut available in the editor, the canvas, and search.",
    icon: Keyboard,
    group: "Interface",
  },
  {
    value: "help",
    label: "Help",
    description: "How every Flow feature works, with diagrams and a topic index.",
    icon: CircleHelp,
    group: "Flow",
  },
  {
    value: "stop",
    label: "Advanced",
    description: "Runtime controls for the loopback server that serves this window.",
    icon: TriangleAlert,
    group: "Flow",
  },
  {
    value: "about",
    label: "About",
    description: "The build you are running, its license, and its copyright.",
    icon: Info,
    group: "Flow",
  },
];

const SETTINGS_GROUPS: SettingsTabMeta["group"][] = ["Workspace", "Interface", "Flow"];

const APPEARANCE_OPTIONS: Array<{
  value: "light" | "dark" | "solarized-dark" | "system";
  label: string;
  description: string;
  icon: LucideIcon;
}> = [
  { value: "light", label: "Light", description: "GitHub light: white canvas with blue accent.", icon: Sun },
  { value: "dark", label: "Dark", description: "GitHub dark: near-black canvas with blue accent.", icon: Moon },
  { value: "solarized-dark", label: "Solarized Dark", description: "Deep teal and navy from the VS Code theme.", icon: Palette },
  { value: "system", label: "System", description: "Match your operating system.", icon: Monitor },
];

const KEYBOARD_SHORTCUTS: ShortcutGroup[] = [
  {
    title: "General",
    shortcuts: [
      { keys: "Ctrl/Cmd + \\", action: "Toggle the left sidebar" },
      { keys: "Ctrl/Cmd + Shift + \\", action: "Return from the index to the content tree" },
      { keys: "Ctrl/Cmd + K", action: "Open the command palette" },
      { keys: "Ctrl/Cmd + O", action: "Open the quick switcher" },
      { keys: "Ctrl/Cmd + Shift + N", action: "Quick capture a note to the Inbox" },
      { keys: "Alt + ← / Alt + →", action: "Switch between open threads" },
      { keys: "Alt + Shift + F", action: "Fix all edge violations in the current graph" },
      { keys: "Ctrl/Cmd + click", action: "Add a node to the selection (multi-select)" },
    ],
  },
  {
    title: "Canvas",
    shortcuts: [
      { keys: "Ctrl/Cmd + scroll (pinch)", action: "Zoom the canvas in and out" },
      { keys: "↑ / ↓", action: "Navigate node search results" },
      { keys: "Shift + Enter", action: "Jump to the previous search match" },
      { keys: "Enter", action: "Jump to the next search match" },
    ],
  },
  {
    title: "Presentation mode (graph canvas)",
    shortcuts: [
      { keys: "P", action: "Enter presentation mode from the graph canvas" },
      { keys: "→", action: "Drill into the highlighted connected node" },
      { keys: "←", action: "Step back to the previous node" },
      { keys: "↓", action: "Move to the next connected node (canvas order, topmost first)" },
      { keys: "↑", action: "Move to the previous connected node" },
      { keys: "Enter", action: "Open the current slide in the editor" },
      { keys: "Esc", action: "Exit presentation mode" },
    ],
  },
  {
    title: "Search",
    shortcuts: [
      { keys: "Ctrl/Cmd + F", action: "Find in current document, thread, or Home (local)" },
      { keys: "Ctrl/Cmd + Shift + F", action: "Search across workspace (global right panel)" },
      { keys: "Enter", action: "Next match in local find" },
      { keys: "Shift + Enter", action: "Previous match in local find" },
      { keys: "Esc", action: "Close local find bar" },
    ],
  },
  {
    title: "Text formatting",
    shortcuts: [
      { keys: "Ctrl/Cmd + B", action: "Bold" },
      { keys: "Ctrl/Cmd + I", action: "Italic" },
      { keys: "Ctrl/Cmd + Shift + S", action: "Strikethrough" },
      { keys: "Ctrl/Cmd + E", action: "Inline code" },
      { keys: "Ctrl/Cmd + K", action: "Link" },
      { keys: "Ctrl/Cmd + Alt + 1 / 2 / 3", action: "Heading 1 / 2 / 3" },
      { keys: "Ctrl/Cmd + Alt + 0", action: "Set paragraph text" },
      { keys: "Ctrl/Cmd + Shift + 7", action: "Ordered list" },
      { keys: "Ctrl/Cmd + Shift + 8", action: "Bullet list" },
      { keys: "Ctrl/Cmd + Shift + 9", action: "Task list" },
      { keys: "Ctrl/Cmd + Shift + B", action: "Blockquote (also Ctrl/Cmd + Shift + Q)" },
      { keys: "Ctrl/Cmd + Alt + C", action: "Code block (also Ctrl/Cmd + Shift + K)" },
      { keys: "Shift + Enter", action: "Line break inside a block" },
      { keys: "Tab / Shift + Tab in a code block", action: "Indent / outdent the code line or the selected lines" },
      { keys: "Ctrl/Cmd + Z", action: "Undo (up to 10 changes in the editor)" },
      { keys: "Ctrl/Cmd + Shift + Z (or Ctrl/Cmd + Y)", action: "Redo" },
      { keys: "Ctrl/Cmd + click on link", action: "Open the link in the browser" },
    ],
  },
  {
    title: "Lists",
    shortcuts: [
      { keys: "Tab / Shift + Tab", action: "Indent / outdent the item (carries its nested items)" },
      { keys: "Enter", action: "New item with the same marker and depth" },
      { keys: "Shift + Enter", action: "Line break inside the item" },
      { keys: "Backspace at the start", action: "Outdent, merge with the item above, or leave the list" },
    ],
  },
  {
    title: "Markdown shortcuts (type at the start of a line, then Space)",
    shortcuts: [
      { keys: "# / ## / ###", action: "Heading 1 / 2 / 3" },
      { keys: "- or *", action: "Bullet list" },
      { keys: "1.", action: "Ordered list" },
      { keys: "[] or [ ]", action: "Task list" },
      { keys: ">>", action: "Toggle list" },
      { keys: ">", action: "Quote" },
      { keys: "---", action: "Horizontal divider" },
      { keys: "```", action: "Code block" },
      { keys: "/code", action: "Insert a code block (slash menu)" },
      { keys: "/math", action: "Insert a math (KaTeX) block (slash menu)" },
      { keys: "/mermaid", action: "Insert a Mermaid diagram (slash menu)" },
      { keys: "/attachment", action: "Attach a file (slash menu)" },
      { keys: "/pdf", action: "Embed a PDF reader (slash menu)" },
      { keys: "/command", action: "Embed a command node's Taskfile tasks (slash menu)" },
      { keys: "/date", action: "Insert today's date (slash menu)" },
      { keys: "/datetime", action: "Insert today's date and time (slash menu)" },
      { keys: "/pick", action: "Pick a date and time from the calendar to insert (slash menu)" },
    ],
  },
  {
    title: "Tables",
    shortcuts: [
      { keys: "Tab / Shift + Tab", action: "Indent / outdent the table block" },
      { keys: "Arrow keys", action: "Move between cells" },
      { keys: "Ctrl/Cmd + A", action: "Select the whole table" },
      { keys: "Backspace / Delete at the table edge", action: "Delete the whole table" },
    ],
  },
  {
    title: "Images & diagrams",
    shortcuts: [
      { keys: "Tab / Shift + Tab", action: "Indent / outdent the block (table, image, diagram, …; list items indent the list instead)" },
      { keys: "Block settings → Indent / Outdent", action: "Same, from the drag-handle menu" },
      { keys: "Alt + ↑ / ↓ (diagram selected)", action: "Move the diagram up / down" },
    ],
  },
];

/**
 * Section heading plus its bracketed row group. Every pane uses this one shape
 * so headings, spacing and borders stay identical across all six panes.
 */
function SettingsSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5 px-0.5">
        <h3 className="text-xs font-semibold uppercase tracking-[var(--tracking-label)] text-muted-foreground">
          {title}
        </h3>
        {description ? <p className="text-xs leading-relaxed text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

function SettingsGroup({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-[var(--radius-md)] border border-border bg-card">
      {children}
    </div>
  );
}

function SettingsRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 border-b border-border px-4 py-3 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <div className="text-sm font-medium text-foreground">{label}</div>
        {hint ? <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{hint}</p> : null}
      </div>
      <div className="min-w-0 sm:shrink-0 sm:text-right">{children}</div>
    </div>
  );
}

function SettingsValue({ children, mono = false }: { children: ReactNode; mono?: boolean }) {
  return (
    <span
      className={
        mono
          ? "block break-all font-mono text-xs leading-relaxed text-muted-foreground"
          : "block text-sm text-muted-foreground"
      }
    >
      {children}
    </span>
  );
}

function PaneEmptyState({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center gap-1 rounded-[var(--radius-md)] border border-dashed border-border px-6 py-12 text-center">
      <p className="text-sm font-medium text-foreground">{message}</p>
      <p className="text-xs text-muted-foreground">Open a workspace and its details appear here.</p>
    </div>
  );
}

function GeneralSettingsPanel({
  workspace,
  rebuildingIndex,
  actions,
}: {
  workspace: WorkspaceResponse;
  rebuildingIndex: boolean;
  actions: SettingsDialogActions;
}) {
  return (
    <div className="flex flex-col gap-6">
      <SettingsSection title="Workspace">
        <SettingsGroup>
          <SettingsRow label="Scope">
            <span className="inline-flex items-center rounded-[var(--radius-pill)] bg-[var(--badge-bg)] px-2 py-0.5 text-xs font-medium text-[var(--badge-fg)]">
              {workspace.scope === "local" ? "Local" : "Global"}
            </span>
          </SettingsRow>
          <SettingsRow label="Location">
            <SettingsValue mono>{workspace.workspacePath}</SettingsValue>
          </SettingsRow>
          <SettingsRow label="Config file">
            <SettingsValue mono>{workspace.configPath}</SettingsValue>
          </SettingsRow>
          <SettingsRow label="GUI port">
            <SettingsValue mono>{workspace.guiPort}</SettingsValue>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
      <SettingsSection
        title="Maintenance"
        description="Both actions read the workspace from disk and never overwrite your documents."
      >
        <SettingsGroup>
          <SettingsRow
            label="Search & graph index"
            hint="Rebuild the derived index after files change outside Flow so search, graphs, and open documents reflect the latest state."
          >
            <Button disabled={rebuildingIndex} onClick={actions.rebuildIndex} type="button" variant="outline">
              {rebuildingIndex ? "Refreshing index…" : "Refresh index"}
            </Button>
          </SettingsRow>
          <SettingsRow
            label="Workspace archive"
            hint="Download this workspace as a zip archive, including .flow/data and workspace config files."
          >
            <Button onClick={actions.downloadWorkspaceData} type="button" variant="outline">
              Download workspace zip
            </Button>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
    </div>
  );
}

function WorkspacesSettingsPanel({
  workspace,
  trackedLocalWorkspaces,
  switchingWorkspace,
  actions,
}: {
  workspace: WorkspaceResponse;
  trackedLocalWorkspaces: Array<{ scope: string; workspacePath: string }>;
  switchingWorkspace: boolean;
  actions: SettingsDialogActions;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());

  useEffect(() => {
    setSelected((prev) => {
      const next = new Set<string>();
      for (const path of prev) {
        if (trackedLocalWorkspaces.some((entry) => entry.workspacePath === path)) {
          next.add(path);
        }
      }
      return next;
    });
  }, [trackedLocalWorkspaces]);

  const allSelected = trackedLocalWorkspaces.length > 0 && selected.size === trackedLocalWorkspaces.length;
  const hasSelection = selected.size > 0;

  function toggle(path: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }

  function toggleAll() {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(trackedLocalWorkspaces.map((entry) => entry.workspacePath)));
    }
  }

  function handleBulkDeregister() {
    if (!hasSelection || switchingWorkspace) {
      return;
    }
    const paths = Array.from(selected);
    if (actions.deregisterWorkspaces) {
      actions.deregisterWorkspaces(paths);
    } else {
      for (const path of paths) {
        actions.deregisterWorkspace(path);
      }
    }
    setSelected(new Set());
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-[var(--tracking-label)] text-muted-foreground">
            Local workspaces
          </h3>
          <span className="text-xs text-muted-foreground">
            {trackedLocalWorkspaces.length} registered
          </span>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="sm" className="gap-1.5 shrink-0" aria-label="Action">
              Action <ChevronDown size={14} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={!hasSelection || switchingWorkspace}
              onClick={handleBulkDeregister}
              aria-label="De-register selected workspaces"
            >
              <Trash2 size={14} />
              De-register
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {trackedLocalWorkspaces.length > 0 ? (
        <SettingsGroup>
          <div className="flex items-center justify-between gap-3 border-b border-border px-3 py-2">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={toggleAll}
                disabled={switchingWorkspace}
                aria-label="Select all workspaces"
                className="size-3.5 rounded border-input accent-[var(--primary)]"
              />
              Select all
            </label>
            <span className="text-xs text-muted-foreground">
              {hasSelection ? `${selected.size} selected` : "Choose rows to de-register"}
            </span>
          </div>
          <div className="min-w-0 max-h-80 w-full overflow-x-hidden overflow-y-auto" aria-label="Registered local workspaces">
            {trackedLocalWorkspaces.map((entry) => {
              const isActive = workspace.scope === "local" && workspace.workspacePath === entry.workspacePath;
              const checked = selected.has(entry.workspacePath);
              return (
                <label
                  key={`local-workspace-${entry.workspacePath}`}
                  className={`flex w-full min-w-0 cursor-pointer items-center gap-3 border-b border-border px-3 py-2.5 transition-colors last:border-b-0 ${
                    checked ? "bg-accent/40" : "hover:bg-muted/60"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(entry.workspacePath)}
                    disabled={switchingWorkspace}
                    aria-label={`Select ${entry.workspacePath}`}
                    className="size-3.5 shrink-0 rounded border-input accent-[var(--primary)]"
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span
                      className="min-w-0 break-all font-mono text-xs leading-relaxed text-foreground [overflow-wrap:anywhere]"
                      title={entry.workspacePath}
                    >
                      {entry.workspacePath}
                    </span>
                    <span className="text-xs uppercase tracking-[var(--tracking-label)] text-muted-foreground">
                      {entry.scope}
                      {isActive ? " · active" : ""}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </SettingsGroup>
      ) : (
        <div className="flex flex-col items-center gap-1 rounded-[var(--radius-md)] border border-dashed border-border px-6 py-12 text-center">
          <FolderTree size={18} className="text-muted-foreground" />
          <p className="text-sm font-medium text-foreground">No local workspaces</p>
          <p className="text-xs text-muted-foreground">Workspaces you open locally are listed here.</p>
        </div>
      )}
    </div>
  );
}

function AppearanceSettingsPanel({
  appearance,
  actions,
}: {
  appearance: "light" | "dark" | "solarized-dark" | "system";
  actions: SettingsDialogActions;
}) {
  return (
    <RadioGroup
      className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"
      value={appearance}
      aria-label="Appearance"
      onValueChange={(value) => actions.changeAppearance(value as "light" | "dark" | "solarized-dark" | "system")}
    >
      {APPEARANCE_OPTIONS.map((option) => {
        const active = appearance === option.value;
        const Icon = option.icon;
        return (
          <label
            key={option.value}
            htmlFor={`appearance-${option.value}`}
            className={`flex cursor-pointer flex-col gap-3 rounded-[var(--radius-md)] border p-3 transition-colors ${
              active
                ? "border-primary bg-accent/50"
                : "border-border bg-card hover:border-[var(--line-strong)] hover:bg-muted/60"
            }`}
          >
            <span className="flex items-center justify-between">
              <Icon size={16} className={active ? "text-primary" : "text-muted-foreground"} />
              <RadioGroupItem value={option.value} id={`appearance-${option.value}`} aria-label={option.label} />
            </span>
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-medium text-foreground">{option.label}</span>
              <span className="text-xs leading-relaxed text-muted-foreground">{option.description}</span>
            </span>
          </label>
        );
      })}
    </RadioGroup>
  );
}

function KeyboardSettingsPanel() {
  return (
    <div className="flex flex-col gap-5">
      {KEYBOARD_SHORTCUTS.map((group) => (
        <section key={group.title} className="flex flex-col gap-2">
          <h3 className="px-0.5 text-xs font-semibold uppercase tracking-[var(--tracking-label)] text-muted-foreground">
            {group.title}
          </h3>
          <SettingsGroup>
            {group.shortcuts.map((shortcut) => (
              <div
                key={`${group.title}-${shortcut.keys}`}
                className="flex items-center justify-between gap-4 border-b border-border px-3 py-2 last:border-b-0"
              >
                <span className="text-sm text-muted-foreground">{shortcut.action}</span>
                <kbd className="shrink-0 rounded-[var(--radius-sm)] border border-border bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
                  {shortcut.keys}
                </kbd>
              </div>
            ))}
          </SettingsGroup>
        </section>
      ))}
    </div>
  );
}

function AdvancedSettingsPanel({
  stoppingGUI,
  actions,
}: {
  stoppingGUI: boolean;
  actions: SettingsDialogActions;
}) {
  return (
    <div className="flex flex-col gap-4 rounded-[var(--radius-md)] border border-destructive/30 bg-destructive/5 p-4">
      <div className="flex items-start gap-3">
        <TriangleAlert size={16} className="mt-0.5 shrink-0 text-destructive" />
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-medium text-foreground">Stop the local server</h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            This closes the loopback server for the current workspace until you run Flow GUI again.
            Your files stay untouched and the workspace reopens where you left it.
          </p>
        </div>
      </div>
      <div className="flex justify-end">
        <Button disabled={stoppingGUI} onClick={actions.stopGUI} type="button" variant="destructive">
          {stoppingGUI ? "Stopping GUI…" : "Stop GUI"}
        </Button>
      </div>
    </div>
  );
}

function AboutSettingsPanel({ workspace }: { workspace: WorkspaceResponse }) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h3 className="text-xl font-semibold tracking-tight text-foreground">Flow</h3>
        <p className="text-sm text-muted-foreground">Local-first notes and planning. Everything stays in your workspace.</p>
      </div>
      <SettingsSection title="Build">
        <SettingsGroup>
          <SettingsRow label="Version">
            <SettingsValue mono>{workspace.appVersion ?? "unknown"}</SettingsValue>
          </SettingsRow>
          <SettingsRow label="License">
            <SettingsValue>{workspace.licenseText ?? "Apache License 2.0"}</SettingsValue>
          </SettingsRow>
          <SettingsRow label="Copyright">
            <SettingsValue>{workspace.copyrightText ?? "Copyright (c) Flow contributors"}</SettingsValue>
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
    </div>
  );
}

function SettingsDialogComponent({
  open,
  settingsTab,
  workspace,
  trackedLocalWorkspaces,
  switchingWorkspace,
  rebuildingIndex,
  stoppingGUI,
  appearance,
  actions,
}: SettingsDialogProps) {
  const activeTab = SETTINGS_TABS.find((tab) => tab.value === settingsTab) ?? SETTINGS_TABS[0];

  return (
    <Dialog open={open} onOpenChange={actions.setOpen}>
      <DialogContent
        showCloseButton={false}
        className="grid w-full grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden border-border bg-background p-0"
        style={{
          width: "min(86rem, calc(100vw - 2rem))",
          maxWidth: "none",
          height: "min(60rem, calc(100dvh - 2rem))",
        }}
      >
        <DialogTitle className="sr-only">Settings</DialogTitle>
        <DialogDescription className="sr-only">Customize your settings here.</DialogDescription>
        <div className="flex min-h-0 flex-col md:flex-row">
          <aside className="flex shrink-0 flex-col border-b border-border bg-[var(--surface-warm)] md:w-56 md:border-r md:border-b-0">
            <div className="flex items-center justify-between gap-2 px-3 py-2 md:px-4 md:py-3">
              <span className="text-xs font-semibold uppercase tracking-[var(--tracking-label)] text-muted-foreground">
                Settings
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Close settings"
                onClick={() => actions.setOpen(false)}
              >
                <X />
              </Button>
            </div>
            <nav
              aria-label="Settings sections"
              className="flex gap-1 overflow-x-auto px-2 pb-2 md:flex-1 md:flex-col md:gap-0 md:overflow-y-auto md:px-3 md:pb-3"
            >
              {SETTINGS_GROUPS.map((group) => (
                <div key={group} className="flex shrink-0 gap-1 md:mt-3 md:flex-col md:gap-0.5 md:first:mt-0">
                  <p className="hidden px-2.5 pb-1 text-xs font-medium text-muted-foreground md:block">{group}</p>
                  {SETTINGS_TABS.filter((tab) => tab.group === group).map((tab) => {
                    const isActive = tab.value === activeTab.value;
                    const Icon = tab.icon;
                    return (
                      <button
                        key={tab.value}
                        type="button"
                        aria-current={isActive ? "page" : undefined}
                        onClick={() => actions.setTab(tab.value)}
                        className={`inline-flex shrink-0 items-center gap-2 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-sm transition-colors md:w-full ${
                          isActive
                            ? "bg-accent font-medium text-accent-foreground"
                            : "text-muted-foreground hover:bg-muted hover:text-foreground"
                        }`}
                      >
                        <Icon size={15} className="shrink-0" />
                        <span className="whitespace-nowrap">{tab.label}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>
          </aside>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <header className="hidden shrink-0 flex-col gap-1 border-b border-border px-6 pt-5 pb-4 md:flex">
              <h2 className="text-xl font-semibold leading-tight tracking-tight text-foreground">
                {activeTab.label}
              </h2>
              <p className="max-w-prose text-sm leading-relaxed text-muted-foreground">
                {activeTab.description}
              </p>
            </header>
            <div data-settings-scroll className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6 md:py-5">
              {activeTab.value === "general" &&
                (workspace ? (
                  <GeneralSettingsPanel
                    workspace={workspace}
                    rebuildingIndex={rebuildingIndex}
                    actions={actions}
                  />
                ) : (
                  <PaneEmptyState message="No workspace loaded" />
                ))}
              {activeTab.value === "workspaces" &&
                (workspace ? (
                  <WorkspacesSettingsPanel
                    workspace={workspace}
                    trackedLocalWorkspaces={trackedLocalWorkspaces}
                    switchingWorkspace={switchingWorkspace}
                    actions={actions}
                  />
                ) : (
                  <PaneEmptyState message="No workspace loaded" />
                ))}
              {activeTab.value === "theme" && (
                <AppearanceSettingsPanel appearance={appearance} actions={actions} />
              )}
              {activeTab.value === "keyboard" && <KeyboardSettingsPanel />}
              {activeTab.value === "help" && <HelpSettingsPanel />}
              {activeTab.value === "stop" && (
                <AdvancedSettingsPanel stoppingGUI={stoppingGUI} actions={actions} />
              )}
              {activeTab.value === "about" &&
                (workspace ? (
                  <AboutSettingsPanel workspace={workspace} />
                ) : (
                  <PaneEmptyState message="No workspace loaded" />
                ))}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export const SettingsDialog = memo(SettingsDialogComponent);
