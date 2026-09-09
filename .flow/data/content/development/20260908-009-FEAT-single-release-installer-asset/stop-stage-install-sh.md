---
id: development/20260908-009-FEAT-single-release-installer-asset/stop-stage-install-sh
type: task
graph: development/20260908-009-FEAT-single-release-installer-asset
title: Stop staging dist/install.sh in build-release.sh
description: 'build-release.sh no longer stages dist/install.sh; INSTALLER_NAME removed (status: Done, commit: e8b66cb)'
tags:
    - implementation
status: Running
links:
    - node: development/20260908-009-FEAT-single-release-installer-asset/release-yml-single-installer
      context: Workflow publish list only shrinks after build staging stops producing dist/install.sh
      relationships:
        - depends-on
    - node: development/20260908-009-FEAT-single-release-installer-asset/validation-yml-cleanup
      context: Validation-cleanup steps for dist/install.sh only make sense once staging stops creating it
      relationships:
        - depends-on
    - node: development/20260908-009-FEAT-single-release-installer-asset/docs-single-installer
      context: Docs describe the single-asset pipeline, so code change lands first
      relationships:
        - depends-on
---

