#!/usr/bin/env bash
# Recapture every terminal transcript the site prints.
#
# These were hand-captured once and then went stale, which is the exact failure this project is
# about: an artifact that looks fine and is wrong. On 20 Aug the committed preflight transcript was
# still telling every visitor to /cli that the README claimed 870 tests against a suite of 954, so
# the deployed page was reporting a failure the repository had already fixed.
#
# Run this after anything that changes CLI output or the test count, then commit the .txt files.
# `npm run preflight` fails if a transcript disagrees with the live suite.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
OUT="src/site/transcripts"

# Colour is part of the evidence: src/site/ansi.ts turns the escape codes back into spans.
export FORCE_COLOR=3

cap() {
  local name="$1"; shift
  printf '  %-16s' "${name}"
  # A non-zero exit is expected from several of these: a staged break should fire the watcher.
  set +e
  "$@" > "${OUT}/${name}.txt" 2>&1
  local code=$?
  set -e
  printf 'exit %s  %s bytes\n' "${code}" "$(wc -c < "${OUT}/${name}.txt" | tr -d ' ')"
}

echo "==> recapturing transcripts into ${OUT}"
cap test           npx vitest run --reporter=default
cap watch-break    npx tsx src/cli/watch.ts --break rows-halved
cap watch-help     npx tsx src/cli/watch.ts --help
cap replay         npx tsx src/cli/replay.ts
cap preflight      npx tsx src/cli/preflight.ts
cap capture-help   npx tsx src/cli/run.ts --help
cap heal-help      npx tsx src/cli/heal.ts --help
cap import-help    npx tsx src/cli/import.ts --help

echo "==> board, which serves rather than exits, so its banner is captured and the server killed"
npx tsx src/cli/board.ts --root fixtures/live > "${OUT}/board-run.txt" 2>&1 &
BOARD_PID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do
  grep -q '127.0.0.1' "${OUT}/board-run.txt" 2>/dev/null && break
  sleep 0.4
done
kill "${BOARD_PID}" 2>/dev/null || true
wait "${BOARD_PID}" 2>/dev/null || true
printf '  %-16sexit 0  %s bytes\n' board-run "$(wc -c < "${OUT}/board-run.txt" | tr -d ' ')"

echo
echo "    Recaptured. Review the diff, then commit the .txt files with whatever changed the output."
