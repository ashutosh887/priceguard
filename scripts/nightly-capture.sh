#!/usr/bin/env bash
#
# One night's capture. This is the whole scheduler — there is no scheduling UI, by choice.
#
# Why it matters that this runs on separate nights rather than four times in one evening:
# the rolling baseline describes what a *normal* night looks like for a collector, and its
# usefulness comes from the variation between nights. The synthetic corpus this detector was
# tuned against carries about 3.6% night-to-night movement in mean price. Four captures taken
# twenty minutes apart carry roughly none, which produces a baseline with a standard deviation
# near zero — and a detector that then fires on the first genuine overnight price move.
#
# So a missed night is not recoverable by capturing twice the next day.

set -euo pipefail

cd "$(dirname "$0")/.."

mkdir -p logs
exec >>"logs/nightly-$(date -u +%Y-%m).log" 2>&1

echo "=== $(date -u +%Y-%m-%dT%H:%M:%SZ) starting nightly capture"

# --go is required or this prints a plan and exits 0, which would look like success forever.
npm run --silent capture -- --go

# Non-zero from the watcher means a break was detected. That is information, not a failure,
# so it must not abort the script or the log ends at the first interesting night.
if npm run --silent watch:once; then
  echo "=== watchers quiet"
else
  echo "=== watcher exit $? — see above (1 = extraction break, 3 = implausible value)"
fi

echo "=== $(date -u +%Y-%m-%dT%H:%M:%SZ) done"
