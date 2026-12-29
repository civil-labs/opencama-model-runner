# Plan: Model Runner prototype

| | |
|---|---|
| **Implements** | [`spec.md`](spec.md) (accepted in `43d7a11`, #1). It has no intent. |
| **Author** | Claude (drafted for Jackson, owner / approving engineer) |
| **Date** | 2026-12-28. The prototype is due 2026-12-29. |
| **Status** | Draft. Accepted when merged. |

## Ground rules

- **Branches and PRs.** The work lands in ten PRs. Each is branched from `main`
  after the PRs it needs have merged, never from another PR's branch. The agent
  never pushes to `main`. The owner merges each PR.
- **Each step is one commit** with a conventional-commit message. Every commit
  passes the checks for the apps it touches, and carries its own tests.
- **Plan and code stay in sync.** If implementation departs from this plan,
  `plan.md` is updated in the same commit. If the departure changes the spec, the
  agent stops and asks the owner first.
- **Verification before "done".** Each PR's checks are run locally, and their
  output goes in the PR description.
- **Generated files are never edited by hand:** Drizzle's migrations, the exported
  JSON Schema, the route tree and the lockfiles.
- **Migrations:** the agent changes `schema.ts` and runs `drizzle-kit generate`.
  The owner reviews the SQL in the PR.
- **openavmkit is never patched.** A problem in it is worked around in the worker
  or reported upstream.
- **Synthetic data only.** No customer or deployment is named in the repo, commits
  or PRs.
- **Code adapted from OAK box or Roll Reviewer** keeps its copyright notice.

## Environment

- **Checks:** `pnpm typecheck`, `lint`, `test` and `build` at the root. In
  `apps/worker`: `uv run ruff check`, `ruff format --check`, `pyright` and
  `pytest`. CI already runs these once each app exists.
- **Compose:** tests use their own project, `docker compose -p model-runner-e2e`,
  taken down with `down -v`. The default project is never taken down.
- **Ports:** backend 4320, demo IdP 4390, civil-os stand-in 4391, chosen to stay
  clear of civil-os and Roll Reviewer.
- **Docker:** the build cache is pruned before the first image build of a session.

## PR overview

| PR | Branch | Title | Needs |
|---|---|---|---|
| 1 | `feat/openavmkit-pipeline` | `feat: value a civil-os dataset with openavmkit` | This plan |
| 2 | `feat/foundation` | `feat: workspace, database, images and logs` | PR 1 |
| 3 | `feat/worker-jobs` | `feat: job queue and worker` | PR 2 |
| 4 | `feat/sign-in` | `feat: sign-in and civil-os datasets` | PR 2 |
| 5 | `feat/frontend-shell` | `feat: frontend shell and map` | PR 2 |
| 6 | `feat/data-and-groups` | `feat: projects, data and model groups` | PRs 3, 4 and 5 |
| 7 | `feat/sales-and-evaluate` | `feat: sales review and ratio study` | PR 6 |
| 8 | `feat/models-and-results` | `feat: variables, models and results` | PR 6 |
| 9 | `feat/finish-prototype` | `feat: duplicate projects, and the end-to-end test` | PRs 7 and 8 |
| 10 | `docs/archive-prototype` | `docs: archive the prototype docs` | After the demo |

PRs 3, 4 and 5 can be open together, as can 7 and 8. PR 2 creates every table, so
the parallel PRs don't each add a migration. The first `feat:` merge makes
release-please propose v0.1.0. That release waits for PR 9.

## Owner decisions

The owner accepted these on 2026-12-28.

1. **A parcel whose buildings have no recorded size gets no value.** openavmkit
   treats a blank size as vacant land and erases the building (finding 1). Valuing
   it as empty land would be wrong, and inventing a size would be worse. The
   worker keeps these parcels, and their sales, out of openavmkit's input. The
   Data step counts them, and the map shows them as not valued. The spec says to
   count them, but not what value they get, so PR 1 adds this to it.
2. **The demo IdP is Dex,** the IdP civil-os uses, with two made-up users.
3. **The 10,000-parcel speed test runs locally, not in CI,** as civil-os's
   performance checks do. Shared runners are too uneven for a 300 ms limit.

## Findings from planning

Read in openavmkit at the pinned commit, `f49c618`. Findings 15 on come from
running it in PR 1.

1. **`is_vacant` is openavmkit's own.** It turns a blank finished area into 0,
   marks the parcel vacant and removes its building's characteristics. A flag from
   us would be overwritten.
2. **Contributions are written when models are finalized,** though
   `headless.run_stage` passes `do_shaps=False` there. They're CSVs in each
   model's folder, for sales and for the universe.
3. **A linear model fitted on log price writes `log_contributions_*.csv`
   instead,** in log units, and the ensemble can't use it. The worker keeps MRA
   and Multi-MRA on plain prices.
4. **An ensemble's contributions always add up,** because its base value is
   whatever is left over. Acceptance criterion 7 proves nothing for it, so the
   worker also compares that base with its members' base values, as openavmkit's
   own warning does.
5. **A sale whose parcel was built on or cleared since is left out of ratio
   studies,** but still trains models. The funnel shows it as its own line.
6. **openavmkit drops sales older than five years by itself,** by calendar year.
   The settings set `use_sales_from` from the project's window, so the two agree.
7. **Exclusions are read in both `clean` and `model`,** and `flags.parquet` has
   one row per sale and check, with `kept` and `dropped`. That covers the Sales
   step without parsing reports.
8. **LightGBM is tuned with 50 trials by default,** and `n_trials` changes that.
   Tests use fewer.
9. **It prints to standard output** as it goes. OAK box handles this by reading
   only lines that are JSON. The worker sends progress over a separate pipe
   instead, so a stray line can't be mistaken for progress.
10. **It starts processes of its own** (joblib's), so cancelling has to end the
    whole process group.
11. **The SDK needs `@connectrpc/connect` 2.x.** The backend adds `connect-node`
    as its transport.
12. **Procrastinate 3.12.0 does what the queue needs.** Tested on Postgres 18, with
    the backend and worker as separate, limited roles. A job queued from plain SQL
    ran, and a rolled-back one left nothing. Cancelling worked on a queued job and a
    running one. After a worker was killed, plain SQL found its job and marked it
    failed, and finishing that job again was refused.
13. **Its locks don't refuse a second job.** They make it wait. So "one active job of
    each kind per project" is checked by the backend, with the project's row locked.
14. **It logs job arguments and full tracebacks.** Arguments hold only our job's ID.
    Tasks catch their own errors and raise a plain one, so an openavmkit message that
    quotes property data can't reach the logs.
15. **Linear models silently lose text values that have a space or punctuation.** It
    makes a column named `neighborhood_Mill Creek`, renames it to
    `neighborhood_Mill_Creek`, and then looks for the old name. MRA ran without error
    and ignored nearly every neighborhood. The worker gives openavmkit codes with only
    letters and digits, and keeps a lookup back to the real names.
16. **Its location and area step fills every blank land area from the shape,** and
    stops if one is still blank. The worker turns that step off and does the work
    itself, leaving condos that share a shape blank.
17. **It leaves out parcels with no shape.** The spec values them, so the worker gives
    them a tiny stand-in shape. Nothing in our runs measures shapes, and their latitude
    and longitude stay blank.
18. **Its rules read a blank number as 0,** and vacant land has made-up building values.
    "Built at most 1950" would match a vacant lot. Each condition checks for blanks
    itself.
19. **A sale of a retired parcel has nothing to value,** since the parcel isn't in the
    universe. These get their own line in the funnel.
20. **It cross-validates in five folds,** so every sale gets a value from a model that
    didn't train on it. There's no separate set of test sales. `sales.parquet` gives
    each sale's fold instead.
21. **Its time index follows noise in a small group.** With 28 condo sales it brought
    prices to 0.69 of their true level, though the county's trend is a steady 4% a
    year. Repeated on random samples of house sales, one index in ten was off by at
    least 12% to 20% with 30 to 200 sales, and by 7% to 9% with 500. But not adjusting
    was typically about 9% off, so neither is always safer. The user chooses for each group, with a warning below 300 sales.
    openavmkit's own `use: false` isn't enough: it still adjusts the prices that ratio
    studies use. The worker gives a group that's off a flat index instead.
22. **Two runs on one machine slow each other down many times over,** because each
    process starts a thread for every core and they wait by spinning. The worker gives
    each process one thread. Four runs at once then took 18 to 29 seconds each.
23. **A group with too few sales is skipped,** and the rest of the run goes on. The run
    says which group has no values.

24. **A linear model stops the whole run at a number with a blank,** if any parcel
   or sale in its group has one. A blank text is a value of its own, and a blank yes
   or no is a no. A building with no year built gets an age of 0. A number that's
   blank for the whole group is dropped without a word. LightGBM takes any blanks.
25. **It makes no time index for a group with fewer than 5 sales in every period.**
    Its schedule is NaN on every day, and it uses the group's prices as they are. The
    check stores an empty index, and the Sales step says so.

## Reading the spec

Where the spec leaves room, this plan reads it as follows:

- "Up-to-date sales check" means its stored hash of dataset, groups, sale codes,
  window, decisions and time adjustment equals the project's now.
- Counting usable sales in a group's preview applies the Sales step's five rules,
  without openavmkit's flags, since no check has run yet.
- `run_models` uses the frozen settings alone, so it repeats `assemble` and
  `clean`.
- An owner's session that expires during a job doesn't stop it. Workers never use
  it.
- "A field with blanks" that linear models can't use means a number with blanks,
  counting an age whose year is unknown. Blank texts work, so one parcel without a
  neighborhood doesn't take neighborhoods away from them.
- "Any field made from" a price or value also covers an office's own number that's
  named like one, such as "Assessed value". It isn't offered.
- A parcel's "main building" when none is primary and sizes tie is the one with
  the lowest ID, so runs repeat.

## PR 1: openavmkit pipeline (`feat/openavmkit-pipeline`)

A command-line worker, with no database or web app. If openavmkit can't do what
the spec needs, this is where we find out.

**1.1 Worker project** (`build: add the Python worker`), in `apps/worker`:

- `pyproject.toml` and `uv.lock`, on Python 3.11, with openavmkit from git at the
  pinned commit.
- ruff, pyright and pytest settings, and the package `model_runner_worker`.
- A test that imports openavmkit's `headless` module and checks its commit.

**1.2 Synthetic dataset** (`test: synthetic civil-os dataset generator`), in
`apps/worker/src/model_runner_worker/synthetic`:

- Writes every file of dataset schema 1.0, and a manifest with sizes and SHA-256s.
  Also used by the demo stand-in and the speed test.
- `--parcels` (2,000 by default), `--seed` and `--outline-points`. The same seed
  gives the same files.
- Prices come from a known formula of land, size, age, quality and neighborhood,
  with noise and a time trend. True values go in a separate answers file that the
  worker never reads.
- Awkward cases: stacked condos sharing a shape; no shape; no land area; a
  building with no size; several buildings; no primary building; a parcel built on
  after its sale; a retired parcel; sales of several parcels, of part of one, and
  at zero; several codes on one sale; an office field in `properties.*`.
- Tests: the columns and types match civil-os's README, and every key resolves.

**1.3 Mapping** (`feat: map civil-os datasets to openavmkit`):

- Reads the manifest first, and refuses a schema major version other than 1.
- One function picks the versions in effect on a date. The universe uses the legal
  date, and each sale its own.
- Writes `parcels.parquet` (sorted by location, with shapes in Web Mercator and
  their bounds) and `sales.parquet`, in metric and the same for every project.
- Main building, sums, land area from the shape unless it's shared, and which
  parcels decision 1 covers.
- Counts of each problem the Data step reports.
- Tests: one per row of the spec's mapping table, and one per awkward case.

**1.4 openavmkit settings** (`feat: build openavmkit settings from a project`):

- A Pydantic `ProjectSettings` with units, time zone, valuation date, neighborhood
  source, groups, sale codes, window, decisions, time adjustment, variables and
  models.
- Writes openavmkit's input files from the prepared ones, in the project's units,
  without decision 1's parcels. Text values are codes (finding 15).
- Picks the sales that count, and gives each other sale one reason.
- Turns it into openavmkit's `settings.json`: group filters, `use_sales_from`,
  `write_flags`, `keep_file`, `invalid_key_file`, variables per engine, the three
  engines and the ensemble.
- Enrichment that would call the internet is off. A test runs with the network
  blocked.
- Tests: each condition type gives the expected filter, and the group each
  synthetic parcel gets.

**1.5 Running it** (`feat: run openavmkit in a child process`):

- A child process in its own session and folder. Progress comes over its own pipe,
  and its output goes to `log.txt`.
- Cancelling asks first, then ends the process group after 10 seconds. A child
  killed for memory gives a plain message.
- Collects the sales check: each sale's status, flags, time indexes, and the ratio
  study of existing values.
- Collects the spec's run files: values, each model's values, sales used,
  contributions with civil-os's names, and `run.json`.
- Computes the ratio study: median, COD, PRD and PRB with intervals, by group,
  model and sales set, using openavmkit's functions.
- Tests: cancelling a child that has started its own process leaves neither
  running; and each exit reason gives its message.

**1.6 Full run** (`test: value a synthetic county end to end`):

- `python -m model_runner_worker run <dataset> <settings> <out>` runs the import,
  sales check and models on 2,000 parcels.
- Checks a median ratio between 0.90 and 1.10 against the true values,
  contributions within 5% for single models, and finding 4's check for the
  ensemble.
- Records time and peak memory in the PR, and corrects this plan's findings where
  the run disagrees.

**Checks:** the worker checks. If the full run takes over five minutes in CI, it
gets a smaller county and the 2,000-parcel run stays local.

## PR 2: foundation (`feat/foundation`)

**2.1 Workspace and contracts** (`feat: pnpm workspace and project settings
schema`):

- Root `package.json` with the four scripts CI calls, `pnpm-workspace.yaml`,
  strict TypeScript, ESLint and Vitest.
- `packages/contracts`: the Zod project settings with a version number, the step
  names and job kinds.
- A saved project can have no model groups yet. A job needs at least one.
- `pnpm schema:export` writes the JSON Schema that the worker validates against. A
  test fails if the committed file is out of date, and another checks 1.4's
  Pydantic model accepts and refuses the same examples.

**2.2 Database** (`feat: database schema and roles`), in `apps/backend/src/db`:

- Every table in the spec. `jobs` has its Procrastinate job ID, unique, and its
  `traceparent` and progress.
- Constraints: issuer and subject unique; statuses and job kinds limited; one import
  per civil-os dataset.
- Procrastinate's schema as a custom Drizzle migration, so it's applied once and in
  order. A test in the worker checks that it matches the installed version's.
- The generated migration, `migrate.ts`, and `roles.sql` with the migrator,
  backend and worker roles.
- Tests on a real Postgres (testcontainers): each constraint refuses a bad row;
  the worker role can't read `users` or `sessions`, and both roles can do what they
  need in Procrastinate's tables; running setup twice changes nothing; the schema and migrations agree.

**2.3 Backend server** (`feat: backend server with OpenTelemetry logs`):

- Hono with `/api/health`, tRPC at `/api/trpc`, and Zod-checked settings that name
  what's missing.
- The logger: OTLP JSON lines to standard output, OTLP to a collector when set,
  and a readable format for development.
- One record per request, with `traceparent` continued or started. Known secret
  fields are refused by the logger's types.
- Tests: every line parses as OTLP JSON; a bad `traceparent` starts a new trace;
  no query string or header is logged.

**2.4 Worker logs** (`feat: OpenTelemetry logs in the worker`):

- The same record shape and settings, through OpenTelemetry's Python SDK, and
  Pydantic-checked configuration.
- Tests: the same examples as 2.3, and an openavmkit failure logs its type but not
  its message.

**2.5 Images and Compose** (`feat: backend and worker images, and Compose`):

- Both Dockerfiles run as a non-root user. The backend's includes DuckDB's
  `spatial` extension. The worker's includes openavmkit's license and a link to
  its source.
- `image-test.sh` for each: starts, answers its health check, writes only to the
  volume, and holds the extension or license.
- `compose.yaml`: Postgres, a one-time setup service, backend and worker.
- The worker's image runs `work`, which checks its settings, database and volume, then
  waits. PR 3 has it take jobs. Its image test values a small synthetic county with no
  network.

**Checks:** all of them, plus both image tests and `docker compose up --wait`.

## PR 3: jobs (`feat/worker-jobs`)

**3.1 Queue** (`feat: job queue with Procrastinate`):

- One backend module, `apps/backend/src/jobs`, holds every call to Procrastinate's
  SQL: `procrastinate_defer_jobs_v2`, `procrastinate_cancel_job_v1` and
  `procrastinate_finish_job_v1`. An upgrade that renames one changes only this file.
- `addJob` does the whole transaction the spec describes. `getJob` joins both tables
  and gives the spec's five states. Procrastinate's `aborted` and `cancelled` are
  both `cancelled`.
- `failLostJobs` marks jobs whose worker hasn't reported in for 60 seconds. The
  backend runs it when it reads an active job, or adds one.
- `run_models` needs the steps before it confirmed, and a sales check of the same
  inputs. A hash of what a check depends on says whether they're the same. It leaves out
  names, colors, variables and models.
- Tests: an error partway saves nothing; two requests at once add one job; cancelling a queued and a running job;
  and a lost worker's job fails with no worker left.

**3.2 Job kinds** (`feat: import, sales check and model jobs`):

- `import_dataset`, `check_sales` and `run_models`, as async Procrastinate tasks that
  start PR 1's child process, so the worker keeps reporting in while it runs.
- Progress is saved at most once a second.
- Importing runs in a child process too. A job works in `work/<job>` on the volume, not
  in `/tmp`, which counts towards the container's memory. A dataset's downloaded files
  are in `<folder>/files`, and its prepared ones in `<folder>/prepared`.
- Files are written to a temporary folder, then renamed. The database rows follow in
  one transaction, which first checks that the job is still running, so a worker
  that was given up on can't save results.
- `check_sales` saves the funnel, the flags in plain words, each group's time
  index and the existing values' ratio study.
- Tests on the real migrations, using the worker role: each kind end to end, a
  failed import that's retried, and a cancel partway.

**3.3 Worker process** (`feat: worker process`): starts Procrastinate's worker with
one job at a time and a time limit on shutdown, checks for lost jobs every 30
seconds, and joins its logs to the job's trace. Procrastinate's own logs go through
2.4's logger. Tests: stopping the worker ends the child and marks its job failed;
killing it does within 90 seconds; and no log holds more of a job than its ID. The
test that queues a job in TypeScript for a real Python worker is here too, so CI's
`check` job also installs Python and the worker's packages.

**Checks:** the worker checks, and a job run through Compose.

## PR 4: sign-in and civil-os (`feat/sign-in`)

**4.1 Demo IdP and stand-in** (`test: demo IdP and civil-os stand-in`): the `demo`
Compose profile, with Dex, two users, and a small Connect server built on
civil-os's published SDK. It answers `GetInstanceMetadata`, datasets, operations
and download URLs from a synthetic dataset, and refuses a bad token. It can be
told to return expired URLs, a wrong checksum, or `UNAVAILABLE`.

**4.2 Sessions** (`feat: OIDC sign-in and sessions`):

- `openid-client` with PKCE, `state` and `nonce`. The issuer comes from civil-os.
- Login, callback, sign-out, encrypted tokens, hashed session IDs, one refresh at
  a time per session, the disabled-user page and the `Origin` check.
- Tests against Dex: the whole flow; a reused `state`; an outside `return_to`; two
  requests refreshing at once; a failed refresh; disabling a user mid-session; a
  cross-site change.

**4.3 Access rules** (`feat: owner-only changes`): two tRPC procedures, signed in
and project owner. A test lists every mutation and fails if one that touches a
project skips the owner check.

**4.4 civil-os datasets** (`feat: list, request and download civil-os datasets`):

- Calls carry the user's token and the trace. The page can list datasets, make
  one, and follow its operation.
- Files stream to the volume with their size and SHA-256 checked, asking for new
  URLs when they expire, then `import_dataset` is queued.
- Queueing is passed in as `importDataset`, and `main.ts` connects it to PR 3's
  `addJob`, in a small PR after both.
- Tests: each fault the stand-in can produce, and that no signed URL or token
  reaches a log or response.

**Checks:** all backend checks, with Dex in testcontainers.

## PR 5: frontend shell (`feat/frontend-shell`)

**5.1 App and layout** (`feat: frontend shell`): Vite, React, StyleX, TanStack
Router and Query, and the tRPC client. Record Keeper's layouts, a project page
with the seven steps down the side, error and empty states, and the footer's
source links. A 401 goes to sign-in and comes back to the same page.

**5.2 Map** (`feat: parcel map component`): MapLibre with the basemap from config,
outlines from zoom 14 and points below, colors set by parcel ID without reloading
tiles, a legend, and selecting a parcel. Record Keeper's bounds and selection code
is adapted.

**5.3 Serving it** (`feat: serve the frontend from the backend`): the page
fallback, both 404s, caching and security headers, and the frontend built into the
backend's image. Tests run against the built image. MapLibre's worker needs its
own line in the content security policy, checked in a browser. `BASEMAP_ORIGINS`
lists any hosts the basemap uses besides its style's own, so the policy can allow
them. Zod runs without its compiled checks in the browser, which need `eval`.

**Checks:** all of them, and a look at each page in a browser.

## PR 6: projects, data and groups (`feat/data-and-groups`)

**6.1 Projects** (`feat: create and save projects`): create from a dataset, list,
open, and save with the settings version. Confirming a step, and clearing it and
later ones on a change. Tests: an out-of-date save is refused, and each kind of
change clears the right steps.

**6.2 Querying files** (`feat: query property data with DuckDB`): the one module
that uses DuckDB. Field names come from the dataset's own list, values are
parameters, and access is limited to the volume with a memory limit. Tests: rules
with quotes, unknown fields and SQL in a value, and a path outside the volume.

**6.3 Tiles** (`feat: parcel map tiles`): outlines and points behind the session,
with browser caching. `pnpm perf:tiles` measures the speed target on 10,000
parcels with detailed outlines. **If it misses, the agent stops and tells the
owner before switching to PostGIS.**

**6.4 Data step** (`feat: data step`): the projects list; choosing or requesting a dataset for a new project, import
progress, counts, field completeness, problems, and the project's units, time
zone, valuation date and neighborhoods.

**6.5 Model groups step** (`feat: model groups step`): the ordered groups and
rules, values with counts, live preview on the map, small-group checks, and
suggestions adapted from OAK box. Test: the preview and openavmkit give the same
group for every synthetic parcel, and the same sales for each group. That needs the
sale rules in SQL, so they're here too, apart from the user's own decisions on sales.

**Checks:** all of them, plus `pnpm perf:tiles`, with its figures in the PR.

## PR 7: sales and evaluate (`feat/sales-and-evaluate`)

**7.1 Sale rules** (`feat: choose which sales count`): marking codes, the window,
the five rules, and time adjustment on or off for each group, with the spec's
warning for few sales. Tests: the backend's counts match the worker's for every
rule; and the warning shows below 300 sales, and not when adjustment is off.

**7.2 Sales review** (`feat: review flagged sales`): the check job, funnel, table
and map, reasons in plain words, keep and exclude with notes, and the out-of-date
mark. The Model groups step says so if the check's own counts of parcels differ from
the preview's. Tests: Keep overrides codes and flags, but not price, several parcels or
partial transfers.

**7.3 Evaluate** (`feat: evaluate existing values`): the ratio study by group,
IAAO categories and ranges adapted from OAK box, groups under five sales not
judged, parcels left out for a missing building value, and the sales map by ratio.
A dataset with no valuation says so.

**Checks:** all of them.

## PR 8: models and results (`feat/models-and-results`)

**8.1 Variables step** (`feat: variables step`): the field table and the two lists
per group, with their defaults, and blanks marked. Test: no sale price, existing
value or field made from one can be chosen, in the page or the API.

**8.2 Models step** (`feat: run models`): models per group, starting a run with
frozen settings, live progress, cancel and the run list. Tests: the steps a run
needs; editing the project changes nothing in a finished run.

**8.3 Results step** (`feat: run results`): figures by model and group beside the
existing values, on the same sales; the value map; a parcel's details; the run's
settings; and CSV and Parquet downloads.

**Checks:** all of them, and a full run in a browser.

## PR 9: finish (`feat/finish-prototype`)

**9.1 Duplicate** (`feat: duplicate a project`): settings and sale decisions, not
runs, and never in place of the original.

**9.2 End-to-end tests** (`test: browser and collector tests`): Playwright goes
through the success test against the demo profile, as two users, and checks that
no token appears in its network log. A real OpenTelemetry Collector reads both
apps' output, and one trace ID finds a run's request and jobs. Both run in CI as a
new job.

**9.3 README** (`docs: running Model Runner`): running the demo, connecting a
civil-os instance, every setting, known limitations, and anything cut.

**9.4 Real instance** (no commit unless something needs fixing): the success test
on a real civil-os instance, then all ten acceptance criteria, with the results
reported to the owner. Nothing from that data goes in the repo.

**Needed from the owner before 9.4:** a confidential IdP client for Model Runner,
its ID in the gateway's allowed list, and a dataset made with a valuation. Without
them, the demo uses synthetic data.

## PR 10: archive (`docs/archive-prototype`)

**10.1** (`docs: archive the prototype docs`): moves `docs/prototype/` to
`docs/archive/prototype/` and fixes links to it.

**Deploying to a cluster** comes after PR 9 if there's time, with its own spec
where deployments are kept.

## If time runs short

- **Cut in this order:** cluster deployment, 8.3's downloads, 7.2's map, 6.5's
  suggestions, then showing the time index. The README lists what was cut.
- **Never cut:** 4.3's owner check, the token tests, 1.3's mapping tests and 3.1's
  queue tests.

## Acceptance criteria → steps

| Spec criterion | Where |
|---|---|
| 1. The success test | 9.2 on the demo, 9.4 on a real instance |
| 2. A second user views and duplicates | 4.3, 9.1, 9.2 |
| 3. Cancelling within 15 seconds | 1.5, 3.2 |
| 4. A killed worker's run fails within 90 seconds | 3.1, 3.3 |
| 5. Edits don't change a finished run | 8.2 |
| 6. No token reaches the browser | 4.2, 9.2 |
| 7. Contributions add up | 1.5, 1.6 |
| 8. openavmkit's license and source | 2.5 |
| 9. Disabling a user | 4.2 |
| 10. A collector reads the logs | 2.3, 2.4, 9.2 |
