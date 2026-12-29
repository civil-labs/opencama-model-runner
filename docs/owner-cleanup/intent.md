# Intent: owners delete their own projects and runs

| | |
|---|---|
| **Author / product owner** | Jackson |
| **Date** | 2026-12-29 |
| **Status** | Draft, written at the owner's request. Accepted when merged. |
| **Repo** | `github.com/civil-labs/opencama-model-runner` |
| **Depends on** | Nothing. The app already knows who owns a project. |
| **Related** | The admin page, `docs/admin-page/intent.md` ([#21](https://github.com/civil-labs/opencama-model-runner/pull/21)), which builds on this for deleting anyone's |

## Problem

Nothing in Model Runner can be deleted. Trying things out makes a lot to delete: test
projects, copies, and runs that were superseded or went wrong.

- **Lists fill up.** Everyone sees every project, so one person's experiments are in
  everyone's way. A project's few good runs are lost among the rest.
- **The volume fills up.** Each run and sales check keeps its files for good. When there's
  no space left, everyone's imports and runs fail.

## Proposed outcome

1. **An owner can delete a run** from the list on the Models step.
2. **An owner can delete a project,** with its runs, sales checks and sale decisions.
3. **They're told what will go** before they confirm, such as "This deletes the project
   and its 12 runs".
4. **The files go too,** and the volume gets the space back.
5. **Nobody else is affected.** Projects duplicated from a deleted one stay as they are,
   and so does the dataset, which other projects may use.

## Constraints

- **Only the owner,** checked by the backend on every call, like every other change to a
  project. When authorization through OPA arrives, its default policy keeps this rule.
- **Deleting covers the database and the files.** If it stops partway, it's finished
  later. It never leaves a project or run that looks whole but has lost its files.
- **A job that's running or waiting is dealt with first.** Either it's cancelled, or the
  deletion is refused until it ends. A worker never writes results for something that's
  gone.
- **Colleagues may be looking.** Someone with a deleted project or run open gets a plain
  message, not an error page.
- **Nothing in civil-os changes.**
- **Deletions are logged** with the IDs of the person and of what they deleted, and no
  names or property data.

## Success criteria

- An owner deletes a run. Its row, figures and files are gone, and the project's other
  runs still open.
- An owner deletes a project with several runs and sales checks. Nothing of it is left in
  the database or on the volume.
- A copy made from a deleted project still opens and runs.
- The backend refuses anyone else who tries either, and the page doesn't offer it.
- A deletion interrupted by a restart is completed afterwards, with no files left behind.
- Deleting a project during a run leaves no process running and no files.

## Questions for the spec

- **Is a deletion final?** Or can it be undone for a while, during which the files still
  take up space?
- **Must some runs be kept?** Once runs are registered with civil-os, or stand behind an
  assessment roll, someone may have to show how a value was made. Records laws may also
  say how long to keep them. Should an owner be able to mark a run so that it can't be
  deleted?
- **The run behind the Results step.** Models and Results are confirmed only while there's
  a finished run of the project as it is now. If that run is deleted, do those steps stop
  being confirmed?
- **Old sales checks.** Only a project's latest one is used. Should older ones, and those
  that failed, be deleted by themselves?
- **Several at once.** Is deleting one run at a time enough, or should an owner be able to
  choose many?
- **Datasets that no project uses.** Should they go by themselves, or wait for the admin
  page? They can be imported again, but the next person waits for it.

## Out of scope

- Deleting other people's projects and runs, and deleting datasets: the admin page
- Giving a project to someone else: also the admin page
- Renaming or archiving projects
- Backing up and restoring data
