#!/bin/sh
# Project dependency setup can be added here after review.
set -eu
cd "$(git rev-parse --show-toplevel)"
git check-ignore --quiet -- .audit/orca-setup-probe
