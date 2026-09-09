---
id: development/20260908-007-REFACTOR-single-installer-source/refactor-notes
type: note
graph: development/20260908-007-REFACTOR-single-installer-source
title: Single installer source of truth
description: 'Behavior-preserving refactor: flow-install.sh is now generated from scripts/install.sh by scripts/gen-flow-install.sh'
tags:
    - refactor
links:
    - node: development/20260908-007-REFACTOR-single-installer-source/refactor-single-source
      context: Note records the refactor structure and preserved behavior for the single-source task
      relationships:
        - relates-to
---

## Preserved Behavior

- Published release assets stay exactly the same names: dist/install.sh and dist/flow-install.sh.
- Installer logic, CLI arguments, env overrides, and dry-run behavior are unchanged.
- The README one-liner contract (releases/latest/download/flow-install.sh) is unchanged.

## Structural Changes

- scripts/install.sh is now the single source of truth for installer logic.
- New scripts/gen-flow-install.sh generates the end-user-facing flow-install.sh from it: replaces the source shebang with a GENERATED-FILE header and rewrites the two maintainer-facing error messages (install.sh accepts... / install.sh installs published releases...) to their flow-install.sh equivalents.
- The generator hard-fails if the source shebang moves or the message markers disappear, and post-checks the output (bash -n, rewritten messages present, no leftover maintainer wording using a (^|[^-])install\.sh pattern that excludes the flow- prefix).
- scripts/build-release.sh stages dist/flow-install.sh via the generator instead of copying the tracked root file.
- Tracked root flow-install.sh removed (git rm); /flow-install.sh is git-ignored as generated output.
- installer-validation.yml now generates dist/flow-install.sh and runs it through the same syntax + dry-run matrix as scripts/install.sh, closing the CI validation gap for the root installer.
- Docs updated: docs/release.md (generated-file note), docs/architecture.md (installer provenance).

## Why

The two scripts were previously near-identical hand-maintained copies that had already drifted in error-message wording, and CI validated only scripts/install.sh. A future fix could land in one and not the other.