# Intent: an admin page

| | |
|---|---|
| **Author / product owner** | Jackson |
| **Date** | 2026-12-29 |
| **Status** | Draft, written at the owner's request. Accepted when merged. |
| **Repo** | `github.com/civil-labs/opencama-model-runner` |
| **Depends on** | Authorization through OPA, `docs/opa-authorization/intent.md` ([#2](https://github.com/civil-labs/opencama-model-runner/pull/2)). This isn't built until the app can tell who is an administrator. |

## Problem

Model Runner has no way to look after what's in it:

- **Nothing can be deleted.** Test projects, mistakes, old runs and datasets that
  nobody uses stay for good. Their files stay on the shared volume too, and every sales
  check adds more. When the volume fills up, imports and runs fail.
- **A project is stuck with its owner.** Only the owner can change it. When they leave
  or change jobs, colleagues can only duplicate it. The copy has the settings and sale
  decisions, but not the runs.
- **The first person to use a dataset waits for it.** It's downloaded from civil-os and
  prepared only when someone starts a project from it.

Today, all of this takes someone who can reach the database and the volume. Deleting
rows there by hand leaves the files behind.

## Proposed outcome

An **Admin** page, for administrators only, where they can:

1. **See what's there:** each dataset, project and run, with its owner, its age, when it
   was last used, and the space it takes. Also how full the volume is.
2. **Delete runs, projects and datasets,** with their files. Before confirming, they see
   everything that goes with it: a project's runs, or the projects that use a dataset.
3. **Load a dataset from civil-os ahead of time,** or ask civil-os to make a new one, and
   follow its progress. When a modeler starts a project, the dataset is ready.
4. **Give a project to someone else.** Its runs, sales checks and decisions go with it,
   and the new owner can carry on where the last one stopped.
5. **Reassign a run,** once the spec settles what that means (see the
   [questions](#questions-for-the-spec)).

Each of these is logged with who did it and to what.

## Constraints

- **The backend enforces it,** through the same policy as everything else. Hiding the
  page isn't protection.
- **Being an administrator comes from the policy,** not from a list in the code or a
  column that this feature adds.
- **An administrator doesn't get around civil-os.** Loading a dataset uses their own
  access, as importing does now. Someone whom civil-os doesn't let read a dataset can't
  be given a project made from it.
- **Deleting covers the database and the files.** If it stops partway, it can be finished
  later. It never leaves a project or run that looks whole but has lost its files.
- **Nothing in use is deleted.** A job that's running or waiting is cancelled first, or
  the deletion is refused. A dataset can't go while projects use it, unless they go too.
- **A finished run's results never change.** Reassigning changes who a run belongs to,
  and not its settings, values or figures.
- **Deleting here never deletes anything in civil-os.** A dataset can be imported again
  for as long as civil-os keeps it.
- **Logs hold IDs,** and no names, email addresses or property data, as the prototype's
  spec requires.

## Success criteria

- Someone who isn't an administrator doesn't see the page, and the backend refuses every
  one of its calls from them.
- After a project is deleted, its rows and its runs' files are gone, and the volume has
  the space back. Other projects on the same dataset still work.
- Deleting a dataset that projects use names those projects, and does nothing until the
  administrator has dealt with them or agreed to delete them.
- A deletion that's interrupted, such as by a restart, is completed afterwards, with no
  files left behind.
- After a project is reassigned, the new owner can edit it and run models. The old owner
  can only do what the policy lets anyone do.
- A modeler can start a project from a dataset that was loaded ahead of time without
  waiting for a download or an import.
- A log search shows who deleted or reassigned a given project.

## Questions for the spec

- **What does reassigning a run mean?** A run belongs to a project, and has no owner of
  its own, only a record of who started it. Three things it could mean:
  - it goes with its project when that's reassigned, and nothing more is needed;
  - it moves to another project, which would have to use the same dataset;
  - the record of who started it changes, which rewrites history.
- **Should owners delete their own projects and runs?** That's most of the clearing up,
  and wouldn't need an administrator. Is it part of this, or sooner and separate?
- **Is a deletion final?** Or is there a time when it can be undone, during which the
  files still take up space?
- **Can some runs not be deleted?** Once runs are registered with civil-os, or stand
  behind an assessment roll, someone may have to be able to show how a value was made.
  Records laws may also set how long to keep them.
- **Old sales checks.** Only a project's latest one is used. Should the older ones go by
  themselves?
- **Loading ahead by itself.** Should new civil-os datasets be loaded without anyone
  asking? There would be no signed-in person whose access could be used, so Model Runner
  would need its own.
- **A person who has left.** Should their projects be offered for reassignment when
  they're disabled? Should an administrator be able to disable someone here, which today
  takes a change in the database?
- **One kind of administrator or several?** Deleting data and handing over projects may
  be for different people.
- **Who is told?** Should an owner hear that their project was deleted or given away, and
  how?

## Out of scope

- The authorization itself, which has its own intent
- Changing or deleting anything in civil-os
- Backing up and restoring data
- Several people editing one project at the same time
- Settings for the app, such as its connection to civil-os
