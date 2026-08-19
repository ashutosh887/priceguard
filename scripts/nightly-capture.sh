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
#
# After the watchers, two optional steps move the night somewhere it survives: `--push` puts the
# captures in MongoDB, which is where they outlive Bright Data's 16-day deletion and this laptop,
# and `--record-night` puts the verdicts in the event ledger. Until that second step existed, the
# entire operational history of this system was this log file — which is gitignored.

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
  WATCH_EXIT=0
  echo "=== watchers quiet"
else
  WATCH_EXIT=$?
  echo "=== watcher exit ${WATCH_EXIT} — see above (1 = extraction break, 3 = implausible value)"
fi

# `npm run archive` is the one command here that needs MONGODB_URI, and it exits 2 rather than
# failing when it is unset — a machine with no archive configured still captures and still watches.
# Every code is reported and none of them abort the night: this runs unattended, and a script that
# dies on "nothing to move" stops archiving on the first quiet evening.
archive_step() {
  local label="$1"
  shift
  local code=0
  npm run --silent archive -- "$@" || code=$?
  case "${code}" in
    0) echo "=== ${label}: done" ;;
    1) echo "=== ${label}: nothing to move" ;;
    2) echo "=== ${label}: no archive configured — tonight lives on this disk only" ;;
    3) echo "=== ${label}: DISAGREEMENT, nothing was overwritten. Same capture id, different bytes:" \
            "either the capture pipeline rewrote history or two machines share a --label." ;;
    *) echo "=== ${label}: exit ${code}" ;;
  esac
}

# Captures first, then the verdicts about them, so a night is never in the ledger without the
# evidence it was read from.
archive_step "archive --push" --push
archive_step "archive --record-night" --record-night --exit-code "${WATCH_EXIT}"

echo "=== $(date -u +%Y-%m-%dT%H:%M:%SZ) done"
