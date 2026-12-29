# Spec: Model Runner prototype

| | |
|---|---|
| **Author / product owner** | Jackson |
| **Date** | 2026-12-28 |
| **Status** | Draft. Accepted when merged. |
| **Intent** | None. Started directly from a spec brainstorm on 2026-12-28, because the prototype is needed right away. |
| **Part of** | civil-os's [assessment workflow](https://github.com/civil-labs/civil-os/blob/main/docs/assessment-workflow/intent.md) |
| **Depends on** | civil-os **v0.11.0** or later, the first release with the [modeling datasets](https://github.com/civil-labs/civil-os/blob/v0.11.0/api/proto/public/README.md#modeling-datasets) API |

Model Runner is a shared web app for valuing parcels with
[openavmkit](https://github.com/larsiusprime/openavmkit). A modeler picks a
civil-os dataset, defines model groups, reviews sales, runs models, and sees
how well the values hold up, all in the browser. This spec covers the
prototype. The order of the work goes in `plan.md`.

## Problem

Modelers run openavmkit from notebooks, on files they gather by hand, and the
results stay on their own disks. [OAK box](https://github.com/larsiusprime/oakbox)
puts a guided interface on openavmkit, but it's a desktop app for one person.
It doesn't read civil-os datasets, and colleagues can't see each other's work.

## Success test

An office modeler, using only the browser, can:

1. sign in and create a project from a civil-os dataset;
2. define model groups and see them on a map;
3. choose which sales count, and review the ones openavmkit flags;
4. check the office's existing values against sales;
5. run models, watch the progress, and cancel a run;
6. see each model's ratio study, and the values on a map.

A colleague can then open the same project and see all of it.

## Decisions

| Question | Decision |
|---|---|
| Users | Modelers in an assessment office. |
| Product design | **OAK box's step flow and choices**, unless this spec says otherwise. The code is rebuilt for a shared web app, not forked. |
| Look | **Record Keeper's plain layouts**: a navbar, a map beside a pane, and plain HTML elements. None of OAK box's wood and paper. |
| Frontend | React, TypeScript, Vite, StyleX, MapLibre, TanStack Router, TanStack Query, Zod, tRPC. |
| Backend | TypeScript, Hono, Zod, tRPC. **It also serves the built frontend,** so there's no nginx or other web server (owner, 2026-12-28). |
| Workers | Python, the only place openavmkit runs. |
| Storage | **Postgres for everything but files**, including sessions and the job queue ([Procrastinate](https://procrastinate.readthedocs.io)). There is no Valkey. Files go on a volume the backend and workers share. **Property data is only in files:** the backend queries them with [DuckDB](https://duckdb.org) ([Querying property data](#querying-property-data)). |
| Schema and migrations | **Drizzle for now** (owner, 2026-12-28). Atlas, which civil-os uses, may replace it later ([Database schema](#database-schema)). |
| Sign-in | OIDC, through the backend (the backend-for-frontend authorization code flow). |
| Sharing | **The owner edits, everyone views, anyone can duplicate** (owner, 2026-12-28). Working on one project together can come later. |
| Existing values | **A parcel's value plus its improvements'.** civil-os's parcel valuations hold the land's value only (owner, 2026-12-28). |
| Neighborhoods | **civil-os's legal neighborhoods only, for now.** Neighborhoods made for modeling, with [Land Painter](https://github.com/JohnKossa/land_painter) or another tool, come once civil-os settles the format it stores them in ([Neighborhoods](#neighborhoods)). |
| Land values | **Not in the prototype** (owner, 2026-12-28). Values are for the whole parcel, as in OAK box. |
| Finished runs | Kept in Model Runner, in a tool-neutral format, until civil-os has an API to [register them](https://github.com/civil-labs/civil-os/blob/main/docs/modeling-runs/intent.md). |
| License | **MIT** for this repo. The worker image also contains openavmkit, which is AGPL-3.0 ([Licensing](#licensing)). |

## Known limitations

The owner accepted these for the prototype on 2026-12-28. The README lists them
too.

- **Sales of several parcels are left out.** One price covers all of them, and
  the prototype has no reliable way to split it. A later version will handle
  these sales properly.
- **Everyone who can sign in sees every project,** even if civil-os's policy
  wouldn't let them download that dataset themselves. Proper authorization with
  OPA has its own intent, `docs/opa-authorization/intent.md`.

## Architecture

```
browser ──cookie──▶ backend (Hono, tRPC) ──access token──▶ civil-os gateway
                      │        │                               │
                      │        └── downloads dataset files ◀───┘ signed URLs
                      ▼
                  Postgres                shared volume
                      ▲                        ▲
                      └──── worker (Python) ───┘
                              └─ one child process per job: openavmkit
```

- **The backend never runs openavmkit.** It saves settings, queues jobs, and
  reads what workers wrote.
- **Workers never call civil-os** and never see a user's token. They work from
  files the backend has already downloaded.
- **The browser talks only to the backend**, and to the basemap host.

### Serving the frontend

The backend's image holds the built frontend, and Hono serves it from the same
origin as the API.

- **Paths:** `/api/*` is the API, sign-in, map tiles and downloads. An unknown path
  there is a 404. Everything else is a file from the build or, for the app's own
  pages, `index.html`. A missing file under `/assets/` is a 404, not the app.
- **Caching:** files under `/assets/` have a hash in their name and are cached for a
  year. `index.html` is checked on every load, so a new release shows up at once.
- **No session needed:** the frontend's files hold no data. Everything under
  `/api/` needs one, except sign-in and the health check.
- **Security headers** go on every response. They include a content security policy
  that allows only the app's own scripts, and connections only to the app and the
  basemap's hosts.
- **In development,** Vite serves the frontend and passes `/api` to the backend.

### Repository layout

| Path | What |
|---|---|
| `apps/frontend` | The React app, built into the backend's image |
| `apps/backend` | The Hono server, tRPC routers, and database migrations |
| `apps/worker` | The Python worker, managed with `uv` |
| `packages/contracts` | Zod schemas shared by the frontend and backend, including project settings |
| `compose.yaml` | The whole stack, for local use |

- **pnpm workspaces** for the TypeScript packages. `mise.toml` pins Node, pnpm,
  Python and uv.
- **The project settings schema** is exported from Zod as JSON Schema. The
  worker validates against it, so the two languages can't drift apart.
- **openavmkit is pinned by commit**, starting from the one OAK box uses
  (`f49c61892f69d9d6d3fa061510d4871fa16cc694`), on Python 3.11.

### civil-os client

The backend uses the published SDK, `@civil-labs/civil-os-api`, on **0.9.x**.
0.9.0, released with civil-os v0.11.0, is the first with the datasets and
operations APIs. Before 1.0 a new minor version can break the API, so moving past
0.9 is a deliberate change.

## Sign-in

1. An API request without a valid session gets a 401, and the frontend sends the
   browser to `/api/auth/login?return_to=<path>`.
2. The backend starts an authorization code flow with PKCE, `state` and
   `nonce`. It is a confidential client. `return_to` must be a path in this app.
3. `/api/auth/callback` exchanges the code, checks the ID token, finds the user by
   issuer and subject or creates them, and starts a session. A disabled user gets
   a page saying so, and no session.
4. The browser gets only a random session ID, in a cookie that is `HttpOnly`,
   `Secure`, `SameSite=Lax` and `Path=/`. Local HTTP development drops `Secure`.

- **The issuer isn't configured.** The backend reads it from civil-os's
  `GetInstanceMetadata`, as Record Keeper does.
- **Tokens stay in the backend**, encrypted in the `sessions` table with a key
  from the environment. Only a hash of the session ID is stored.
- **Refreshing:** the backend refreshes the access token when it's about to
  expire. Only one request per session does so at a time, because IdPs can
  rotate refresh tokens. If refreshing fails, the session ends.
- **Calls to civil-os** carry the user's access token, so civil-os applies its
  own policy.
- **Cross-site requests:** anything that changes data must have an `Origin`
  that matches the app's.
- **Sign-out** deletes the session row and the cookie.
- **Disabled users:** every request checks that the session's user is `active`. If
  not, the session is deleted and the request gets a 401. The prototype has no page
  for disabling someone: an administrator changes the status in the database.

**The civil-os instance must accept the app:** its IdP has a confidential
client for Model Runner that may ask for the gateway's audience, and the
gateway lists that client ID as allowed.

## Data model

| Table | Holds |
|---|---|
| `users` | Its own ID, issuer and subject (unique together), status (`active` or `disabled`), name, email, last sign-in |
| `sessions` | Hashed session ID, user, encrypted tokens, expiry |
| `datasets` | One row per imported civil-os dataset, by its civil-os ID: its dates, schema version, status and file location |
| `projects` | Name, owner, dataset, settings (JSON), settings version, accepted steps, the project it was duplicated from |
| `sale_decisions` | A project's keep or exclude choice for one sale, with an optional note |
| `sales_checks` | A finished sales check: the settings it ran with, its funnel, and its flagged sales |
| `runs` | A frozen copy of the settings and sale decisions, who started it, its job, timings, tool versions |
| `run_metrics` | One row per run, model, model group and sales set: the ratio study's figures |
| `jobs` | What the page shows about a job: its project, kind, progress, error and trace, and its ID in Procrastinate's queue ([Jobs](#jobs)) |

- **A dataset is imported once**, however many projects use it.
- **A run never changes** after it finishes. Editing the project later doesn't
  affect it.
- **Saves carry the settings version** they started from. An out-of-date one is
  refused, so two tabs can't overwrite each other.
- **Only the owner may change a project**, start its jobs, or cancel them. The
  backend checks this on every such call.
- **Duplicating** copies the settings and sale decisions, not the runs.
- **A user's ID is Model Runner's own,** a UUID. Projects, runs and sessions refer
  to it. The issuer and subject are used only to find the user at sign-in, so they
  can change without touching anything else.
- **IDs** in URLs are UUIDs. Parcels and sales keep their civil-os public IDs.

### Querying property data

Imported parcels and sales, and a run's values, never change, so they stay in
Parquet files instead of being copied into Postgres. DuckDB runs inside the backend
and reads the files directly. It draws the maps, previews model groups, and fills
the sales table, without Python or another server.

| Prepared file | Holds |
|---|---|
| `parcels.parquet` | One row per parcel in effect on the dataset's legal date: the fields rules can test, existing values, and shape |
| `sales.parquet` | One row per sale and parcel: price, date, codes, and characteristics at the time of sale |

- **The worker writes them** beside the dataset's own files. It sorts parcels by
  location and stores their shapes ready for map tiles, so a tile reads only a small
  part of the file.
- **A run's values** are read from its `predictions.parquet`
  ([Run files](#run-files)).
- **What people decide stays in Postgres,** such as sale decisions. The backend
  passes what a query needs from there.
- **Queries are safe to build from rules:** field names must be in the dataset's own
  list, and values are always parameters. DuckDB can read only the volume, and has a
  memory limit.
- **The image includes DuckDB's `spatial` extension.** Nothing is downloaded while
  the app runs.

**Speed target,** at 10,000 parcels with six tiles requested at once: 95% of group
previews take under 200 ms, and 95% of tiles under 300 ms, measured in the backend.
A first trial from Node met this (2026-12-28), with made-up parcels of 41 points
each. If DuckDB can't meet it in the app, the fallback is to load both files into Postgres and draw
tiles with PostGIS. All of these queries sit in one backend module, so that switch
wouldn't touch the rest of the app.

### Database schema

- **One source of truth:** the tables are defined in TypeScript with Drizzle, in
  `apps/backend/src/db/schema.ts`. The backend's queries take their types from
  it.
- **Migrations are generated,** as SQL files in `apps/backend/migrations`, by
  `drizzle-kit generate`. They're committed and reviewed, and never edited by
  hand. CI fails if the schema and the migrations disagree.
- **Applying them** is a separate step, run from the backend image before the
  backend and workers start. Neither changes the schema itself.
- **What Drizzle doesn't generate** goes in one repeatable setup script: the
  roles and their grants. Procrastinate's own tables are added by a migration that
  holds its SQL unchanged, and so are its upgrades.
- **Three roles.** The migrator owns the tables. The backend reads and writes
  rows. The worker can use only the job, dataset, sales check and run tables, and
  Procrastinate's, and can't read `sessions` or `users`.
- **The worker writes plain SQL** with psycopg and never defines tables. Its
  tests run against a database built from the real migrations, so a renamed
  column fails CI.
- **Columns or JSON:** anything queried, joined or checked is a column. Project
  settings are JSON, because they're saved and read whole. They carry a schema
  version. The backend upgrades a project's old settings when it opens it, and
  never rewrites a run's.
- **Keys:** foreign keys join the app's own tables. civil-os IDs are stored without
  them, since those records live elsewhere.
- **Room to switch to Atlas.** The migrations are plain SQL, and only the backend
  uses Drizzle, so a switch wouldn't touch the worker or the stored data.
- **Its own database.** Model Runner never connects to civil-os's.
- **During the prototype,** the migrations may be replaced and the database
  reset. From the first use on real work, they only move forward.

## Jobs

The queue is [Procrastinate](https://procrastinate.readthedocs.io), a Python job
queue that keeps everything in Postgres. It hands jobs to workers, notices lost
workers, and passes on requests to cancel. Its version is pinned.

| Kind | Does |
|---|---|
| `import_dataset` | Reads the downloaded files, and writes the prepared parcel and sales files |
| `check_sales` | Runs openavmkit's `assemble` and `clean` stages, then the ratio study of existing values |
| `run_models` | Runs `assemble`, `clean` and `model`, then saves the values and figures |

- **Adding a job** is one transaction in the backend. It locks the project's row,
  checks the rules, saves the run if there is one, calls Procrastinate's SQL function
  to queue the job, and adds the `jobs` row. If any part fails, none of it is saved.
- **Procrastinate gets only our job's ID.** The worker reads the rest from the app's
  tables, so no settings or property data reach the queue or its logs.
- **States:** `queued`, `running`, `succeeded`, `failed`, `cancelled`. They're read
  from Procrastinate's table, never copied, so the two can't disagree. Results count
  only once their job has succeeded.
- **One job at a time per worker.** More workers can be added.
- **Each job runs in its own child process and its own folder.** openavmkit
  changes the working directory and can run out of memory, so a crash fails
  that job and not the worker.
- **Every run starts from the dataset**, not from an earlier job's leftovers,
  so it can be repeated from its frozen settings alone.
- **Progress:** openavmkit reports its stage, a fraction and a message. The
  worker saves these at most once a second, and the page polls every second
  while a job is active.
- **Cancelling** a queued job takes effect at once. For a running one, Procrastinate
  tells the worker, which asks openavmkit to stop at its next step. After 10 seconds
  the worker kills the child process and anything it started.
- **A lost worker:** each worker reports in every 10 seconds. If one hasn't for 60
  seconds, its job is marked failed ("The worker stopped"). Both the backend and the
  other workers check for this, so it's noticed even with no worker left. The job
  isn't retried by itself. The user can start it again.
- **Failures** show the user a plain message. The traceback goes in the job's
  log file.
- **One active job of each kind per project.** The backend refuses a second one.
  Procrastinate's locks also stop two from running at once.

## Importing a dataset

1. The user picks a dataset from civil-os, or asks for a new one with a legal
   date, a sales start date and, optionally, a valuation to compare against. A
   new one is a civil-os operation, which the page follows until it finishes.
   An instance that can't make datasets, because it doesn't run civil-os's
   job-runner, answers `UNAVAILABLE`. The page says so.
2. The backend gets signed URLs, streams each file to the volume, and checks
   its size and SHA-256. It asks for new URLs if they expire on the way.
3. The backend queues `import_dataset`.
4. The worker checks that the schema's major version is `1`, and writes the prepared
   files to a temporary folder. It renames the folder and marks the dataset ready
   only when they're complete, so an import never looks finished when it isn't.

Failed imports say why, and can be retried.

### From civil-os to openavmkit

civil-os splits a parcel over several files, and keeps a version for each
period. openavmkit wants one row per parcel and one per sale. **The universe**
uses the versions in effect on the dataset's legal date. **A sale** uses the
versions in effect on its own date, which openavmkit prefers over today's.

| openavmkit | From the dataset |
|---|---|
| `key`, `key_sale` | `parcel_id`; `sale_id` |
| `land_class` | The land use's name |
| `neighborhood` | The parcel's legal neighborhood, in the definition the project chose ([Neighborhoods](#neighborhoods)) |
| `land_area_*` | `land_area_sq_m` |
| `latitude`, `longitude`, `geometry` | `parcel_geometry` |
| `address` | The address's formatted text |
| `bldg_type` | The main building's improvement type |
| `bldg_area_finished_*`, `bldg_units` | The sum over the parcel's buildings |
| `bldg_count` | The number of buildings |
| `bldg_year_built`, `bldg_effective_year_built` | The main building's |
| `bldg_rooms_bed`, `bldg_rooms_bath_full`, `bldg_rooms_bath_half` | The sum over the parcel's buildings |
| `bldg_quality_num`, `bldg_condition_num` | The main building's own quality and condition modifiers, or else its quality's and condition's |
| `sale_price`, `sale_date` | `transfer_amount`; `transfer_timestamp`, as a date in the project's time zone |
| `assr_market_value` | The existing value ([Evaluate](#4-evaluate)) |
| Extra fields | Each `properties.*` column, the land use type, and the improvement's names for quality and condition |

- **The main building** is the one marked primary, or else the largest.
- **Units:** civil-os stores metric. A project shows and models in imperial (the
  default) or metric units, converted once by the worker.
- **Vacant** means the parcel has no building on that date. openavmkit's own
  rule is a blank finished area, which would treat a building with no recorded
  size as vacant land. **A parcel with a building but no size on any of them gets
  no value.** It and its sales are kept out of openavmkit's input. The Data step
  counts these parcels, and maps show them as not valued.
- **Missing land area** is filled from the parcel's shape. That's wrong for condo
  units stacked on one shape, so parcels that share a shape keep a blank area.
- **A parcel with no shape** is still valued where a model allows it, and isn't
  on the map.

### Neighborhoods

The neighborhoods a model uses can come from two places:

- **Legal neighborhoods,** which civil-os keeps with the parcels. They're in every
  dataset, and the prototype uses these.
- **Modeling neighborhoods,** which a modeler draws from market evidence with Land
  Painter or another tool. civil-os plans to store them as
  [neighborhood sets](https://github.com/civil-labs/civil-os/blob/main/docs/modeling-runs/intent.md),
  in a format of its own that isn't settled yet. Using them is out of scope until
  it is, and has its own intent, `docs/neighborhood-sets/intent.md`.

So that they can be added without changing old projects or runs, the project's
settings record **where its neighborhoods come from** as well as which ones. The
only source for now is `legal`, with a neighborhood definition's ID. The worker
fills openavmkit's `neighborhood` field from that source, and nothing after that
step depends on which source it was.

## The steps

A project page has OAK box's steps down the side, one page each. Each step
shows what it will do, and what it found. The owner presses **Confirm** to
accept it. Changing a step clears its own acceptance and that of every step
after it.

| Step | From OAK box | Needs a job |
|---|---|---|
| 1. Data | 1. Inputs, much reduced | import |
| 2. Model groups | 2. Model groups | no |
| 3. Sales | 3. Sales | check sales |
| 4. Evaluate | 4. Evaluate | check sales |
| 5. Variables | 5. Variables | no |
| 6. Models | 6. Models | run models |
| 7. Results | 6. Models and 7. Report | no |

Starting a run needs steps 1, 2, 3 and 5 accepted, and an up-to-date sales
check. Evaluate can be skipped.

### 1. Data

- The dataset's dates, and its counts of parcels, buildings and sales.
- **Choices:** units, time zone, valuation date (the dataset's legal date by
  default), and which legal neighborhood definition to use.
- **How complete each field is**, for parcels and for sales.
- **Problems worth knowing:** parcels with no shape, no land area or no
  neighborhood, buildings with no size, and sales with no parcel.

### 2. Model groups

- **An ordered list of groups.** Each has a name, a color and a rule: *all of*
  or *any of* a list of conditions. A parcel goes to the first group it
  matches. The rest are **Unassigned** and get no value.
- **Conditions** test one field: is one of, isn't one of, at least, at most, is
  blank, isn't blank. Values are picked from a list with parcel counts.
- **Suggested groups** come from the words in land use and building type, using
  OAK box's rules.
- **Live preview:** each change updates the counts of parcels and of improved
  and vacant sales, and recolors the map. The backend does this with DuckDB.
- **Checks:** a group with no parcels, or with fewer than 15 usable improved
  sales, is marked. Each group has a **Model this group** box, off by default
  below 15.
- **openavmkit decides in the end.** It tags the parcels itself in each job. If
  its counts differ from the preview's, the step says so.

### 3. Sales

**Which sales count.** The user marks each of the office's sale codes as
*valid*, *invalid* or *ignored*. A sale counts when:

1. it has no invalid code, and at least one valid code if any code is marked
   valid;
2. its price is above zero;
3. it covers one parcel;
4. it transfers the whole parcel, or doesn't say how much;
5. it's within the sales window, five years before the valuation date by
   default.

**Checking them.** **Check sales** runs openavmkit's time adjustment and sales
scrutiny. Nothing is dropped without being shown. openavmkit's own settings are
used for this: `write_flags` lists every flagged sale, `keep_file` holds the
ones to keep, and `invalid_key_file` the ones to exclude.

**Reviewing them:**

- **The funnel:** all sales, then how many each rule removed, then the sales
  used, by model group.
- **A table and a map** of sales, filtered by group and status, with each
  flag's reason in plain words.
- **Keep** or **Exclude** on any sale, with an optional note. A flagged sale is
  left out unless kept. Keep also overrides the code rule, but not the rules on
  price, several parcels, or partial transfers.
- **Time adjustment** brings older prices to the valuation date. The step shows each
  group's index. It's on by default, and can be turned off **for each group**. Then
  that group's prices are used as they are, in its models and its ratio studies.
- **A warning for few sales:** a group with time adjustment on and fewer than 300 used
  sales is marked: *"This group has only 28 sales, so its price index may be following
  noise, and could be off by 10% or more. Check that the
  index looks reasonable. If it doesn't, turn time adjustment off. Older sales then
  won't reflect how prices have changed since."* It's a warning only, and doesn't stop
  the user from confirming the step.

Changing a rule or a decision marks the check **out of date**, until it's run
again.

### 4. Evaluate

The office's existing values, against what parcels sold for. This is available
when the dataset was made with a valuation.

- **What the value is:** the parcel's value, which is its land, plus the values
  of its improvements. A parcel with a building but no improvement value is left
  out of the study and counted, because its total isn't known.
- **The ratio study,** by model group: number of sales, median ratio, COD, PRD
  and PRB, with 90% intervals where openavmkit gives them.
- **Standards:** each group has an IAAO property category, *residential* by
  default. The median ratio, COD and PRB are marked met or missed against that
  category's range, taken from OAK box. PRD is shown but not judged. A group
  with fewer than 5 sales isn't judged.
- **A map** of sales colored by ratio.

### 5. Variables

- **A table of fields** the models can use, with how complete each one is and
  how many different values it has.
- **Two lists per model group,** one for linear models and one for
  machine-learning models, as in OAK box. They start with the usual fields the
  data has: land and building size, age, quality, condition, bedrooms,
  bathrooms, neighborhood and location.
- **Blanks:** linear models can't use a field with blanks. Such a field is
  marked, and left out of the linear list by default.
- Existing values and sale prices can't be chosen, because they would leak the
  answer into the model.

### 6. Models

- **Each group starts with LightGBM, MRA and Multi-MRA,** plus openavmkit's
  ensemble of them. Any can be turned off for a group.
- **Run models** queues a run, with an optional name.
- **Live progress:** the stage, the message, a bar, the time so far, and
  **Cancel**. The page can be left and reopened.
- **The run list** shows every run with its status, who started it, and when.

### 7. Results

For one finished run:

- **How the models did:** the figures from Evaluate, for each model and the
  ensemble, by group. They use predictions for sales the model didn't train on.
  The office's existing values are shown beside them, on the same sales.
- **The final values** come from the ensemble, or from the only model when
  there's just one.
- **A value map,** colored by value or by value per unit of area. Clicking a
  parcel shows its characteristics, value, existing value and sales.
- **The settings the run used,** read-only.
- **Download** the values as CSV or Parquet.

## Run files

Each finished run keeps these on the volume. They follow civil-os's workflow
intent, so they can be registered later. civil-os hasn't fixed the final
format, so publishing may need a small conversion.

| File | Holds |
|---|---|
| `run.json` | The dataset's ID, the settings, sale decisions, and the versions of Model Runner and openavmkit |
| `predictions.parquet` | Per parcel: `parcel_id`, `model_group`, `market_value` |
| `model_predictions.parquet` | The same for each model |
| `sales.parquet` | Per sale used: `sale_id`, `parcel_id`, model group, time-adjusted price, and the fold it was held out in. openavmkit holds out every sale once |
| `contributions_sales.parquet` | Per sale, for each model and the ensemble: the dollars each variable adds (SHAP values for LightGBM, the equivalent for the linear models), the base value, the prediction, and how far the sum is from it |
| `contributions_universe.parquet` | The same for every valued parcel |
| `openavmkit/settings.json` | The settings file openavmkit was given |
| `log.txt` | The job's log |

**Contributions** come from openavmkit, which writes them when it finalizes
models. The worker converts them to Parquet and renames their keys. opengrids
needs them to build comparable-sales grids later. The prototype stores them, and
doesn't show them on a page.

These files hold no copies of dataset fields, which are named by the dataset's ID.

## Maps

- **Tiles:** the backend makes vector tiles with DuckDB (`ST_AsMVT`), behind the
  session. A tile holds shapes and parcel IDs. Colors come separately, so
  changing a group doesn't reload the shapes.
- **Shapes from zoom 14.** Further out, or where a shape is too small to see,
  parcels are drawn as points. A zoom 13 tile can hold 8,000 outlines, too many to
  draw quickly.
- **Tiles are cached in the browser,** because a dataset never changes.
- **The basemap** is a MapLibre style URL from config, as in Record Keeper.

## Configuration and running it

Settings come from environment variables, checked with Zod (backend) or
Pydantic (worker) at startup: the civil-os gateway URL, client ID and secret,
scope, the app's own URL, database URL, session key, volume path and basemap
URL. A missing one stops startup, and the message names it. [Logging](#logging)
has its own settings, all optional.

- **Two images:** backend, which includes the frontend, and worker. Both run as a
  non-root user and keep nothing outside Postgres and the volume.
- **`compose.yaml`** runs them with Postgres, against any civil-os instance on
  v0.11.0 or later.
- **A demo profile** adds a stand-in for civil-os that serves a synthetic
  dataset, so the app can be developed and tested without an instance.
- **Deploying Model Runner to a cluster** is a goal after everything else here,
  and gets its own spec where deployments are kept. The images need no change
  for it, but a cluster needs a volume the backend and workers can share.

**Size:** the prototype is tested at 10,000 parcels. OAK box measured openavmkit
at 2.65 GB of memory for 50,000 parcels, so a worker gets 4 GB by default.

## Logging

The backend and worker write [OpenTelemetry](https://opentelemetry.io/docs/specs/otel/logs/data-model/)
logs, using its SDKs for Node and Python. An OpenTelemetry Collector can read them
without rules for converting fields.

- **Where they go:** standard output, one JSON object per line, in OpenTelemetry's
  own [OTLP JSON format](https://opentelemetry.io/docs/specs/otel/protocol/file-exporter/).
  Each line is written at once, so a crash doesn't lose the last ones.
- **Sending them straight to a collector** instead takes only OpenTelemetry's
  standard settings: `OTEL_LOGS_EXPORTER=otlp` and `OTEL_EXPORTER_OTLP_ENDPOINT`.
  The default is `otlp/stdout`.
- **Levels:** `LOG_LEVEL` is `debug`, `info` (the default), `warn` or `error`. For
  local development, `LOG_FORMAT=pretty` prints readable lines instead of JSON.

### What a record holds

| Field | Value |
|---|---|
| Resource | `service.name` (`model-runner-backend` or `model-runner-worker`), `service.version`, `service.instance.id` |
| Severity | OpenTelemetry's number and text: `DEBUG` 5, `INFO` 9, `WARN` 13, `ERROR` 17, `FATAL` 21 |
| Body | A short, fixed message. Anything that varies is an attribute |
| Event name | For the events below, such as `model_runner.job.finished` |
| Trace and span IDs | Those of the request or job ([Following a request](#following-a-request)) |
| Attributes | OpenTelemetry's [standard names](https://opentelemetry.io/docs/specs/semconv/) where one exists. Otherwise, names starting with `model_runner.`, such as `model_runner.job.id` |

### What is logged

| When | Level | Attributes |
|---|---|---|
| A request finishes, except health checks and the frontend's files | `INFO`, or `ERROR` for a 5xx | `http.request.method`, `http.route`, `url.path`, `http.response.status_code`, how long it took, and `user.id` once signed in |
| Someone signs in or out, is refused, or loses their session | `INFO`, or `WARN` if refused | `user.id` when known, and the reason |
| A call to civil-os fails | `WARN` | The RPC, its error code, and how long it took |
| A job is queued, starts, finishes, fails, is cancelled or loses its worker | `INFO`; `ERROR` for a failure or a lost worker | The job's ID, kind, project and run, and how long it took |
| Startup and shutdown | `INFO`, or `FATAL` if startup fails | The setting at fault, by name only |

Errors in our own code carry `exception.type`, `exception.message` and
`exception.stacktrace`.

### Following a request

- **The backend continues the caller's trace** from a valid W3C `traceparent`
  header, or starts one.
- **It passes the trace on** to civil-os in the same header, so one trace ID finds a
  request in both apps' logs.
- **A job row stores the trace** of the request that queued it, and the worker logs
  under it. One ID covers a run from the click to the result.
- **Spans are made only to supply these IDs.** Exporting traces and metrics is out
  of scope.

### What isn't in them

- **openavmkit's own output.** It prints plain text, which can quote property data,
  so it goes to the job's `log.txt` on the volume. When openavmkit fails, the log
  record has the job's ID and `exception.type` only. The message and traceback are
  in `log.txt`.
- **Secrets and personal data:** never tokens, cookies, session IDs, authorization
  codes, signed URLs, query strings, request or response bodies, names, email
  addresses or property data. `user.id` is Model Runner's own ID.

## Licensing

- **This repo is MIT** (`LICENSE`).
- **openavmkit is AGPL-3.0 or commercial.** Only the worker imports it, and it
  runs as a separate program that shares a database and files with the rest.
- **The worker image** contains openavmkit, so it's distributed under
  AGPL-3.0's terms: with its license, and a link to the exact source of
  openavmkit and the worker. The app's footer has the same link.
- **Code adapted from OAK box** (MIT) keeps its copyright notice.
- **Changes to openavmkit** go upstream. The worker doesn't patch it.

## Data and privacy

- **Only synthetic data** goes in this repo: fixtures, tests, screenshots and
  docs. That includes names of jurisdictions with real data.
- **Datasets hold no owner names,** and Model Runner doesn't ask for them.
- **Logs** never hold secrets, personal data or property data
  ([Logging](#what-isnt-in-them)).

## Testing

- **A synthetic dataset generator** writes files in civil-os's format: about
  2,000 parcels, with prices from a known formula, several sales codes, and the
  awkward cases above.
- **Worker:** the mapping to openavmkit for each awkward case, and one full
  run. Its values must have a median ratio between 0.90 and 1.10 against the
  known prices.
- **Group rules:** the preview and openavmkit's own tagging give the same
  group for every synthetic parcel.
- **Backend:** sign-in, refusing disabled users, the owner-only rule on every call that changes data,
  out-of-date saves, and adding, cancelling and losing jobs.
- **Logs:** every line the backend and worker print during their tests parses as
  OTLP JSON. None contains the tests' tokens, cookies, signed URLs, names or email
  addresses.
- **Serving the frontend:** the page fallback, both kinds of 404, caching and
  security headers, checked against the built image.
- **Speed:** group previews and tiles meet the
  [target](#querying-property-data), on 10,000 synthetic parcels with outlines as
  detailed as real ones.
- **Browser:** one test does the whole success test against the demo profile.

## Acceptance criteria

1. The success test passes against the demo profile, and against a real
   civil-os instance.
2. A second user can view the project and duplicate it. The backend refuses
   their attempts to change the original.
3. Cancelling a run stops its processes within 15 seconds. The project is
   unchanged and can run again.
4. Killing a worker during a run marks the run failed within 90 seconds.
5. Editing a project after a run changes nothing in that run's results.
6. No token reaches the browser, checked in the browser test's network log.
7. For every valued parcel, a run's contributions and base value add up to its
   prediction within 5%, openavmkit's own tolerance, or the run lists it.
8. The worker image includes openavmkit's license and a link to its source.
9. Disabling a user stops their open session at its next request, and they can't
   sign in again. Their projects and runs stay.
10. An OpenTelemetry Collector reads the backend's and worker's output with no rules
    for converting fields. Searching it for one trace ID finds a run's request and
    all its job records.

## Out of scope

- Land values, and models for vacant land on its own
- Comparing runs with each other
- Showing why a parcel got its value, from its contributions
- Sales of several parcels
- Authorization beyond "the owner edits, everyone views"
- Provisioning users with SCIM, for now. Whether Model Runner gets its own SCIM
  endpoint, or relies on
  [civil-os's](https://github.com/civil-labs/civil-os/blob/main/docs/scim/intent.md),
  is undecided. Users having their own ID and a status leaves room for either.
- Enrichment, such as Census or OpenStreetMap data
- Testing variables, the Outliers step, and choosing model engines beyond the
  three
- Printable reports
- Exporting traces and metrics, and collecting errors from the browser
- Neighborhoods made for modeling, until civil-os settles their format
  ([Neighborhoods](#neighborhoods))
- Land tables from Land Painter
- Publishing runs to civil-os
- Several people editing one project, sharing sale decisions between projects,
  and private projects
- Deleting datasets, projects or runs
