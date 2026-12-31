# Design — Visual Language & Styling Guide

This document is the canonical source of truth for Flow's UI look and feel: palette, typography, spacing, surfaces, and component styling rules. Keep it in sync when the visual language changes. Design decisions are recorded in the Flow design graph as `design/20260806-001-FEAT-ui-pastel-notion-lookfe` (in the workspace store; read it with `flow node list --graph design/20260806-001-FEAT-ui-pastel-notion-lookfe` or in the GUI).

## Design Direction

Flow is a note-taking and planning app. The UI follows a **sleek, modern GitHub Primer** aesthetic:

- **Flat, quiet surfaces** — hairline borders instead of heavy shadows. Depth is expressed with tinted fills and layering. Elevation is a contract, not a per-component choice: `--shadow-card` is `none` for every card, menu, and dialog, and only genuinely floating layers get a whisper-soft shadow (see [Elevation](#elevation)). Gradients are reserved for the brand wordmark and the sidebar's constellation backdrop; chrome does not use gradients or coloured glows.
- **GitHub palette** — the light and dark themes use GitHub Primer's neutral surfaces, blue accent, and semantic status colors. Pastel accents remain in table cell fills and the editor ink palette.
- **No wasted space** — compact frames, slim headers, tight sidebar rows, contiguous panels. Every pixel either shows content or separates it.
- **Focus on the writing surface** — the document editor is the hero; chrome is secondary.

## Palette

All color tokens are CSS custom properties in `frontend/src/styles/tokens.css` (`:root` for light, `.dark` for dark), imported by `frontend/src/styles.css`. Components must use the semantic tokens, never raw hex values, so theme switching keeps working. The only hardcoded hex values are inside the token definitions themselves and the editor ink palette (which is mirrored from `frontend/src/lib/editorInkPalette.ts`).

### Light theme (`:root`)

| Token | Value | Use |
|---|---|---|
| `--background` | `#ffffff` | app canvas behind panels |
| `--foreground` | `#1f2328` | primary text |
| `--card`, `--popover` | `#ffffff` | cards, popovers, dialogs |
| `--primary` | `#0969da` | primary buttons, active states, focus rings, graph edges |
| `--primary-hover` | `#0550ae` | primary hover |
| `--primary-foreground` | `#ffffff` | text on primary fills |
| `--secondary`, `--muted` | `#f6f8fa` | secondary surfaces |
| `--muted-foreground` | `#656d76` | secondary text, icons, placeholders |
| `--accent` | `#ddf4ff` | selected/hover fills |
| `--accent-foreground` | `#0550ae` | text on accent fills |
| `--border` | `#d0d7de` | separators, card borders |
| `--input` | `#d0d7de` | input outlines |
| `--ring` | `#0969da` | focus ring |
| `--success` / `--warn` / `--destructive` | `#1a7f37` / `#9a6700` / `#cf222e` | status colors, with `*-soft` tinted backgrounds |
| `--badge-bg` / `--badge-fg` | `rgba(9, 105, 218, 0.1)` / `#0969da` | badges and chips |

Chart palette: `--chart-1` `#0969da`, `--chart-2` `#1a7f37`, `--chart-3` `#8250df`, `--chart-4` `#9a6700`, `--chart-5` `#cf222e`.

Panel surfaces come from semantic aliases rather than ad-hoc colors: `--bg-paper` (content), `--bg-panel` (page), `--bg-rail` (sidebar), `--bg-accent`, `--bg-muted-soft`, plus the shell/sidebar surface group (`--surface-warm`, `--surface-warm-soft`, `--surface-warm-alt`, `--surface-warm-glow`) and `--warm-border`. The names are legacy; the values follow the active GitHub palette (`--surface-warm` = `#f6f8fa` light / `#161b22` dark).

### Dark theme (`.dark`)

Same structure in GitHub Primer dark: canvas page (`#0d1117`), raised surfaces `#161b22`, text `#e6edf3`. Contrast must stay readable — verify accents against `#0d1117`/`#161b22`.

| Token | Value |
|---|---|
| `--background` | `#0d1117` |
| `--foreground` | `#e6edf3` |
| `--card`, `--popover` | `#161b22` |
| `--primary` / `--primary-hover` | `#2f81f7` / `#4493f8` |
| `--secondary`, `--muted` | `#21262d` |
| `--muted-foreground` | `#8d96a0` |
| `--accent` / `--accent-foreground` | `rgba(56, 139, 253, 0.15)` / `#79c0ff` |
| `--border` / `--input` | `#30363d` / `#30363d` |
| `--chart-1` … `--chart-5` | `#2f81f7`, `#3fb950`, `#a371f7`, `#d29922`, `#f85149` |

### Graph directory colors

Graph tinting is a separate named palette in `frontend/src/lib/graphColors.ts` (`GRAPH_DIRECTORY_COLOR_OPTIONS`). It has nine ids; the same hex applies in both themes, and components pass it down as the `--graph-node-color` custom property.

| Id | Label | Hex |
|---|---|---|
| `rose` | Rose | `#d8879d` |
| `peach` | Peach | `#df9d78` |
| `amber` | Amber | `#d7af63` |
| `lemon` | Lemon | `#c0b75d` |
| `mint` | Mint | `#78b592` |
| `sage` | Sage | `#91ac78` |
| `sky` | Sky | `#7baed1` |
| `lilac` | Lilac | `#a48fd7` |
| `blush` | Blush | `#d392aa` |

Rules:

- Set colors with `flow configure --graph-color <graph>=<color>` (validated against the nine ids) or the graph row menu in the GUI.
- The nearest colored ancestor wins: `project` colored rose still tints `project/feature/auth` unless that path has its own color.
- Tinted surfaces are derived from the hex at render time (`graph-canvas-node-tinted`, `graph-tree-row-colored`) — never paint a flat hex fill.
- Graph edges: `--graph-edge` (`#0969da` light / `#2f81f7` dark) with `--graph-edge-dim` / `--graph-edge-hover` for inactive and hovered states; reference edges use `--graph-reference-edge` (`#8250df` light / `#a371f7` dark).

### Editor ink palette

The inline text-color tool stores tones by name and renders them through tokens, so the stored value and the rendered color cannot drift:

| Tone | Light | Dark |
|---|---|---|
| red | `#c0392b` | `#f87171` |
| amber | `#a16207` | `#fbbf24` |
| green | `#15803d` | `#4ade80` |
| teal | `#0f766e` | `#2dd4bf` |
| violet | `#6d28d9` | `#c4b5fd` |
| slate | `#475569` | `#94a3b8` |

Highlight is `--flow-highlight-bg`, a `color-mix` of `#f2c14e` at 55% (light) / 28% (dark). The tone list, variable names, and values live in `frontend/src/lib/editorInkPalette.ts`; the `:root`/`.dark` block mirrors it and `editorInkPalette.test.ts` asserts they match. The PDF export embeds the light-theme declarations from the same module.

### Elevation

| Token | Light | Dark | Use |
|---|---|---|---|
| `--shadow-card` | `none` | `none` | every card, dialog, sheet, menu, command palette |
| `--shadow-float` | `0 6px 18px rgba(24, 24, 27, 0.07)` | `0 8px 24px rgba(0, 0, 0, 0.35)` | menus, popovers, floating toolbars |
| `--shadow-deep` | `0 6px 18px rgba(24, 24, 27, 0.07)` | `0 8px 24px rgba(0, 0, 0, 0.35)` | editor "Turn into"/ink bubble, hovered canvas quick-fix controls |

The two float tokens carry the same value per theme; they are split by intent, not by depth. Do not add a new shadow value — pick the intent.

### Radius and spacing

- Radius: `--radius: 0.75rem` (cards, dialogs, menus), `--radius-sm: 6px`, `--radius-md: 10px`, `--radius-lg: 14px` (`--radius-xl` aliases it), `--radius-pill: 9999px` (chips, pills, pill buttons).
- Spacing: 4px scale `--space-1` … `--space-6` = `0.25rem`, `0.5rem`, `0.75rem`, `1rem`, `1.25rem`, `1.5rem`.
- Reading measure: `--reading-measure: 60rem`.

## Typography

- **UI + body font:** Public Sans Variable, self-hosted through `@fontsource-variable/public-sans` (one variable file per axis: `wght.css` and `wght-italic.css`, imported in `frontend/src/main.tsx`) and falling back to Inter and the system UI stack. There is no Google Fonts or other CDN request, so the web and desktop apps render offline.
- **The wordmark is the only branded typeface.** Public Sans is deliberately quiet: it carries no graphic opinion of its own, so the Major Mono Display wordmark, the constellation backdrop and the pastel ink palette are what make the app recognisable. Do not add a second display face to the chrome; give brand weight to the wordmark, not to headings.
- **Monospace:** code blocks and editor code request IBM Plex Mono first, then `SFMono-Regular`/Menlo/monospace. No mono webfont ships, so most machines render the platform monospace. The declarations stay, but treat them as a platform-mono request, not as a shipped face.
- **Type scale:** declare the steps in `frontend/src/styles/tokens.css` and use the tokens. UI chrome never leaves the micro steps; a raw 11–14px `font-size` in a component rule is a bug, and `frontend/scripts/check-css.mjs` fails the build on one.

| Token | Size | Use |
|---|---|---|
| `--text-2xs` | 11px | counts, paths, timestamps, violation meta, tiny badges |
| `--text-xs` | 12px | uppercase kickers, field labels, group headers |
| `--text-sm` | 13px | tree rows, controls, buttons, menus |
| `--text-base` | 14px | body UI, dialog copy, search fields |
| `--text-prose` | 16px | document prose in the editor |
| `--text-title` | 20px | section heroes, dialog titles |
| `--text-display` | 32px | the wordmark |

Uppercase micro-labels share one tracking value, `--tracking-label` (0.06em). Weights: 400 body, 500 rows and controls, 600 titles. No thin (300) UI text: at 13px on warm paper it reads washed out.

- **Shape scale:** three steps plus a pill — `--radius-sm` (6px) for swatches, chips and small inputs, `--radius-md` (10px) for rows, buttons, cards and popovers, `--radius-lg` (14px) for dialogs and sheets, `--radius` (12px) for panels, `--radius-pill` for counts and badges. Do not write a raw px/rem radius in a component rule.
- **Tree rows:** Home, Inbox, Pinned blocks, Pinned graphs and Content share one label type — no border, `--row-height`, `--text-sm`, sentence case, weight 500, and a `--surface-warm-alt` fill for hover and selection. A group header is separated from a destination by its muted colour, count pill and collapse control — not by a different size, case or tracking. A row that needs a border to be legible is in the wrong place.
- **Motion:** one curve (`--ease-out`, `cubic-bezier(0.22, 1, 0.36, 1)`) and two durations (`--dur-fast` 120ms for rows and controls, `--dur-panel` 200ms for the rail and the wordmark). No overshoot curves — the wordmark lifts to 1.02, it does not bounce. Every transform is disabled under `prefers-reduced-motion`.
- **Status fills:** `--status-line` and friends take their fill and text from `--destructive`/`--success` via `color-mix`, never from a hardcoded white or orange, so dark mode is a variable swap.
- **Brand wordmark:** Major Mono Display, loaded via a local `@font-face` from `frontend/src/assets/MajorMonoDisplay-Regular.ttf` and used only for the "Flow" sidebar brand block. It is faux-bolded with a 1.25px text stroke and clipped to a primary→lavender gradient (the typeface ships only a Regular weight). It sits in the sidebar hero over a **constellation backdrop** — a pastel SVG of connected graph nodes (nodes + edges + star sparkles) faded toward the bottom, echoing the graph canvas. The backdrop is a 560×88 tile painted at natural aspect (`auto 100%`, anchored left) so it fills the panel edge-to-edge at any width and reveals more sky as the panel widens; the hero spans the whole sidebar because `.shell-sidebar-header` is a single `minmax(0, 1fr)` grid column. Light and dark variants are tuned via `.shell-sidebar-brand-hero::before`.
- Type scale, weights, tracking, radii and motion tokens live in `frontend/src/styles/tokens.css`. Component rules are split by layer below `frontend/src/styles/` and read them: `base.css` (element resets, global controls, shared keyframes), `components.css` (shell, navigation, panels, graph canvas, menus), `editor.css` (document surfaces, the Editor.js writing column, rendered markdown). `frontend/src/styles.css` is only the entry point: Tailwind, the token import, the three layers in that order, and the `@theme`/`@custom-variant`/`@font-face` directives. Keep body text at a comfortable reading size with relaxed line-height in the editor.

## Spacing & Layout

- **App frame:** `.app-shell` padding is `0.5rem`. Panels sit contiguous, separated by hairline borders, not floating cards.
- **Header:** `.workspace-shell-header` min-height `2.6rem`, padding `0.36rem 0.9rem`; flat, `--surface-warm` background, border-bottom only. App actions sit in a compact pill-shaped `.workspace-shell-action-group` of ghost icon buttons. When the desktop window is frameless (Linux), a hairline `.workspace-shell-window-divider` separates the app actions from the window controls. macOS and Windows keep the native title bar and traffic lights or window buttons, so the app header stays one row below them.
- **Sidebar rows:** `.ui-sidebar-menu-button` padding `0.45rem 0.75rem`, radius `0.75rem`, transparent border. Hover = `--accent`-tinted fill plus a warm border. Active (`-active`) = `--surface-warm-glow` fill with a primary-tinted border and `box-shadow: none` — no left accent bar, no shadow.
- **Brand hero:** `.shell-sidebar-brand-hero` min-height `4.25rem`, padding `0.85rem 1.1rem 0.5rem`. Section headers keep `0.9rem` bottom spacing so the rail reads as one continuous list instead of stacked blocks.
- **Cards:** borders yes, shadow no (`--shadow-card: none`). Do not nest card-within-card chrome (e.g. `.shell-rail-card` inside `.ds-card`) — one border per surface.
- **Editor:** the block and toolbar columns share one centred reading measure, `--reading-measure: 60rem` — `.flow-editor-content .ce-block__content` and `.ce-toolbar__content` both `max-width: var(--reading-measure)`, which lifts Editor.js's 650px cap (too narrow for tables, too wide to read). Both block controls (`+` and drag handle) sit side by side in a single lane just left of that measure — the handle stays next to the block because the block-settings menu it opens extends leftward from it — so the pane's left edge stays a light margin and the right side is only a slim gutter. Per-graph pastel tint applies to graph tree rows and canvas nodes through `--graph-node-color`.

## Component Rules

- Buttons: primary = pastel indigo fill with `--primary-foreground` text; secondary/ghost = transparent with a border or a soft neutral fill. Pills (`--radius-pill`) stay where they already are; cards and inputs use the radius scale.
- Badges/chips: `--badge-bg` / `--badge-fg` pastel pair, or a `*-soft` status tint with matching foreground.
- Focus states: 2px `--ring` outline, `outline-offset: 2px`.
- Graph canvas nodes: soft pastel tint from the node's graph directory color (`--graph-node-color`, applied by `graph-canvas-node-tinted`); edges colored but dimmed (`--graph-edge-dim`), reference edges via `--graph-reference-edge-dim`. Cross-graph reference targets render as circles; command cards use a primary-tinted border and badge while task cards keep the plain card surface. Cards stack the meta row (type badge, status pill, always-visible edit pencil) above the title and description, with the graph name and date chips in a footer row. Default card size is 176px tall.
- Menus/popovers: `--popover` surface, hairline border, `--shadow-float`; keep the existing `fadeIn` animation. The editor bubble (`--shadow-deep`) is the only other floating shadow.
- Note header and properties: one text column — the opened node fills the pane's full width, so the type chip, title, description, body and action group share the same left and right edges without an unused right band. The type chip (with task status, for tasks) and the action icons live on one compact header row directly above the title, never on a row of their own; the icon group uses tight gaps so it reads as one control cluster. The rail follows the same column: its toolbar, title, description and body align to the body measure instead of the panel border. The title is the largest type on the note (1.85rem expanded, 1.6rem in the rail) and body `h1` stays below it. The shell breadcrumb row holds only global controls; document actions live in the node header. The properties pane is a flat, scrollable side column with a pinned header (title, one-line purpose, close control) and hairline-separated groups — the description fields (no group heading; the pane header already says what they are), the document's type fields, Outgoing links, Backlinks. Only the group headings are uppercase micro type; field labels are sentence case at reading size, so groups stay scannable without shouting. Link groups carry a direction icon and a quiet count chip. Outgoing links use compact quiet tiles: a link row with a relation/context pair of small inline inputs, plus a single-row add composer. Backlinks use compact clickable tiles with a direction icon, name, optional relation/context meta, and a trailing chevron.
- Calendar rail: a flat section of the warm rail, not a card inside a card. The month uses ghost navigation, a filled primary selected day and a single entry dot; the agenda below gets its own selected-day heading and count, groups entries by source document under one source link, and shows only the time (or "All day") inside each entry chip because the heading already carries the date.
- Tables: rich cells use the same global inline toolbar as body text. A compact pill toolbar above the table carries icon buttons for merge, split, row/column add, delete, move up/down or left/right, cell inserts, and a cell-color dropdown with nine pastel swatches plus clear. Row and column moves swap with the adjacent row or column and disable when a merged span would be split. Selected cells get a primary inset outline; the active cell gets a stronger outline. Multi-cell selection also selects the content of every selected cell: the inline toolbar formats all selected cell text, Delete clears the contents, and the eraser toolbar button clears the selected cells without removing rows, columns, or backgrounds. Cell backgrounds use named `--table-cell-*` tokens in light and dark themes, never raw hex values. Cell lists, checklists, images, and references stay inside the cell border; bullet and numbered lists keep their markers; the table scrolls horizontally in its own frame.
- Settings: one modal with a left rail of sections (Workspace / Interface / Flow) beside a single scrolling pane. The pane header names the section and states its purpose, so no breadcrumb repeats the active rail label and no two rail items share an icon. Every pane is built from the same section heading plus one bracketed row group (`SettingsGroup` / `SettingsRow`) — never card-inside-card — with monospaced values right-aligned for paths and ports. Below `md` the rail becomes a horizontal tab strip above the pane, so no section is unreachable on a narrow window.
- Overlays/modals: keep the existing backdrop blur; contents on `--popover` with `--shadow-card: none`.

### Solarized Dark (`.dark.solarized-dark`)

A third appearance option uses the VS Code Solarized Dark theme palette. It sets `.dark` and `.solarized-dark` on `<html>` and overrides the palette tokens: editor canvas `#002b36`, sidebar and dropdown surfaces `#00212b`, raised surfaces and line highlight `#073642`, hover/input surfaces `#003847`, selection `#005a6f`, near-white body text `#eee8d5` (headings `#fdf6e3`), muted text `#93a1a1`, borders `#073642` / `#0b4050`, primary blue `#268bd2`, cyan `#2aa198`, green `#859900`, yellow `#b58900`, orange `#cb4b16`, red `#dc322f`, magenta `#d33682`, violet `#6c71c4`. Dark-mode component rules apply unchanged. Block controls (`+` and drag handle) use theme foreground ink with a `--surface-warm-alt` hover fill so they stay visible on dark surfaces. A selected block and selected editor text use the theme `--selection-bg` token (`#b6e3ff` GitHub light, `#264f78` GitHub dark, `#005a6f` Solarized Dark) instead of Editor.js's hardcoded light blue.

## Dark Mode

Toggle via the theme system (`frontend/src/lib/theme.tsx`, `.dark` class on `<html>`). Theme choices are Light, Dark, Solarized Dark, and System. Every component must get its dark treatment from the token system — never hardcode light-only colors in components. The Tailwind `dark:` variant is rebased on the `.dark` class (`@custom-variant dark`) so utilities follow the app theme rather than the OS preference.

## Change Management

- Token changes belong in `frontend/src/styles/tokens.css` `:root`/`.dark` blocks; ink-palette changes must also update `frontend/src/lib/editorInkPalette.ts` (the test enforces the mirror). New component rules go in the matching layer under `frontend/src/styles/`, never back into the entry file.
- Class-level style changes must keep component structure intact (no markup changes just for styling).
- After any visual change, run `cd frontend && npm test` and regenerate visual regression baselines (`npm run test:visual`), confirming the diffs are the intended restyle.
- Update this document and the Flow design graph when the visual language changes.

## Related Documents

- [docs/architecture.md](architecture.md) — backend model and UI component arrangement.
- [docs/reference.md](reference.md) — workspace layout and CLI reference.
- `AGENTS.md` — names this document as the styling canon for feature work.
