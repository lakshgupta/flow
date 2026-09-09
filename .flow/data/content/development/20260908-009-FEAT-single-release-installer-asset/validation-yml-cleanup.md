---
id: development/20260908-009-FEAT-single-release-installer-asset/validation-yml-cleanup
type: task
graph: development/20260908-009-FEAT-single-release-installer-asset
title: Remove dist/install.sh steps from installer-validation.yml
description: 'Remove dist/install.sh staging and validation steps from installer-validation.yml (status: Done, commit: d5bdb60)'
tags:
    - implementation
status: Done
links:
    - node: development/20260908-009-FEAT-single-release-installer-asset/validate-single-asset
      context: Staging and workflow checks run after all code and workflow edits
      relationships:
        - depends-on
---

