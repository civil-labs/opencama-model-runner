# Intent: choosing how the ensemble combines its models

| | |
|---|---|
| **Author / product owner** | Jackson |
| **Date** | 2026-12-31 |
| **Status** | Draft, written at the owner's request. Accepted when merged. |
| **Repo** | `github.com/civil-labs/opencama-model-runner` |
| **Depends on** | Nothing |
| **Related** | civil-os's spec for uploading runs ([civil-os #252](https://github.com/civil-labs/civil-os/pull/252)), which records how each ensemble was combined and each model's weight |

## Problem

A group's final values come from openavmkit's ensemble of its models. Model Runner always
uses the median, and nobody chose that by comparing it with anything.

The median affects more than the values. It takes each parcel's value from the model in
the middle, or from the average of the middle two. openavmkit explains the value the same
way, so with three models **each parcel is explained by just one of them, and neighboring
parcels can be explained by different ones**.

- **Comparable-sales grids may get poor rates.** opengrids works out a rate, such as
  dollars per square foot, by fitting a line through the contributions of a pool of
  sales. If LightGBM explains some and MRA explains others, the rate may match neither.
- **Similar homes can get different explanations.** Living area may add $90,000 to one
  and $60,000 to the house next door, only because a different model was in the middle.
  That's hard to defend in an appeal.
- **The person running the models can't see any of this.**

A mean uses the same blend of models for every parcel, so it doesn't switch. But one bad
model pulls a mean away, which a median resists. We haven't measured either effect.

## Proposed outcome

1. **We know which is better, and by how much.** The median, the mean and the best single
   model are compared on accuracy and on how steady the grid rates are.
2. **The default follows from that comparison,** and the reasons are written down.
3. **If the answer depends on the data, the user can choose** for each group, with the
   figures for each choice beside it.
4. **Results say how the final values were made,** in plain words. For a median, clicking
   a parcel shows which model its value came from.

The comparison comes first. If one choice is clearly better everywhere, there's no need
for a setting.

## Constraints

- **Steadier rates win over a small loss of accuracy** (owner, 2026-12-31, before anything
  was measured), as long as the group still meets its ratio study targets. Values have to
  be explained in appeals.
- **Judged on sales the models didn't train on,** as Evaluate does now.
- **Finished runs don't change.** A run keeps the choice it was made with.
- **openavmkit does the combining.** It already offers a median and a mean, and a "local"
  ensemble that picks a model by location. We don't write our own.
- **The same choice makes the values and their explanation.** Grids aren't built from one
  ensemble while the roll uses another.
- **Synthetic data only** in this repo. The synthetic county's prices come from a known
  formula, so its true rates are known too.

## Success criteria

- On synthetic counties of several sizes, for each choice and group, a table shows:
  - the median ratio, COD, PRD and PRB;
  - how far opengrids' rates are from the true ones;
  - how much the rates differ between similar homes near each other;
  - for the median, how often each model is the one in the middle.
- The comparison can be run again with one command, such as after an openavmkit upgrade.
- The default is set from the results, and the spec says why.
- A test shows that a run uses the chosen method for both its values and its
  contributions.

## Questions for the spec

- **What counts as a small loss of accuracy, and as much steadier rates?** The spec sets
  both numbers before the comparison is run.
- **Is synthetic data enough?** Its prices follow a tidy formula, which may flatter the
  linear models. Should the comparison also be run on a real dataset, outside this repo?
- **Can the grids fix it instead?** opengrids could fit rates using only the sales that
  the subject's own model explains. That keeps the median but leaves fewer sales for each
  rate. Is it worth including in the comparison?
- **Is "local" worth including?** It also explains each parcel with one model, but
  neighbors usually share it, so it only switches between areas.
- **Two models.** With two, the median and the mean are the same. Should the choice be
  hidden then?

## Out of scope

- New kinds of model, or stacking
- Letting openavmkit drop models from the ensemble by itself
- Building grids in Model Runner
- Changes to opengrids or openavmkit
