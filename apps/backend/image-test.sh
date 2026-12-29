#!/bin/sh
# Test the backend's image against a real Postgres:
#
#   sh apps/backend/image-test.sh IMAGE
#
# It sets up the database, starts with a read-only filesystem, answers its health
# check, serves the frontend, stops when told to, and has DuckDB's spatial extension.
set -eu

image=$1
name=model-runner-backend-test-$$
postgres=$name-postgres

cleanup() {
  docker rm -f "$name" "$postgres" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() {
  echo "FAIL: $1" >&2
  docker logs "$name" >&2 2>&1 || true
  exit 1
}

wait_for() {
  what=$1
  shift
  for _ in $(seq 1 60); do
    if "$@" >/dev/null 2>&1; then return; fi
    sleep 0.5
  done
  fail "$what"
}

docker network create "$name" >/dev/null
docker run -d --name "$postgres" --network "$name" -e POSTGRES_PASSWORD=migrator \
  -e POSTGRES_DB=model_runner postgres:18-alpine >/dev/null
# Over TCP: while it's initializing, it answers on its socket only.
wait_for "Postgres didn't start" docker exec "$postgres" pg_isready -h 127.0.0.1 -U postgres

for _ in first second; do
  docker run --rm --network "$name" --read-only \
    -e MIGRATOR_DATABASE_URL="postgres://postgres:migrator@$postgres/model_runner" \
    -e BACKEND_DATABASE_PASSWORD=backend \
    "$image" node dist/setup.js >/dev/null || fail "setting up the database"
done

if docker run --rm --read-only "$image" >/dev/null 2>&1; then
  fail "it started without its settings"
fi

docker run -d --name "$name" --network "$name" --read-only --cap-drop ALL \
  -e DATABASE_URL="postgres://model_runner_backend:backend@$postgres/model_runner" \
  -e APP_URL=http://localhost:4320 \
  -e SESSION_KEY="$(head -c 32 /dev/zero | base64)" \
  -e CIVIL_OS_URL=https://civil-os.example.com \
  -e OIDC_CLIENT_ID=model-runner -e OIDC_CLIENT_SECRET=secret \
  -e BASEMAP_STYLE_URL=https://tiles.example.com/style.json \
  "$image" >/dev/null
healthy() { [ "$(docker inspect -f '{{.State.Health.Status}}' "$name")" = healthy ]; }
wait_for "it isn't healthy" healthy

[ "$(docker exec "$name" id -u)" != 0 ] || fail "it runs as root"
docker exec "$name" sh -c 'touch /data/x && rm /data/x' || fail "it can't write to the volume"
if docker exec "$name" sh -c 'touch /app/x' 2>/dev/null; then fail "it can write to /app"; fi

# The page, the script it names, both kinds of 404, and their headers.
docker exec "$name" node --input-type=module -e '
  import assert from "node:assert/strict"
  const get = (path) => fetch(`http://127.0.0.1:4320${path}`)
  const page = await get("/projects/1/sales")
  const html = await page.text()
  assert.equal(page.status, 200)
  assert.equal(page.headers.get("cache-control"), "no-cache")
  assert.match(page.headers.get("content-security-policy"), /default-src .none.; script-src .self./)
  const files = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(([, path]) => path)
  assert.ok(files.some((f) => f.endsWith(".js")) && files.some((f) => f.endsWith(".css")), html)
  for (const path of files) {
    const file = await get(path)
    assert.equal(file.status, 200, path)
    assert.match(file.headers.get("cache-control"), /max-age=31536000, immutable/)
  }
  assert.equal((await get("/assets/none.js")).status, 404)
  assert.equal((await get("/api/none")).status, 404)
' || fail "it doesn't serve the frontend properly"

docker run --rm --network none --read-only "$image" node --input-type=module -e '
  import { DuckDBInstance } from "@duckdb/node-api"
  const db = await DuckDBInstance.create(":memory:", {
    extension_directory: process.env.DUCKDB_EXTENSIONS,
  })
  const connection = await db.connect()
  await connection.run("load spatial")
  await connection.run("select ST_AsMVTGeom(ST_Point(1, 1), ST_Extent(ST_MakeEnvelope(0, 0, 9, 9)))")
' || fail "DuckDB's spatial extension isn't in the image"

docker stop -t 10 "$name" >/dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' "$name")" = 0 ] || fail "it didn't stop cleanly"
docker logs "$name" | grep -q '"model_runner.stopping"' || fail "it didn't log that it stopped"
echo "The backend's image works"
