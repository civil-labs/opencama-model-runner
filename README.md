# OpenCAMA Model Runner

A shared web app for valuing parcels with
[openavmkit](https://github.com/larsiusprime/openavmkit), starting from a
[Civil OS](https://github.com/civil-labs/civil-os) modeling dataset.

It's being built. The prototype's spec is in
[`docs/prototype/spec.md`](docs/prototype/spec.md), and its plan is in
[`docs/prototype/plan.md`](docs/prototype/plan.md).

## Running it

You need a civil-os instance on v0.11.0 or later. Copy `.env.example` to `.env`, fill
it in, then:

```sh
docker compose up --build --wait
```

The backend is at <http://localhost:4320>. There's no page there yet.

### With a made-up county

The `demo` profile adds an identity provider, and a stand-in for civil-os with one
synthetic dataset. It needs no settings:

```sh
docker compose --env-file .env.demo --profile demo up --build --wait
```

Sign in as `alex@example.com` or `sam@example.com`, with the password
`demo-password`. All of this is public and made up, so never use it anywhere else.

## Working on it

[mise](https://mise.jdx.dev) installs the right Node, pnpm, Python and uv. The
backend's tests need Docker.

```sh
pnpm install
pnpm typecheck && pnpm lint && pnpm test && pnpm build
```

[`apps/worker`](apps/worker/README.md) has its own commands. After changing:

- **the project settings**, run `pnpm schema:export`
- **the database schema**, run `pnpm --filter @model-runner/backend db:generate`

## Known limitations of the prototype

- **Sales that cover several parcels aren't used.** One price covers all of the
  parcels, and the prototype doesn't split it. A later version will handle these
  sales properly.
- **Everyone who can sign in sees every project.** Only a project's owner can
  change it. Finer-grained authorization is planned.
