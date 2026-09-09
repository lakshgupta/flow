---
id: development/20260908-006-FIX-release-installer-assets/fix-notes
type: note
graph: development/20260908-006-FIX-release-installer-assets
title: Installer assets missing from releases — root cause and fix
description: 'Root cause: build-binary artifact globs never match installer files staged in dist; fix uploads them as a dedicated artifact'
tags:
    - fix
    - release
links:
    - node: development/20260908-006-FIX-release-installer-assets/fix-installer-assets
      context: Note records root cause and fix decision for the installer-assets task
      relationships:
        - relates-to
---

## Root Cause

The README one-liner (curl .../releases/latest/download/flow-install.sh | bash) 404s because GitHub release v0.11.0 ships no installer assets at all.

Both installer scripts exist and are tracked (scripts/install.sh, flow-install.sh). scripts/build-release.sh correctly stages them into dist/ (install -m 0755 ... "$DIST_DIR/install.sh" "$DIST_DIR/flow-install.sh"). The release workflow then loses them:

1. In build-binary, the upload-artifact glob is 'dist/flow-<version>-<os>-<arch>.*' plus '...*.sha256'. This matches only the platform archive and checksum - it never matches dist/install.sh or dist/flow-install.sh. The installers are also not in the per-platform staging dir, so no other glob picks them up.
2. In publish-release, the files list includes dist/install.sh and dist/flow-install.sh, but dist/ is populated there only via download-artifact with pattern 'release-*'. Since no artifact ever contained the installers, those two paths do not exist at publish time and softprops/action-gh-release simply skips them (no error).

## Fix Decision

Make the installers flow through the artifact pipeline like everything else, without any per-matrix duplication:

- build-binary: upload a dedicated 'installers' artifact containing dist/install.sh and dist/flow-install.sh (from the linux/amd64 matrix leg only, where the frontend build already runs first and installers are staged last).
- publish-release: download-artifact with pattern 'installers' (merge-multiple) in addition to 'release-*', so dist/install.sh and dist/flow-install.sh exist when the release step runs.

This is minimal: no changes to build-release.sh, install.sh, or flow-install.sh; the local build path (build-release.sh -> dist/) and installer-validation.yml workflow are already consistent.

## Validation Performed

- bash -n on both installer scripts (syntax OK).
- Dry-run matrix for all 5 supported targets via scripts/install.sh (see task evidence).
- End-to-end: scripts/build-release.sh linux amd64 locally -> dist/install.sh and dist/flow-install.sh staged; installer run from the archive (see task evidence).
- Local bash-based YAML sanity checks on release.yml (indentation, duplicate keys, nested blocks).
- GitHub API check: releases/latest (v0.11.0) lists only platform archives + sha256 - no installer assets, confirming the missing piece.