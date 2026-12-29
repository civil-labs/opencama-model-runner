# OpenCAMA Model Runner

A shared web app for valuing parcels with
[openavmkit](https://github.com/larsiusprime/openavmkit), starting from a
[Civil OS](https://github.com/civil-labs/civil-os) modeling dataset.

In the browser, a modeler:

1. starts a project from a civil-os dataset
2. sorts its parcels into model groups
3. chooses which sales count, and reviews the ones openavmkit flags
4. compares the office's existing values with sales
5. picks each model's variables
6. runs the models
7. sees how the models did, and the values on a map

Colleagues can open the project to look, and duplicate it to work on a copy of their own.

This is a prototype. Its spec is in [`docs/prototype/spec.md`](docs/prototype/spec.md),
and its plan is in [`docs/prototype/plan.md`](docs/prototype/plan.md).

## Running the demo

The demo needs only Docker, with 4 GB of memory for the worker. It has a made-up county,
an identity provider, and a stand-in for civil-os:

```sh
docker compose --env-file .env.demo --profile demo up --build --wait
```

Sign in as `alex@example.com` or `sam@example.com`, with the password
`demo-password`. All of this is public and made up, so never use it anywhere else.

It's at <http://localhost:4320>, and also uses port 4390. To remove it and its data:

```sh
docker compose --env-file .env.demo --profile demo down -v
```

## Connecting a civil-os instance

1. **Check the instance.** It must be on v0.11.0 or later. Only one that runs civil-os's
   job-runner can make new datasets. To compare the office's existing values with sales,
   use a dataset made with a valuation.
2. **Add a client for Model Runner** to the identity provider that civil-os uses:
   - confidential, with the authorization code flow and refresh tokens
   - with the redirect URI `<APP_URL>/api/auth/callback`
   - allowed to ask for access tokens with civil-os's audience
3. **Add the client's ID** to the ones civil-os's gateway allows.
4. **Copy `.env.example` to `.env`** and fill it in. The identity provider's address isn't
   a setting, because civil-os gives it.
5. **Start it:**

   ```sh
   docker compose up --build --wait
   ```

The backend must be able to reach the gateway, the identity provider, and the storage
that civil-os's download links point to. Datasets are read with the signed-in person's
own access.

## Settings

Settings are environment variables, checked at startup. A missing or wrong one stops the
app, and the message names it.

**Backend**

| Setting | Default | What |
|---|---|---|
| `APP_URL` | Required | Where people reach the app. With `https`, its cookies are `Secure` |
| `DATABASE_URL` | Required | Postgres, as the role `model_runner_backend` |
| `VOLUME_PATH` | `/data` in the image | The folder shared with the workers |
| `SESSION_KEY` | Required | Encrypts tokens in the database: 32 random bytes in base64. Changing it signs everyone out |
| `CIVIL_OS_URL` | Required | civil-os's gateway |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | Required | Model Runner's client |
| `OIDC_SCOPE` | `openid profile email offline_access` | What to ask the identity provider for. It may need more to add civil-os's audience |
| `BASEMAP_STYLE_URL` | Required | A MapLibre style |
| `BASEMAP_ORIGINS` | None | Other places the style's tiles, fonts and icons come from, separated by commas |
| `PORT` | `4320` | |

**Worker**

| Setting | Default | What |
|---|---|---|
| `DATABASE_URL` | Required | Postgres, as the role `model_runner_worker` |
| `VOLUME_PATH` | `/data` in the image | The folder shared with the backend |

**Database setup** is `node dist/setup.js` in the backend's image. Run it before starting
a new version.

| Setting | Default | What |
|---|---|---|
| `MIGRATOR_DATABASE_URL` | Required | Postgres, as the role that owns the tables |
| `BACKEND_DATABASE_PASSWORD`, `WORKER_DATABASE_PASSWORD` | Left as they are | The passwords to give the other two roles |

**Logging,** for all three. Logs are OpenTelemetry's, as JSON lines on standard output, so
an OpenTelemetry Collector's `otlp_json_file` receiver reads them as they are.

| Setting | Default | What |
|---|---|---|
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `LOG_FORMAT` | `otlp` | `pretty` prints readable lines instead |
| `OTEL_LOGS_EXPORTER` | `otlp/stdout` | `otlp` sends logs to a collector, and `none` turns them off |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OpenTelemetry's | Where `otlp` sends them |

`compose.yaml` fills in the database, volume and basemap ones. Its database passwords are
for local use only. Set `MIGRATOR_DATABASE_PASSWORD`, `BACKEND_DATABASE_PASSWORD` and
`WORKER_DATABASE_PASSWORD` for anything else.

## Working on it

[mise](https://mise.jdx.dev) installs the right Node, pnpm, Python and uv. The
backend's tests need Docker, and use the worker's Python packages.

```sh
pnpm install
uv sync --project apps/worker
pnpm typecheck && pnpm lint && pnpm test && pnpm build
```

`pnpm --filter @model-runner/frontend dev` serves the frontend at
<http://localhost:3020>, reloads it as you change it, and passes `/api` to a backend on
port 4320. Start that backend with `APP_URL=http://localhost:3020`. It needs DuckDB's
spatial extension: run `node install-spatial.mjs` in `apps/backend` once.

`pnpm e2e` goes through the demo in a browser as two people, then reads its logs with an
OpenTelemetry Collector. Run `pnpm --filter @model-runner/e2e exec playwright install
chromium` once first. It takes several minutes, and needs ports 4320 and 4390.

[`apps/worker`](apps/worker/README.md) has its own commands. After changing:

- **the project settings**, run `pnpm schema:export`
- **the database schema**, run `pnpm --filter @model-runner/backend db:generate`

## Known limitations of the prototype

- **Sales that cover several parcels aren't used.** One price covers all of the
  parcels, and the prototype doesn't split it. A later version will handle these
  sales properly.
- **Everyone who can sign in sees every project.** Only a project's owner can
  change it, even if civil-os wouldn't let them download that dataset themselves.
  Finer-grained authorization is planned.
- **Only legal neighborhoods can be used,** not ones drawn for modeling.
- **A parcel whose buildings have no recorded size gets no value.** The Data step counts
  these parcels.
- **Values are for whole parcels.** There are no separate land values.
- **Runs can't be compared with each other,** or sent back to civil-os. Their values can
  be downloaded as CSV or Parquet.
- **Maps and group previews are tested for speed with 10,000 parcels.** Larger counties
  may be slower, and may need more than the 4 GB of memory that `compose.yaml` gives a
  worker.
- **Users can only be disabled in the database,** by setting `status` to `disabled` in
  the `users` table.
