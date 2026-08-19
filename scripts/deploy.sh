#!/usr/bin/env bash
# Deploy the board, then undo the three things Vercel changes behind our back.
#
# Vercel's GitHub integration is helpful in a way that is wrong for a submission: on every
# deploy it regenerates its own aliases (`priceguard-smoky`, `priceguard-git-main-*`) and it
# overwrites the GitHub repository homepage with whichever URL it generated. The submission has
# one URL, it goes in the README and on the entry form, and it must not silently become a
# hostname nobody has seen.
#
# Run this instead of `vercel deploy`. Idempotent; safe to run twice.
set -euo pipefail

CANONICAL="trypriceguard.vercel.app"
REPO="ashutosh887/priceguard"
HOMEPAGE="https://${CANONICAL}"

cd "$(git rev-parse --show-toplevel)"

echo "==> checks before anything is published"
npx tsc --noEmit
npx vitest run --silent
npm run preflight

echo "==> deploying to production"
DEPLOY_URL=$(vercel deploy --prod --yes 2>&1 | grep -oE 'https://[a-z0-9.-]+\.vercel\.app' | head -1)
if [ -z "${DEPLOY_URL}" ]; then
  echo "could not read a deployment URL back from vercel; nothing was aliased." >&2
  exit 1
fi
echo "    ${DEPLOY_URL}"

echo "==> pointing ${CANONICAL} at it"
vercel alias set "${DEPLOY_URL#https://}" "${CANONICAL}" >/dev/null

echo "==> removing the aliases Vercel regenerates"
# Not failures if absent: they only exist when the Git integration created them this run.
for stray in priceguard-smoky.vercel.app priceguard-git-main-ashutosh-887.vercel.app; do
  vercel alias rm "${stray}" --yes >/dev/null 2>&1 && echo "    removed ${stray}" || true
done

echo "==> re-asserting the GitHub homepage Vercel overwrites"
gh repo edit "${REPO}" --homepage "${HOMEPAGE}" >/dev/null

echo "==> verifying what a visitor actually gets"
STATUS=$(curl -s -o /tmp/pg-deploy-check.html -w '%{http_code}' -L "${HOMEPAGE}?cb=$(date +%s)")
BYTES=$(wc -c < /tmp/pg-deploy-check.html | tr -d ' ')
if [ "${STATUS}" != "200" ]; then
  echo "    ${HOMEPAGE} returned ${STATUS}, not 200." >&2
  echo "    If it is a 302 to vercel.com/sso-api, Deployment Protection is back on:" >&2
  echo "    Project Settings -> Deployment Protection -> Vercel Authentication -> Disabled." >&2
  exit 1
fi
if ! grep -q 'PriceGuard' /tmp/pg-deploy-check.html; then
  echo "    ${HOMEPAGE} answered 200 but does not contain the board." >&2
  exit 1
fi

echo
echo "    live: ${HOMEPAGE}  (${STATUS}, ${BYTES} bytes)"
echo "    homepage + alias re-asserted. One URL, no strays."
