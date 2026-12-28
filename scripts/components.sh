#!/bin/sh
# Print which parts of the app exist in a checkout, as GitHub Actions outputs:
#
#   sh scripts/components.sh [DIR]
#
# node=true|false      the pnpm workspace (package.json)
# worker=true|false    the Python worker (apps/worker/pyproject.toml)
# services=[...]       a JSON array of the apps with a Dockerfile
#
# The workflows were added before the code, so they skip what isn't there yet.
# Once an app exists, its jobs run by themselves.
set -eu

root=${1:-.}

exists() { if [ -f "$root/$1" ]; then echo true; else echo false; fi; }

services=
for service in frontend backend worker; do
  if [ -f "$root/apps/$service/Dockerfile" ]; then
    services="$services${services:+,}\"$service\""
  fi
done

echo "node=$(exists package.json)"
echo "worker=$(exists apps/worker/pyproject.toml)"
echo "services=[$services]"
