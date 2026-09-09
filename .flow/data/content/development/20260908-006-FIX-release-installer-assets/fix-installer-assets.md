---
id: development/20260908-006-FIX-release-installer-assets/fix-installer-assets
type: task
graph: development/20260908-006-FIX-release-installer-assets
title: Publish installer scripts as release assets
description: 'Stage and upload install.sh + flow-install.sh in the release workflow (commit: pending)'
tags:
    - fix
    - release
status: Done
---

## Change

- .github/workflows/release.yml (build-binary): new 'Upload installer scripts' step on the linux/amd64 leg uploading dist/install.sh and dist/flow-install.sh as a dedicated 'installers' artifact. The per-platform artifact glob never matched these files, which is why releases shipped no installer assets and the README one-liner 404'd.
- .github/workflows/release.yml (publish-release): new 'Download installer scripts' step (pattern 'installers', merge-multiple, path dist/) so the files exist when the gh-release publish step lists them.
- docs/release.md: artifact list updated (windows zip assets, flow-install.sh, supported target matrix) and workflow-behavior section corrected.

## Acceptance Criteria

- Release workflow stages and uploads dist/install.sh and dist/flow-install.sh as release assets: MET (artifact + download steps verified; local build-release.sh stages both into dist/)
- Publish step downloads installer artifact before publishing: MET
- No changes to installer scripts or build-release.sh behavior: MET

## Evidence

- bash -n scripts/install.sh, bash -n flow-install.sh: pass
- Dry-run matrix (FLOW_INSTALL_DRY_RUN=1) for linux/amd64, darwin/amd64, darwin/arm64, windows/amd64, windows/arm64 via scripts/install.sh 0.2.0: all pass; linux/arm64 correctly rejected
- End-to-end: bash ./scripts/build-release.sh linux amd64 -> staged dist/install.sh and dist/flow-install.sh; then FLOW_INSTALL_DIR=/tmp/flow-e2e-install bash dist/install.sh -> downloaded v0.11.0 linux/amd64, sha256 verified, installed; /tmp/flow-e2e-install/flow version -> 'flow 0.11.0'
- python yaml.safe_load on release.yml + assertions on new steps: pass
- GitHub API: releases/latest (v0.11.0) lists no installer assets today, confirming the gap this fix closes for future releases

## Risk

None for local workflows; CI change takes effect on the next tagged release. Until v0.11.1+ is published, the README one-liner still 404s against existing releases.