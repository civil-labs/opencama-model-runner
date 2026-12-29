#!/bin/sh
# Test the worker's image:
#
#   sh apps/worker/image-test.sh IMAGE
#
# It checks its settings, holds openavmkit's license, and values a small synthetic
# county as a non-root user, with a read-only filesystem and no network.
set -eu

image=$1
here=$(cd "$(dirname "$0")" && pwd)
volume=model-runner-worker-test-$$
trap 'docker volume rm -f "$volume" >/dev/null 2>&1 || true' EXIT

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

run() {
  docker run --rm --network none --read-only --cap-drop ALL --tmpfs /tmp:size=1g \
    -v "$volume:/data" -v "$here/tests/projects.py:/tests/projects.py:ro" "$image" "$@"
}

[ "$(run id -u)" != 0 ] || fail "it runs as root"
if run touch /app/x 2>/dev/null; then fail "it can write to /app"; fi

missing=$(run python -m model_runner_worker work) && fail "it started without its settings"
case $missing in
  *"Settings missing: DATABASE_URL"*) ;;
  *) fail "it didn't say which setting is missing: $missing" ;;
esac

run sh -c 'cat .venv/lib/python3.11/site-packages/openavmkit-*.dist-info/licenses/LICENSE-AGPL' |
  grep -q "GNU AFFERO GENERAL PUBLIC LICENSE" || fail "openavmkit's license isn't in it"
run cat NOTICE | grep -q "github.com/larsiusprime/openavmkit/tree/" ||
  fail "it doesn't say where openavmkit's source is"

run python -m model_runner_worker synthetic /data --parcels 600
run python -c '
import sys
from pathlib import Path
sys.path.insert(0, "/tests")
from projects import project
from model_runner_worker.prepare import Prepared, prepare
data = Path("/data")
prepare(data / "dataset", data / "first")
settings = project(Prepared.load(data / "first"), tuning_trials=2)
(data / "settings.json").write_text(settings.model_dump_json())
'
run python -m model_runner_worker run /data/dataset /data/settings.json /data/out 2>/dev/null ||
  fail "it couldn't value the county"
run python -c '
import pandas as pd
values = pd.read_parquet("/data/out/run/predictions.parquet")["market_value"]
assert len(values) > 400 and values.notna().all(), values.describe()
' || fail "it didn't value the parcels"
echo "The worker's image works"
