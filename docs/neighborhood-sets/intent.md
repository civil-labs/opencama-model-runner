# Intent: neighborhoods made for modeling

| | |
|---|---|
| **Author / product owner** | Jackson |
| **Date** | 2026-12-28 |
| **Status** | Draft, written at the owner's request. Accepted when merged. |
| **Repo** | `github.com/civil-labs/opencama-model-runner` |
| **Waiting for** | civil-os to settle and release its format for neighborhood sets ([storing modeling runs](https://github.com/civil-labs/civil-os/blob/main/docs/modeling-runs/intent.md), items 6 to 10) |
| **Part of** | civil-os's [assessment workflow](https://github.com/civil-labs/civil-os/blob/main/docs/assessment-workflow/intent.md) |

## Problem

Neighborhoods matter a great deal to a model: they stand for location. The
prototype can use only civil-os's **legal neighborhoods**, the ones with legal
standing that come with every dataset.

Those aren't always the right ones for valuing property. Modelers also make their
own, from evidence of which parcels the market treats alike, with
[Land Painter](https://github.com/JohnKossa/land_painter) or other tools. Today:

- **Model Runner can't use them,** so a modeler who has drawn better
  neighborhoods has to go back to running openavmkit by hand.
- **Each tool exports its own format,** so supporting them one at a time would tie
  Model Runner to particular tools.
- **A run couldn't say which neighborhoods it used,** and they are part of the
  evidence for its values.

civil-os plans to store them as **neighborhood sets**, in one format for every
tool. Its draft has a neighborhood for each parcel, and an optional parent for
each neighborhood, so they can be nested. A set never changes once it's stored.

## Proposed outcome

1. **A project chooses where its neighborhoods come from:** a legal definition in
   its dataset, as now, or a neighborhood set stored in civil-os.
2. **Sets come from civil-os, whatever tool made them.** Model Runner lists and
   downloads them there, with the user's own access. It reads civil-os's format,
   and no tool's export.
3. **The choice shows what it means for the project:** the set on the map, who made
   it, when and with what, and how many of the project's parcels and usable sales
   each neighborhood has.
4. **Problems are shown before a run,** such as parcels the set leaves out, or
   neighborhoods with too few sales.
5. **Nested sets are useful.** A model can use broader levels where the narrowest
   one has too few sales.
6. **A run names the set it used,** by its civil-os ID, so anyone can find the exact
   neighborhoods behind a value.
7. **Trying another set is easy:** duplicate the project, choose a different set,
   and run it again.

## Constraints

- **Wait for the format.** Don't build on the draft, or on an interim format of
  Model Runner's own.
- **Legal neighborhoods keep working,** and projects that use them don't change.
- **Finished runs don't change,** whatever later happens to a set.
- **No copies in run files.** A run names the set and doesn't repeat its contents.
- **Model groups are separate.** They decide which parcels share a model.
  Neighborhoods describe location within one.

## Success criteria

- A set made in Land Painter and one made by another tool, both stored in civil-os,
  work in the same way.
- A modeler can run the same project with legal neighborhoods and with a set, and
  see each run's ratio study.
- From a finished run, a colleague can find and download the set it used.
- A parcel missing from the set is reported before the run, never silently dropped
  or misplaced.

## Questions for the spec

- **Matching datasets.** civil-os plans for a set to name the dataset it was built
  from. Can a project on a newer dataset use it, and what happens to parcels that
  were split, merged or added since?
- **Parcels the set leaves out:** no neighborhood, their legal one, or no value?
- **Sales before the set was made.** Legal neighborhoods have dates, so a sale uses
  the one in effect at the time. A set has no dates. Does every sale use the set's
  neighborhood, even when the parcel has changed since?
- **Neighborhoods drawn from sales.** If a modeler drew the set while looking at the
  sales a run is then tested on, its ratio study will look better than it should.
  Should Model Runner warn about this, or does the set need to say which sales it
  used?
- **Nested levels.** openavmkit takes several location fields, from specific to
  general. Does each level become a field, and how are the levels named when
  branches differ in depth?
- **Both at once.** Can a project use a set and legal neighborhoods together, as
  separate fields?
- **Other parts of openavmkit** use neighborhoods too, such as sales scrutiny. Do
  they follow the project's choice, or can they use a different level?
- **Uploading.** Does Model Runner only read sets, or can it also register one for a
  modeler whose tool can't?

## Out of scope

- Drawing or editing neighborhoods in Model Runner
- Converting any tool's export into civil-os's format
- Defining the format, which is civil-os's to settle
- Land tables, the other kind of input civil-os plans to store. They need land
  values, which the prototype leaves out
