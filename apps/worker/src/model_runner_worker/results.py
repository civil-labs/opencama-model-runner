"""Turns what openavmkit wrote into the files the rest of the app reads.

They use civil-os's IDs and names, and hold nothing that the dataset already has.
"""

import json
import re
import shutil
import warnings
from dataclasses import dataclass
from importlib.metadata import distribution, version
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from openavmkit.utilities.stats import ConfidenceStat, calc_prb, calc_ratio_stats_bootstrap

from .openavmkit_inputs import CODES_FILE, ENSEMBLE, engine_name
from .prepare import Prepared
from .project import Decisions, ModelGroup, ProjectSettings
from .sale_rules import Reason
from .stages import LOG, RunFailed

CONFIDENCE = 0.90
# With fewer sales than this, a group's time index was often more than 10% off on synthetic
# counties with a known trend (finding 21 in docs/prototype/plan.md).
FEW_SALES_FOR_TIME_INDEX = 300
EXISTING = "existing"
# How far a model's contributions may be from its value, as a share of it.
CONTRIBUTION_TOLERANCE = 0.05
_BASES = ("base_value", "intercept")
_NOT_VARIABLES = {"key", "key_sale", "contribution_sum", "prediction", "check_delta", *_BASES}

Json = dict[str, Any]


def ratio_study(values: pd.Series, prices: pd.Series) -> Json:
    """The IAAO's figures for some values against prices, with 90% intervals."""
    p = values.to_numpy(dtype="float64")
    s = prices.to_numpy(dtype="float64")
    usable = np.isfinite(p) & np.isfinite(s) & (p > 0) & (s > 0)
    p, s = p[usable], s[usable]
    out: Json = {"sales": len(p), "median": None, "cod": None, "prd": None, "prb": None}
    if len(p) == 0:
        return out
    # The bootstrap holds every resample at once: iterations times sales.
    iterations = int(np.clip(10_000_000 // len(p), 500, 10_000))
    stats = calc_ratio_stats_bootstrap(p, s, CONFIDENCE, iterations)
    out |= {
        "median": _figure(stats["median_ratio"]),
        "cod": _figure(stats["cod"]),
        "prd": _figure(stats["prd"]),
    }
    if len(p) >= 3:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            value, low, high = calc_prb(p, s, CONFIDENCE)
        out["prb"] = _numbers(value, low, high)
    return out


def _figure(stat: ConfidenceStat) -> Json | None:
    return _numbers(stat.value, stat.low, stat.high)


def _numbers(value: float, low: float, high: float) -> Json | None:
    if not np.isfinite(value):
        return None
    ends = [float(x) if np.isfinite(x) else None for x in (low, high)]
    return {"value": float(value), "low": ends[0], "high": ends[1]}


# The sales check


def collect_check(
    folder: Path,
    prepared: Prepared,
    settings: ProjectSettings,
    reasons: pd.Series,
    out: Path,
) -> Json:
    """Write check.json and sales.parquet: which sales are used, and the office's ratio study."""
    look = folder / "out" / "look"
    universe = pd.read_parquet(look / "2-clean-universe.parquet", columns=["key", "model_group"])
    group_of = _group_names(universe.set_index("key")["model_group"])
    used = pd.read_parquet(look / "2-clean-sales-hydrated.parquet").set_index("key_sale")
    flags = _flags(folder)
    dropped = set(flags.loc[flags["dropped"], "sale_id"])

    sales = prepared.sales.drop_duplicates("sale_id").set_index("sale_id")
    status = reasons.reindex(sales.index)
    counted = status.isna()
    in_use = sales.index.isin(used.index)
    group = sales["parcel_id"].map(group_of).astype("string")
    status = status.mask(counted & sales.index.isin(dropped), "flagged")
    status = status.mask(status.isna() & group.isna(), "no_group")
    # Anything openavmkit left out for a reason of its own. None are expected.
    status = status.mask(status.isna() & ~in_use, "other")
    table = pd.DataFrame(
        {
            "sale_id": sales.index.astype("string"),
            "parcel_id": sales["parcel_id"].to_numpy(),
            "model_group": group.to_numpy(),
            "status": status.fillna("used").to_numpy(),
            "price_time_adjusted": used["sale_price_time_adj"].reindex(sales.index).to_numpy(),
            # Built on or cleared since the sale, so it trains models but isn't in ratio studies.
            "in_ratio_study": used["valid_for_ratio_study"]
            .reindex(sales.index)
            .eq(True)
            .to_numpy(),
        }
    )
    table["in_ratio_study"] &= table["status"] == "used"

    existing = prepared.parcels.set_index("parcel_id")["existing_value"]
    studied = table[table["in_ratio_study"]].assign(value=lambda t: t["parcel_id"].map(existing))
    evaluate: Json | None = None
    if prepared.info["has_valuation"]:
        evaluate = {
            g.id: ratio_study(mine["value"], mine["price_time_adjusted"])
            | {"no_existing_value": int(mine["value"].isna().sum())}
            for g in settings.groups
            for mine in [studied[studied["model_group"] == g.id]]
        }
    used_in = table.loc[table["status"] == "used", "model_group"].value_counts()
    counts = table.assign(model_group=table["model_group"].fillna(""))
    check: Json = {
        "funnel": _funnel(table["status"]),
        "groups": {
            g.id: {
                "parcels": int((group_of == g.id).sum()),
                "sales": _counts(counts[counts["model_group"] == g.id]["status"]),
                "time_adjustment": {
                    "on": g.time_adjustment,
                    "few_sales": int(used_in.get(g.id, 0)) < FEW_SALES_FOR_TIME_INDEX,
                },
                "changed_since_sale": int(
                    (
                        (counts["model_group"] == g.id)
                        & (counts["status"] == "used")
                        & ~counts["in_ratio_study"]
                    ).sum()
                ),
            }
            for g in settings.groups
        },
        "no_group": {
            "parcels": int(
                len(prepared.parcels)
                - group_of.isin([g.id for g in settings.groups]).sum()
                - prepared.parcels["size_missing"].sum()
            ),
            "sales": _counts(counts[counts["model_group"] == ""]["status"]),
        },
        "time_index": _time_index(folder, settings),
        "evaluate": evaluate,
        "versions": versions(),
    }
    out.mkdir(parents=True, exist_ok=True)
    table.to_parquet(out / "sales.parquet", index=False)
    flags.to_parquet(out / "flags.parquet", index=False)
    (out / "check.json").write_text(json.dumps(check, indent=2, allow_nan=False))
    return check


def _funnel(status: pd.Series) -> Json:
    """All sales, how many each rule left out, in the order they're applied, and those used."""
    counts = _counts(status)
    rules = [*map(str, Reason), "no_group", "flagged", "other"]
    return {
        "sales": len(status),
        "left_out": [{"reason": r, "sales": counts[r]} for r in rules if r in counts],
        "used": counts.get("used", 0),
    }


def _counts(status: pd.Series) -> dict[str, int]:
    return {str(k): int(v) for k, v in status.value_counts().items()}


def _group_names(groups: pd.Series) -> pd.Series:
    named = groups.astype("string")
    return named.mask(named.isin(["", "UNKNOWN"]))


_FLAG_COLUMNS = {
    "key_sale": "sale_id",
    "check": "check",
    "rules": "rules",
    "relative_ratio": "ratio_to_median",
    "price_per_area": "price_per_area",
    "median": "median_price_per_area",
    "count": "compared_with",
    "detail": "detail",
    "kept": "kept",
    "dropped": "dropped",
}


def _flags(folder: Path) -> pd.DataFrame:
    """One row for each sale and check that flagged it."""
    path = folder / "out" / "sales_scrutiny" / "flags.parquet"
    found = pd.read_parquet(path) if path.exists() else pd.DataFrame()
    out = found.reindex(columns=list(_FLAG_COLUMNS)).rename(columns=_FLAG_COLUMNS)
    for column in ("kept", "dropped"):
        out[column] = out[column].eq(True)
    for column in ("sale_id", "check", "rules", "detail"):
        out[column] = out[column].astype("string")
    out["reason"] = pd.Series(
        [in_plain_words(f["check"], f["ratio_to_median"]) for f in out.to_dict("records")],
        index=out.index,
        dtype="string",
    )
    return out


def in_plain_words(check: str, ratio: float) -> str:
    """Why openavmkit flagged a sale. The ratio is its price for its size, against similar sales."""
    if check == "cluster" and np.isfinite(ratio) and ratio != 1:
        how = "above" if ratio > 1 else "below"
        return f"Its price for its size is {abs(ratio - 1):.0%} {how} that of similar sales."
    return _CHECKS.get(check, "Its price or details look unusual.")


_CHECKS = {
    "cluster": "Its price or size doesn't fit with similar sales.",
    "excluded": "You excluded it.",
    "dupe_deed_date": "Another sale has the same deed and date.",
    "dupe_date_price": "Another sale has the same date and price.",
    "false_vacant": "It was sold as vacant land, but the building is older than the sale.",
    "bulk_deed": "Its deed covers several parcels.",
    "nominal_price": "Its price is only a token amount.",
    "built_after_sale": "The building was built after the sale.",
    "vacant_priced_improved": "It was sold as vacant land, at a price like one with a building.",
    "same_surname": "The buyer and seller share a surname.",
}


def _time_index(folder: Path, settings: ProjectSettings) -> dict[str, list[Json]]:
    """By group and month, what a price is multiplied by to bring it to the valuation date.

    A group's list is empty if openavmkit couldn't make an index, because no month, quarter or
    year has the 5 sales that it needs. It then uses the group's prices as they are.
    """
    out: dict[str, list[Json]] = {}
    for g in settings.groups:
        path = folder / "out" / "time_adjustment" / g.id / "time_adjustment_schedule.csv"
        if not g.time_adjustment or not path.exists():
            continue
        days = pd.read_csv(path, parse_dates=["period"])
        monthly = days.groupby(days["period"].dt.strftime("%Y-%m"))["correction_factor"].mean()
        out[g.id] = [
            {"month": str(month), "factor": float(factor)}
            for month, factor in monthly.items()
            if np.isfinite(factor)
        ]
    return out


# A run


@dataclass
class _ModelOutput:
    group: str
    model: str
    folder: Path

    def predictions(self, of: str) -> pd.DataFrame:
        return pd.read_parquet(self.folder / f"pred_{of}.parquet")


def final_model(group: ModelGroup) -> str:
    """The model whose values are the group's: the ensemble, or the only one there is."""
    return ENSEMBLE if len(group.engines) > 1 else group.engines[0]


def collect_run(
    folder: Path,
    prepared: Prepared,
    settings: ProjectSettings,
    decisions: Decisions,
    out: Path,
) -> Json:
    """Write a run's files, as the spec lists them."""
    out.mkdir(parents=True, exist_ok=True)
    each: list[pd.DataFrame] = []
    sales: list[pd.DataFrame] = []
    by_sale: list[pd.DataFrame] = []
    by_parcel: list[pd.DataFrame] = []
    figures: Json = {}
    checks: Json = {}
    names = _variable_names(prepared, settings)
    for group in settings.groups:
        if not group.modeled:
            continue
        main = folder / "out" / "models" / group.id / "main"
        models = [*group.engines, *([ENSEMBLE] if len(group.engines) > 1 else [])]
        outputs = [_ModelOutput(group.id, m, main / m) for m in models]
        if any(not (o.folder / "pred_universe.parquet").exists() for o in outputs):
            # Too few sales, say. The rest of the run still counts.
            figures[group.id] = None
            continue
        for o in outputs:
            values = o.predictions("universe")
            each.append(
                pd.DataFrame(
                    {
                        "parcel_id": values["key"].astype("string"),
                        "model_group": group.id,
                        "model": o.model,
                        "market_value": values["prediction"].astype("float64"),
                    }
                )
            )
        used = _sales_used(folder, outputs[-1])
        sales.append(used)
        figures[group.id] = _figures(prepared, outputs, used)
        parts_by_sale = {o.model: _contributions(o, "sales", names) for o in outputs}
        parts_by_parcel = {o.model: _contributions(o, "universe", names) for o in outputs}
        by_sale += parts_by_sale.values()
        by_parcel += parts_by_parcel.values()
        checks[group.id] = _contribution_checks(parts_by_parcel)

    if not each:
        raise RunFailed("No model group could be valued. Each may have too few sales.")
    values = pd.concat(each, ignore_index=True)
    values.to_parquet(out / "model_predictions.parquet", index=False)
    chosen = values["model_group"].map({g.id: final_model(g) for g in settings.groups if g.engines})
    final = values[values["model"] == chosen].drop(columns="model")
    final.to_parquet(out / "predictions.parquet", index=False)
    pd.concat(sales, ignore_index=True).to_parquet(out / "sales.parquet", index=False)
    for name, parts in (("sales", by_sale), ("universe", by_parcel)):
        # Each group and model has variables of its own. A blank means it wasn't one of them.
        pd.concat(parts, ignore_index=True).to_parquet(
            out / f"contributions_{name}.parquet", index=False
        )
    (out / "openavmkit").mkdir(exist_ok=True)
    shutil.copyfile(folder / "in" / "settings.json", out / "openavmkit" / "settings.json")
    shutil.copyfile(folder / LOG, out / LOG)
    run: Json = {
        "dataset_id": prepared.info["dataset_id"],
        "settings": settings.model_dump(mode="json"),
        "sale_decisions": decisions,
        "versions": versions(),
        "final_model": {g.id: final_model(g) for g in settings.groups if figures.get(g.id)},
        "figures": figures,
        "contribution_checks": checks,
        "valued_parcels": len(final),
    }
    (out / "run.json").write_text(json.dumps(run, indent=2, allow_nan=False))
    return run


def versions() -> dict[str, str]:
    source = json.loads(distribution("openavmkit").read_text("direct_url.json") or "{}")
    return {
        "model_runner": version("model-runner-worker"),
        "openavmkit": source.get("vcs_info", {}).get("commit_id", version("openavmkit")),
    }


def _sales_used(folder: Path, output: _ModelOutput) -> pd.DataFrame:
    """The sales a group's models used. Each is held out once, in the fold it's listed with."""
    folds = pd.read_csv(folder / "out" / "models" / output.group / "_data" / "folds.csv")
    look = folder / "out" / "look" / "2-clean-sales-hydrated.parquet"
    studied = pd.read_parquet(look, columns=["key_sale", "valid_for_ratio_study"])
    held_out = output.predictions("test")
    return pd.DataFrame(
        {
            "sale_id": held_out["key_sale"].astype("string"),
            "parcel_id": held_out["key"].astype("string"),
            "model_group": output.group,
            "price_time_adjusted": held_out["sale_price_time_adj"].astype("float64"),
            "fold": held_out["key_sale"].map(folds.set_index("key_sale")["fold"]).astype("Int32"),
            "in_ratio_study": held_out["key_sale"]
            .map(studied.set_index("key_sale")["valid_for_ratio_study"])
            .eq(True),
        }
    )


def _figures(prepared: Prepared, outputs: list[_ModelOutput], used: pd.DataFrame) -> Json:
    """Each model's ratio study on sales it didn't train on, and the office's on the same ones."""
    study = used[used["in_ratio_study"]].set_index("sale_id")
    prices = study["price_time_adjusted"]
    out: Json = {}
    for o in outputs:
        held_out = o.predictions("test").set_index("key_sale")["prediction"]
        out[o.model] = ratio_study(held_out.reindex(study.index), prices)
    if prepared.info["has_valuation"]:
        existing = prepared.parcels.set_index("parcel_id")["existing_value"]
        out[EXISTING] = ratio_study(study["parcel_id"].map(existing), prices)
    return out


def _variable_names(prepared: Prepared, settings: ProjectSettings) -> dict[str, str]:
    """openavmkit's names for fields, back to the dataset's."""
    return {engine_name(f, settings): f for f in prepared.fields}


def _contributions(output: _ModelOutput, of: str, names: dict[str, str]) -> pd.DataFrame:
    """What each variable adds to each value, in dollars."""
    table = pd.read_csv(output.folder / f"contributions_{of}.csv", dtype={"key": "string"})
    base = next((table[b] for b in _BASES if b in table), pd.Series(0.0, index=table.index))
    out: dict[str, pd.Series] = {"parcel_id": table["key"]}
    if of == "sales":
        out["sale_id"] = table["key_sale"].astype("string")
    out["model_group"] = pd.Series(output.group, index=table.index)
    out["model"] = pd.Series(output.model, index=table.index)
    out["base_value"] = base
    variables = [c for c in table.columns if c not in _NOT_VARIABLES]
    # Linear models have a column for each text value. Together they're one variable.
    parents = _parents(variables, output, names)
    total = base.copy()
    for column in variables:
        name = names.get(parents[column], parents[column])
        amount = table[column].astype("float64")
        out[name] = out[name] + amount if name in out else amount
        total = total + amount
    out["prediction"] = table["prediction"].astype("float64")
    out["difference"] = out["prediction"] - total
    return pd.DataFrame(out)


def _parents(columns: list[str], output: _ModelOutput, names: dict[str, str]) -> dict[str, str]:
    codes_file = output.folder.parents[4] / "in" / CODES_FILE
    codes: dict[str, dict[str, str]] = json.loads(codes_file.read_text())
    found: dict[str, str] = {}
    for column in columns:
        found[column] = column
        if column in names or column in codes:
            continue
        # A yes or no has a column for yes.
        if (flag := re.sub("_(True|False)$", "", column)) in names:
            found[column] = flag
            continue
        for field, values in codes.items():
            value = column.removeprefix(f"{field}_")
            if value != column and (value in values or re.fullmatch("UNKNOWN|missing", value)):
                found[column] = field
    return found


def _contribution_checks(parts: dict[str, pd.DataFrame]) -> Json:
    """Whether contributions add up, by model.

    An ensemble's always do, since its base is whatever is left over. So its base is also compared
    with its models': outside their range, the leftover isn't a base at all.
    """
    out: Json = {}
    for model, table in parts.items():
        size = table["prediction"].abs().clip(lower=1.0)
        worst = float((table["difference"].abs() / size).max())
        out[model] = {"worst_difference": worst, "adds_up": worst <= CONTRIBUTION_TOLERANCE}
    if ENSEMBLE in parts:
        bases = pd.DataFrame(
            {m: t.set_index("parcel_id")["base_value"] for m, t in parts.items() if m != ENSEMBLE}
        )
        table = parts[ENSEMBLE].set_index("parcel_id")
        slack = CONTRIBUTION_TOLERANCE * table["prediction"].abs()
        low = bases.min(axis=1).reindex(table.index) - slack
        high = bases.max(axis=1).reindex(table.index) + slack
        outside = float((~table["base_value"].between(low, high)).mean())
        out[ENSEMBLE] |= {
            "base_outside_models": outside,
            "adds_up": out[ENSEMBLE]["adds_up"] and outside <= CONTRIBUTION_TOLERANCE,
        }
    return out
