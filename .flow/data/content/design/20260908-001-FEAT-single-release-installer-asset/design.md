---
id: design/20260908-001-FEAT-single-release-installer-asset/design
type: note
graph: design/20260908-001-FEAT-single-release-installer-asset
title: 'Publish a single installer asset: flow-install.sh'
description: 'Design proposal - status: Approved (user selected ''Drop install.sh'' from release assets)'
tags:
    - design
    - release
---

## Status

Approved (2026-09-08). User selected "Drop install.sh" when asked whether future releases should publish only flow-install.sh.

## Summary

Flow publishes two installer assets that are byte-identical in logic: install.sh (copy of scripts/install.sh) and flow-install.sh (generated from the same file). The 20260908-007 refactor made scripts/install.sh the single source of truth; this change completes it at the published-asset level so future releases attach exactly one installer asset, flow-install.sh.

## Problem

Two published assets with identical logic invite confusion ("why are there both?"), double the validation surface, and keep a legacy URL alive that nothing in the docs or README actually uses. The public one-liner and every documented example reference flow-install.sh only.

## Goals

- Future GitHub releases publish one installer asset: flow-install.sh.
- scripts/install.sh remains the maintained source (and keeps being syntax-validated in CI); it is simply no longer copied into dist/ or published.
- Old releases keep their install.sh asset; no retroactive change.

## Non-Goals

- Renaming flow-install.sh or changing its behavior.
- Changing any installer logic, arguments, or env overrides.
- Removing scripts/install.sh from the repository.

## User Experience

- curl -fsSL https://github.com/lakshgupta/flow/releases/latest/download/flow-install.sh | bash keeps working unchanged.
- The old .../download/<version>/install.sh asset URL 404s for releases published after this change (documented as intentional).

## Architecture

- scripts/build-release.sh stops staging dist/install.sh (INSTALLER_NAME removed; staging line and summary line removed).
- .github/workflows/release.yml stops uploading dist/install.sh in the installers artifact and the publish files list.
- .github/workflows/installer-validation.yml drops the dist/install.sh staging step and the two dist/install.sh validation steps; scripts/install.sh validation and all flow-install.sh matrix steps remain.
- Docs updated so every mention of publishing both assets becomes single-asset wording.

## Data And Interfaces

- Published release asset list shrinks by one (install.sh removed going forward). No API or file format changes.

## Control Flow

- build-release.sh: build binary -> stage flow-install.sh via gen-flow-install.sh -> stage archive/checksum; no dist/install.sh is ever created.
- release.yml: installers artifact contains only dist/flow-install.sh; publish job attaches it alongside archives and checksums.

## Edge Cases And Failure Modes

- Anyone scripted against the install.sh release URL sees a 404 on future releases; acceptable per approval and documented.
- gen-flow-install.sh output-path guard (20260908-008 fix) ensures dist/ creation is not a prerequisite.

## Testing Strategy

- bash -n all touched scripts; YAML parse check for touched workflows; FLOW_SKIP_FRONTEND_BUILD=1 build of a target verifies dist/ contains flow-install.sh and no install.sh; flow graph validate.

## Risks And Tradeoffs

- Low risk: removal-only change; the generator path was already validated end-to-end in CI.
- Tradeoff accepted: legacy install.sh asset URLs stop resolving for new releases.

## Open Questions

- None.