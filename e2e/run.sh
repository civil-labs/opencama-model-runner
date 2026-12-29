#!/bin/sh
# Go through the demo in a browser, then read its logs with an OpenTelemetry Collector:
#
#   sh e2e/run.sh
#
# It has a Compose project of its own, which it removes with its data afterwards. It needs
# ports 4320 and 4390. Set E2E_BUILD=no to use the images that are there already.
set -eu

cd "$(dirname "$0")"
# These come before the ones in .env.demo.
export LOG_FORMAT=otlp DEMO_PARCELS="${DEMO_PARCELS:-2000}"

compose() {
  docker compose -p model-runner-e2e -f ../compose.yaml --env-file ../.env.demo --profile demo "$@"
}
cleanup() {
  status=$?
  if [ "$status" != 0 ]; then compose logs --tail 50 >&2 || true; fi
  compose down -v >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

if [ "${E2E_BUILD:-yes}" = no ]; then build=--no-build; else build=--build; fi
compose up "$build" --wait
pnpm exec playwright test "$@"
