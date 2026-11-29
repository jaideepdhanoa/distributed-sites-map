#!/usr/bin/env bash
# Private records may appear in upstream errors and failed assertions.
# Preserve exit status and machine outputs, while publishing only step outcomes.
set -eu
GITHUB_STEP_SUMMARY=/dev/null "$@" >/dev/null 2>&1
