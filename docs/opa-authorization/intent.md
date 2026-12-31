# Intent: authorization through OPA

| | |
|---|---|
| **Author / product owner** | Jackson |
| **Date** | 2026-12-28 |
| **Status** | Draft, written at the owner's request. Accepted when merged. |
| **Repo** | `github.com/civil-labs/opencama-model-runner` |
| **Lines up with** | civil-os's [OPA authorization](https://github.com/civil-labs/civil-os/blob/main/docs/archive/opa-authorization/spec.md) and its [v2 intent](https://github.com/civil-labs/civil-os/blob/main/docs/opa-authorization-v2/intent.md) |

## Problem

The prototype has one rule, written into its code: a project's owner can change
it, and everyone who can sign in can see it. That leaves three gaps:

- **Offices can't set their own rules.** One may want trainees to view but not
  run models, or only senior staff to start long runs. Another may want a
  supervisor to edit anyone's project. Roles and their names differ by office,
  so they can't be hard-coded.
- **Model Runner can show data civil-os would refuse.** The backend imports a
  dataset with the token of whoever asked for it, then shows it to every user. A
  colleague whom civil-os's policy bars from that dataset can still see its
  parcels, sales and values in Model Runner.
- **Nothing records who was allowed to do what.**

civil-os and Roll Reviewer already use Open Policy Agent (OPA) for this.

## Proposed outcome

1. **Every request is checked by an OPA policy** before the backend acts on it:
   every API call, map tile and file download.
2. **The policy sees** who is calling (their identity and groups), what they
   want to do, and the facts about the project, dataset or run that matter, such
   as its owner.
3. **The default policy keeps the prototype's rule,** so an office that writes no
   policy sees no change.
4. **An office can supply its own policy** without changing or rebuilding Model
   Runner.
5. **Imported data respects civil-os.** A user civil-os wouldn't let read a
   dataset can't see it, or the projects and runs made from it, in Model Runner.
6. **Decisions are logged,** allowed and denied, with who asked and which rule
   decided.

## Constraints

- **The backend enforces it.** The frontend may hide what a user can't do, but
  that's a convenience, not protection.
- **Denied by default.** A policy that fails, or can't be reached, denies the
  request.
- **Lists are filtered,** not only single records. A user mustn't learn from a
  list, a count or an error message that a project they can't see exists.
- **Workers** act only on jobs the backend has already authorized.
- **The same conventions as civil-os** where they fit, so an office can write
  policies for both in the same style.

## Success criteria

- With no policy supplied, the prototype's authorization tests pass unchanged.
- An office can write, and test with `opa test`, a policy that lets one group
  view projects without running models, and lets another edit anyone's project.
  A browser test shows both.
- A user whom civil-os denies a dataset can't reach its projects, runs, tiles or
  downloads by any route, including a direct link.
- A broken policy never lets a request through.

## Questions for the spec

- **How OPA runs.** civil-os embeds it, which its Go code makes easy. Roll
  Reviewer calls an OPA server. Model Runner's backend is TypeScript: a server
  beside it, or the policy compiled to WebAssembly and run in the backend?
- **How to respect civil-os's rules on data already imported.** Ask civil-os with
  each user's token when they open a project, and for how long is that answer
  good? Or give the same groups to both policies and trust them to agree?
- **Losing access.** What happens to a user's own projects when civil-os stops
  letting them read the dataset?
- **Private projects.** Should an owner be able to hide a project, or share it
  with named people, and is that part of the policy or a project setting?
- **Filtering lists.** Check each row, or turn the policy into a database filter?
- **Groups.** Does the IdP put groups in the token Model Runner receives in every
  deployment?
- **Handing over a project** when its owner leaves: a policy rule, an admin
  action, or both?

## Out of scope

- Several people editing one project at the same time
- Changes to sign-in
- civil-os's own policies
