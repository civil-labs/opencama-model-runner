# Plan: Model Runner prototype

Builds [`spec.md`](spec.md). Due 2026-12-29.

Every PR branches from `main`, never from another PR, so each step waits for the one
before it to merge. PRs in a step marked **together** can be open at once.

## Build order

0. **This plan,** and removing the `frontend` image from the CI scripts and setup
   doc, because the backend's image now holds the frontend.
1. **Prove openavmkit first.** A synthetic dataset generator (2,000 parcels, known
   prices, awkward cases), the worker's mapping from civil-os's files, and one full
   run from the command line.
   - Done when the median ratio is between 0.90 and 1.10, contributions are written,
     and cancelling works. If openavmkit misbehaves, we find out before building any
     pages.
2. **Foundation.** The pnpm workspace, the settings schema in `packages/contracts`,
   Drizzle tables and roles, both Dockerfiles, `compose.yaml`, and OTLP JSON logs.
3. **Together, after 2:**
   - **Worker jobs:** the queue, leases, child processes, progress, cancelling, the
     three job kinds, and run files.
   - **Sign-in and civil-os:** OIDC, sessions, disabled users, downloading datasets,
     and the demo's stand-in for civil-os with a test IdP.
   - **Frontend shell:** Record Keeper's layouts, the step sidebar and the map
     component, served by Hono.
4. **Data and Model groups.** Projects, importing, DuckDB queries, tiles, and the
   live preview. The speed target is checked here, and missing it means switching to
   PostGIS.
5. **Together, after 4:**
   - **Sales and Evaluate:** sale codes, the funnel, flags, keep and exclude, and the
     ratio study.
   - **Variables, Models and Results:** field lists, runs, live progress, the value
     map, and downloads.
6. **Finish.** Duplicating a project, the browser test of the whole success test, the
   collector test, the README, then a run against a real civil-os instance.
7. **Last, if there's time:** deploying to a cluster, with its own spec where
   deployments are kept.

## If time runs short

- **The demo path** is steps 0 to 6 with default settings: import, groups, check
  sales, run, and the results map.
- **Cut in this order:** cluster deployment, CSV and Parquet downloads, the sales map,
  suggested groups, then the time adjustment display. The README lists anything cut,
  and it's added after the demo.
- **Never cut:** the owner-only rule, tokens staying in the backend, and the tests for
  the job queue and the openavmkit mapping.

## Checks

Each PR carries its own tests from the spec's [Testing](spec.md#testing) section.
Step 6 goes through all ten
[acceptance criteria](spec.md#acceptance-criteria) and reports any that fail.

## Needed before step 6

- A confidential IdP client for Model Runner, with its ID in the gateway's allowed
  list.
- A civil-os dataset made with a valuation to compare against.

Without them, the demo uses synthetic data.
