#!/bin/sh
set -eu
cd "$(git rev-parse --show-toplevel)"
git check-ignore --quiet -- .audit/orca-setup-probe
npm ci --ignore-scripts --no-audit --no-fund
