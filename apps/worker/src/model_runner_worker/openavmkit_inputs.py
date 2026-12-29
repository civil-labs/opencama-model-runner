"""Writes openavmkit's input files and settings for one project, from a prepared dataset.

openavmkit works in a folder with `in/` and `out/`. Field names here are its own, except extra
fields, which keep the prepared dataset's names.
"""

import json
import re
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from .prepare import WEB_MERCATOR, Prepared, neighborhood_column
from .project import (
    LINEAR,
    Condition,
    Decisions,
    Engine,
    ModelGroup,
    NumberCondition,
    ProjectSettings,
    ValuesCondition,
)

SQFT_PER_SQM = 10.763910416709722
KEEP_FILE = "in/keep.csv"
EXCLUDE_FILE = "in/exclude.csv"
FLAT_INDEX_FILE = "in/flat_index.csv"
CODES_FILE = "codes.json"
EXISTING_VALUE = "assr_market_value"
ENSEMBLE = "ensemble"
OFFICE = "assessor"

# Prepared field -> openavmkit's name for it. "{unit}" is sqft or sqm.
_RENAMED = {
    "land_use": "land_class",
    "land_area_sq_m": "land_area_{unit}",
    "bldg_area_sq_m": "bldg_area_finished_{unit}",
    "bldg_quality": "bldg_quality_txt",
    "bldg_condition": "bldg_condition_txt",
}
AREAS = ("land_area_sq_m", "bldg_area_sq_m")
# Building fields that are 0 on vacant land here, and so aren't blank.
_ZERO_WHEN_VACANT = ("bldg_area_sq_m", "bldg_count")
# Ages, which openavmkit works out from the years built.
DERIVED = ("bldg_age_years", "bldg_effective_age_years")


class Codes:
    """Stand-ins for text values, because openavmkit's linear models lose most real names.

    It makes a column for each value ("neighborhood_Mill Creek"), then cleans the column's name
    ("neighborhood_Mill_Creek") but not its own list of variables. So a value with a space or
    punctuation drops out of the model without a word. These have neither.
    """

    def __init__(self, prepared: Prepared, settings: ProjectSettings) -> None:
        self.by_field: dict[str, dict[str, str]] = {}
        for f in prepared.info["fields"]:
            if f["type"] == "text":
                self._add(engine_name(f["name"], settings), prepared, f["name"])
        if settings.neighborhoods is not None:
            column = neighborhood_column(settings.neighborhoods.definition_id)
            self._add("neighborhood", prepared, column)

    def _add(self, name: str, prepared: Prepared, column: str) -> None:
        both = pd.concat([prepared.parcels[column], prepared.sales[column]])
        codes: dict[str, str] = {}
        taken: set[str] = set()
        for value in sorted(both.dropna().astype(str).unique()):
            base = code = re.sub(r"[^A-Za-z0-9]+", "", value.title()) or "Value"
            n = 2
            # "Unknown" is what openavmkit calls a blank.
            while code.lower() in taken or code.lower() in ("unknown", "missing"):
                code, n = f"{base}{n}", n + 1
            taken.add(code.lower())
            codes[value] = code
        self.by_field[name] = codes

    def code(self, name: str, value: str) -> str:
        # A value the dataset doesn't have matches nothing.
        return self.by_field.get(name, {}).get(value, f"none:{value}")

    def write(self, path: Path) -> None:
        """Saved the other way round, for reading results."""
        back = {f: {c: v for v, c in codes.items()} for f, codes in self.by_field.items()}
        path.write_text(json.dumps(back, indent=2))


def area_unit(settings: ProjectSettings) -> str:
    return "sqft" if settings.units == "imperial" else "sqm"


def engine_name(field: str, settings: ProjectSettings) -> str:
    return _RENAMED.get(field, field).format(unit=area_unit(settings))


def group_filter(
    group: ModelGroup, prepared: Prepared, settings: ProjectSettings, codes: Codes
) -> list[Any]:
    parts = [_condition(c, prepared.fields, settings, codes) for c in group.conditions]
    if len(parts) == 1:
        return parts[0]
    return ["and" if group.match == "all" else "or", *parts]


def _condition(
    c: Condition, fields: dict[str, dict[str, Any]], settings: ProjectSettings, codes: Codes
) -> list[Any]:
    """A rule in openavmkit's filter language, with blanks meaning blank.

    openavmkit reads a blank number as 0, and gives vacant land made-up building values ("UNKNOWN"
    and 0). Left alone, "built at most 1950" would match a vacant lot.
    """
    name = engine_name(c.field, settings)
    blank: list[Any] = ["isempty", name]
    if (c.field in fields and fields[c.field]["building"]) and c.field not in _ZERO_WHEN_VACANT:
        blank = ["or", ["==", "is_vacant", True], blank]
    if c.op == "is_blank":
        return blank
    if c.op == "is_not_blank":
        return ["not", blank]
    if isinstance(c, NumberCondition):
        return ["and", ["not", blank], [">=" if c.op == "at_least" else "<=", name, c.value]]
    assert isinstance(c, ValuesCondition)
    values = [f"str:{codes.code(name, v)}" if isinstance(v, str) else v for v in c.values]
    chosen = ["and", ["not", blank], ["isin", name, values]]
    return chosen if c.op == "is_one_of" else ["not", chosen]


def _engine_frame(
    frame: pd.DataFrame, prepared: Prepared, settings: ProjectSettings, codes: Codes
) -> pd.DataFrame:
    """The columns openavmkit reads, for parcels or sales, in the project's units."""
    out = pd.DataFrame({"key": frame["parcel_id"].astype("string")})
    for f in prepared.info["fields"]:
        column = frame[f["name"]]
        if f["name"] == "is_vacant":
            continue
        if f["type"] == "number":
            column = column.astype("float64")
            if f["area"] and settings.units == "imperial":
                column = column * SQFT_PER_SQM
        elif f["type"] == "text":
            known = codes.by_field[engine_name(f["name"], settings)]
            column = column.map(known).astype("string")
        else:
            column = column.astype("boolean").fillna(False).astype(bool)
        out[engine_name(f["name"], settings)] = column
    if settings.neighborhoods is not None:
        chosen = frame[neighborhood_column(settings.neighborhoods.definition_id)]
        out["neighborhood"] = chosen.map(codes.by_field["neighborhood"]).astype("string")
    return out


def _load_entry(frame: pd.DataFrame, filename: str, key: str) -> dict[str, Any]:
    kinds = {"float64": "float", "string": "string", "bool": "boolean", "str": "string"}
    load = {
        c: [c, "datetime", "%Y-%m-%d"] if c == "sale_date" else [c, kinds[str(frame[c].dtype)]]
        for c in frame.columns
        if c != "geometry"
    }
    return {
        "filename": filename,
        "load": load,
        "dupes": {"subset": [key], "sort_by": [key, "asc"], "drop": True},
    }


def write_inputs(
    folder: Path,
    prepared: Prepared,
    settings: ProjectSettings,
    used_sales: pd.DataFrame,
    decisions: Decisions,
) -> dict[str, Any]:
    """Fill `folder/in`. `used_sales` are the rows of the prepared sales that count."""
    inside = folder / "in"
    inside.mkdir(parents=True, exist_ok=True)
    (folder / "out").mkdir(exist_ok=True)

    valued = prepared.parcels[~prepared.parcels["size_missing"]].reset_index(drop=True)
    codes = Codes(prepared, settings)
    codes.write(inside / CODES_FILE)
    universe = _engine_frame(valued, prepared, settings, codes)
    universe[EXISTING_VALUE] = valued["existing_value"].astype("float64")
    shapes = gpd.GeoSeries.from_wkb(valued["shape"], crs=WEB_MERCATOR).to_crs("EPSG:4326")
    universe.to_parquet(inside / "parcels.parquet", index=False)
    # openavmkit wants the shapes in a layer of their own, by this name, and leaves out a parcel
    # without one. These get a tiny stand-in, so they still get a value. Nothing measures it: the
    # location and area steps are off, and the parcel's latitude and longitude stay blank.
    middle = shapely.Point(valued["longitude"].median(), valued["latitude"].median())
    shapes = shapes.where(shapes.notna(), middle.buffer(1e-6))
    layer = gpd.GeoDataFrame(universe[["key"]], geometry=shapes)
    layer.to_parquet(inside / "geo_parcels.parquet", index=False)

    used = used_sales.reset_index(drop=True)
    sales = _engine_frame(used, prepared, settings, codes)
    sales["key_sale"] = used["sale_id"].astype("string")
    local = used["sold_at"].dt.tz_convert(settings.time_zone)
    sales["sale_date"] = local.dt.strftime("%Y-%m-%d").astype("string")
    sales["sale_price"] = used["price"].astype("float64")
    sales["valid_sale"] = np.ones(len(used), dtype=bool)
    sales["vacant_sale"] = used["is_vacant"].astype(bool)
    sales.to_parquet(inside / "sales.parquet", index=False)

    for path, choice in ((KEEP_FILE, "keep"), (EXCLUDE_FILE, "exclude")):
        chosen = sorted(s for s, c in decisions.items() if c == choice)
        pd.DataFrame({"key_sale": chosen}, dtype="str").to_csv(folder / path, index=False)

    # Its first and last levels hold for all dates before and after.
    day = settings.valuation_date
    flat = pd.DataFrame({"period": [str(settings.sales.window_start), str(day)], "index": 1.0})
    flat.to_csv(folder / FLAT_INDEX_FILE, index=False)

    written = _settings(prepared, settings, codes, universe, sales)
    (inside / "settings.json").write_text(json.dumps(written, indent=2))
    return written


def _settings(
    prepared: Prepared,
    settings: ProjectSettings,
    codes: Codes,
    universe: pd.DataFrame,
    sales: pd.DataFrame,
) -> dict[str, Any]:
    location = "neighborhood" if settings.neighborhoods is not None else None
    start = settings.sales.window_start.year
    modeled = [g for g in settings.groups if g.modeled]
    engines: list[Engine] = [
        e for e in ("lightgbm", "mra", "multi_mra") if any(e in g.engines for g in modeled)
    ]
    has_office = prepared.info["has_valuation"]
    run = [*engines, *([OFFICE] if has_office else [])]
    skip = {
        g.id: [m for m in run if not g.modeled or (m in engines and m not in g.engines)]
        for g in settings.groups
    }
    return {
        "locality": {
            "name": "Model Runner",
            "slug": "model-runner",
            "units": settings.units,
            "center": {
                "latitude": float(prepared.parcels["latitude"].median()),
                "longitude": float(prepared.parcels["longitude"].median()),
            },
        },
        "data": {
            "load": {
                "geo_parcels": _load_entry(universe[["key"]], "geo_parcels.parquet", "key"),
                "parcels": _load_entry(universe, "parcels.parquet", "key"),
                "sales": _load_entry(sales, "sales.parquet", "key_sale"),
            },
            "process": {
                "merge": {"universe": ["parcels"], "sales": ["sales"]},
                # Its own location and area step fills every blank land area from the shape, which
                # is wrong for condos that share one. `prepare` has done this already.
                "enrich": {"basic": {"enabled": False}},
                # Its `use: false` still adjusts prices, and only trains models on the others. A
                # price level that never changes turns a group's adjustment off everywhere.
                "time_adjustment": {
                    "use": True,
                    "from_file": {
                        g.id: FLAT_INDEX_FILE for g in settings.groups if not g.time_adjustment
                    },
                },
            },
        },
        "field_classification": _classification(prepared, settings, location),
        "modeling": {
            "metadata": {
                "modeler": "Model Runner",
                "valuation_date": settings.valuation_date.isoformat(),
                "use_sales_from": {"improved": start, "vacant": start},
            },
            "model_groups": {
                g.id: {"name": g.name, "filter": group_filter(g, prepared, settings, codes)}
                for g in settings.groups
            },
            "instructions": {
                "main": {
                    "run": run,
                    "skip": {g: v for g, v in skip.items() if v},
                    "ensemble": {"type": "median", "models": engines},
                }
            },
            "models": {"main": {g.id: _models(g, settings, location) for g in modeled}},
        },
        "analysis": {
            # Judge a model on sales it didn't train on.
            "ratio_study": {"study_set_predictions": "holdout"},
            "sales_scrutiny": {
                "location": location,
                "write_flags": True,
                "drop": {"clusters": True, "heuristics": True},
                "keep_file": KEEP_FILE,
                "invalid_key_file": EXCLUDE_FILE,
            },
            "horizontal_equity": {"location": location},
            "land_equity": {"location": location},
            "impr_equity": {"location": location},
            "report": {"formats": ["md"]},
        },
    }


def _models(group: ModelGroup, settings: ProjectSettings, location: str | None) -> dict[str, Any]:
    # The fallback list, which openavmkit also tests variables from. A field that's blank for the
    # whole group makes that fail, so it's the group's own list, not a standard one.
    # Neighborhoods can be turned off after they were chosen. Then there's nothing to use.
    linear, ml = (
        [engine_name(v, settings) for v in chosen if location or v != "neighborhood"]
        for chosen in (group.linear_variables, group.ml_variables)
    )
    out: dict[str, Any] = {"default": {"ind_vars": linear or ml}}
    for e in group.engines:
        entry: dict[str, Any] = {"model": e, "ind_vars": linear if e in LINEAR else ml}
        if e in LINEAR:
            # On log prices its contributions aren't in dollars, and the ensemble can't use them.
            entry["log"] = False
        if e == "lightgbm":
            entry["n_trials"] = settings.tuning_trials
        if e == "multi_mra":
            entry["locations"] = [location] if location else []
        out[e] = entry
    return out


def _classification(
    prepared: Prepared, settings: ProjectSettings, location: str | None
) -> dict[str, Any]:
    """Tells openavmkit what the extra fields are. Its own names are classified already."""
    known: dict[str, dict[str, list[str]]] = {}
    kinds = {"number": "numeric", "text": "categorical", "boolean": "boolean"}
    for f in prepared.info["fields"]:
        if "_x_" in f["name"] or f["name"] == "land_use_type":
            bucket = known.setdefault("impr" if f["building"] else "land", {})
            bucket.setdefault(kinds[f["type"]], []).append(f["name"])
    out: dict[str, Any] = dict(known)
    if location:
        out["important"] = {"locations": [location], "fields": {"loc_neighborhood": location}}
    return out
