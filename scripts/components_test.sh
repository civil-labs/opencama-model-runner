#!/bin/sh
# Tests for components.sh. Run from anywhere: sh scripts/components_test.sh
set -eu

dir=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
failed=0

# expect CASE WANT: compare components.sh's output, joined by spaces, with WANT.
expect() {
  got=$(sh "$dir/components.sh" "$work" | tr '\n' ' ' | sed 's/ $//')
  if [ "$got" != "$2" ]; then
    echo "FAIL [$1]: got '$got', want '$2'"
    failed=1
  fi
}

expect "empty" 'node=false worker=false services=[]'

mkdir -p "$work/apps/frontend" "$work/apps/backend" "$work/apps/worker"
expect "folders without files" 'node=false worker=false services=[]'

touch "$work/package.json"
expect "workspace only" 'node=true worker=false services=[]'

touch "$work/apps/worker/pyproject.toml" "$work/apps/worker/Dockerfile"
expect "worker with an image" 'node=true worker=true services=["worker"]'

touch "$work/apps/frontend/Dockerfile" "$work/apps/backend/Dockerfile"
expect "everything" 'node=true worker=true services=["frontend","backend","worker"]'

if [ "$failed" -ne 0 ]; then
  exit 1
fi
echo "components.sh: all cases pass"
