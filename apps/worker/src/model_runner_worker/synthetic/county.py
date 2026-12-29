"""Writes a made-up county as a civil-os modeling dataset.

Prices come from a known formula, so a run's values can be checked against the truth. The county
sits in the open Atlantic, so it can't be mistaken for a real place. The same seed gives the same
files.
"""

import datetime as dt
import hashlib
import json
import uuid
from enum import StrEnum
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import shapely

from ..dataset_schema import FILES, SCHEMA_VERSION

ORIGIN = (-40.0, 35.0)
LEGAL_AS_OF = dt.datetime(2026, 1, 1, 5, tzinfo=dt.UTC)
SALES_SINCE = dt.datetime(2020, 1, 1, 5, tzinfo=dt.UTC)
YEARLY_GROWTH = 0.04
_NAMESPACE = uuid.UUID("6f3f0f0e-0f5b-4a53-9a39-6d0f1a0e9f11")

NEIGHBORHOODS = {
    "Harbor Point": 1.35,
    "Mill Creek": 1.10,
    "Old Town": 1.00,
    "Foxglove": 0.90,
    "Quarry Hill": 0.75,
}
LAND_USES = {
    "house": ("R1", "Single family residential", "RES", "Residential"),
    "condo": ("R3", "Residential condominium", "RES", "Residential"),
    "vacant": ("V1", "Vacant residential land", "VAC", "Vacant"),
    "shop": ("C1", "Retail", "COM", "Commercial"),
}
BUILDING_TYPES = {
    "house": "Single family house",
    "condo": "Condominium unit",
    "shop": "Store",
    "garage": "Detached garage",
}
QUALITIES = {"Fair": 0.8, "Average": 1.0, "Good": 1.2, "Excellent": 1.45}
CONDITIONS = {"Poor": 0.7, "Average": 0.88, "Good": 0.97}
CODES = {
    "Qualified": "An arm's length sale",
    "Family": "Between relatives",
    "Foreclosure": "A forced sale",
    "Improved after": "The property changed after the sale",
}


class AwkwardCase(StrEnum):
    """The cases the mapping has to get right. Each is given to a few parcels."""

    STACKED_CONDO = "stacked_condo"
    NO_SHAPE = "no_shape"
    NO_LAND_AREA = "no_land_area"
    NO_BUILDING_SIZE = "no_building_size"
    SEVERAL_BUILDINGS = "several_buildings"
    NO_PRIMARY = "no_primary"
    BUILT_AFTER_SALE = "built_after_sale"
    RETIRED = "retired"
    SEVERAL_PARCEL_SALE = "several_parcel_sale"
    PARTIAL_SALE = "partial_sale"
    ZERO_SALE = "zero_sale"
    SEVERAL_CODES = "several_codes"
    NO_NEIGHBORHOOD = "no_neighborhood"


def _id(kind: str, key: object) -> str:
    return str(uuid.uuid5(_NAMESPACE, f"{kind}:{key}"))


def _lot(x: float, y: float, w: float, d: float, points: int) -> shapely.MultiPolygon:
    """A lot of w by d meters, x and y meters from the origin, with `points` around its outline."""
    per_side = max(1, (points - 1) // 4)
    t = np.arange(per_side) / per_side
    # A slight bulge, so extra points aren't on a straight line and can't be simplified away.
    bulge = 0.02 * np.sin(np.pi * t)
    ring = np.concatenate(
        [
            np.c_[t, -bulge],
            np.c_[1 + bulge, t],
            np.c_[1 - t, 1 + bulge],
            np.c_[-bulge, 1 - t],
        ]
    )
    lat = ORIGIN[1] + (y + ring[:, 1] * d) / 111_320
    lon = ORIGIN[0] + (x + ring[:, 0] * w) / (111_320 * np.cos(np.radians(ORIGIN[1])))
    return shapely.MultiPolygon([shapely.Polygon(np.c_[lon, lat])])


def true_value(p: dict[str, Any], *, vacant: bool = False) -> tuple[float, float]:
    """What a parcel's land and buildings are worth on the legal date."""
    place = NEIGHBORHOODS[p["neighborhood"]]
    land = 0.0 if p["kind"] == "condo" else 55_000 * place * (p["land"] / 700) ** 0.5
    if vacant or p["kind"] == "vacant":
        return land, 0.0
    rate = {"house": 1_500, "condo": 2_300, "shop": 1_250}[p["kind"]]
    age = LEGAL_AS_OF.year - p["year"]
    building = (
        rate
        * p["area"] ** 0.95
        * QUALITIES[p["quality"]]
        * CONDITIONS[p["condition"]]
        * (1 - 0.004 * min(age, 80))
        * place**0.5
    )
    return land, building + (9_000 if p["garage"] else 0)


def _parcels(rng: np.random.Generator, count: int, points: int) -> list[dict[str, Any]]:
    names = list(NEIGHBORHOODS)
    columns = int(np.ceil(np.sqrt(count)))
    parcels: list[dict[str, Any]] = []
    stack_shape = None
    for i in range(count):
        col, row = i % columns, i // columns
        kind = str(rng.choice(["house", "vacant", "shop"], p=[0.82, 0.12, 0.06]))
        w, d = float(rng.uniform(18, 34)), float(rng.uniform(26, 42))
        # Every 100 parcels, eight condos share one shape.
        stacked = i % 100 < 8
        if stacked:
            kind = "condo"
            if i % 100 == 0:
                stack_shape = _lot(col * 40, row * 50, 34, 42, points)
        size = {"house": (4.95, 0.25), "condo": (4.45, 0.2), "shop": (5.6, 0.35), "vacant": (0, 0)}
        parcels.append(
            {
                "i": i,
                "id": _id("parcel", i),
                "kind": kind,
                # Bands of streets, so a neighborhood is one place on the map.
                "neighborhood": names[min(len(names) - 1, col * len(names) // columns)],
                "shape": stack_shape if stacked else _lot(col * 40, row * 50, w, d, points),
                "land": w * d,
                "area": float(np.exp(rng.normal(*size[kind]))) if kind != "vacant" else 0.0,
                "year": int(rng.integers(1935, 2020)),
                "quality": str(rng.choice(list(QUALITIES), p=[0.15, 0.5, 0.27, 0.08])),
                "condition": str(rng.choice(list(CONDITIONS), p=[0.12, 0.5, 0.38])),
                "garage": kind == "house" and rng.random() < 0.3,
                "view": bool(rng.random() < 0.1),
                "cases": {AwkwardCase.STACKED_CONDO} if stacked else set(),
            }
        )
    return parcels


def _assign_cases(rng: np.random.Generator, parcels: list[dict[str, Any]]) -> None:
    houses = [p for p in parcels if p["kind"] == "house"]
    order = rng.permutation(len(houses))
    each = max(3, len(parcels) // 400)
    singles = [c for c in AwkwardCase if c != AwkwardCase.STACKED_CONDO]
    if len(houses) < each * len(singles) * 2:
        raise ValueError("Too few parcels for the awkward cases. Ask for at least 200.")
    for n, case in enumerate(singles):
        for k in order[n * each : (n + 1) * each]:
            p = houses[k]
            p["cases"].add(case)
            if case in (AwkwardCase.SEVERAL_BUILDINGS, AwkwardCase.NO_PRIMARY):
                p["garage"] = True


def _sales(rng: np.random.Generator, parcels: list[dict[str, Any]]) -> list[dict[str, Any]]:
    must_sell = set(AwkwardCase) - {AwkwardCase.STACKED_CONDO}
    window = (LEGAL_AS_OF - SALES_SINCE).days
    sales: list[dict[str, Any]] = []
    for p in parcels:
        if not (p["cases"] & must_sell) and rng.random() > 0.5:
            continue
        days = int(rng.integers(1, window))
        if AwkwardCase.BUILT_AFTER_SALE in p["cases"] or AwkwardCase.RETIRED in p["cases"]:
            days = int(rng.integers(window // 2, window - 400))  # early enough to change since
        when = LEGAL_AS_OF - dt.timedelta(days=days)
        land, building = true_value(p, vacant=AwkwardCase.BUILT_AFTER_SALE in p["cases"])
        growth = (1 + YEARLY_GROWTH) ** (-days / 365.25)
        code = str(rng.choice(["Qualified", "Family", "Foreclosure"], p=[0.9, 0.06, 0.04]))
        if p["cases"] & must_sell:
            code = "Qualified"
        price = (land + building) * growth * float(np.exp(rng.normal(0, 0.07)))
        price *= {"Qualified": 1.0, "Family": 0.4, "Foreclosure": 0.6}[code]
        codes, share, others = [code], 1.0, []
        if AwkwardCase.ZERO_SALE in p["cases"]:
            price = 0.0
        if AwkwardCase.PARTIAL_SALE in p["cases"]:
            price, share = price / 2, 0.5
        if AwkwardCase.SEVERAL_CODES in p["cases"]:
            codes = ["Qualified", "Foreclosure"]
        if AwkwardCase.SEVERAL_PARCEL_SALE in p["cases"]:
            others = [parcels[(p["i"] + 1) % len(parcels)]]
        sales.append(
            {
                "id": _id("sale", p["i"]),
                "parcel": p,
                "when": when,
                "price": round(price, -2),
                "codes": codes,
                "share": share,
                "others": others,
            }
        )
    return sales


def _rows(
    rng: np.random.Generator, parcels: list[dict[str, Any]], sales: list[dict[str, Any]]
) -> dict[str, list[dict[str, Any]]]:
    rows: dict[str, list[dict[str, Any]]] = {name: [] for name in FILES}
    sold = {s["parcel"]["i"]: s["when"] for s in sales}

    for name in NEIGHBORHOODS:
        rows["neighborhoods"].append(
            {
                "neighborhood_id": _id("neighborhood", name),
                "neighborhood_definition_id": _id("definition", "legal"),
                "name": name,
            }
        )
    rows["neighborhood_definitions"].append(
        {"neighborhood_definition_id": _id("definition", "legal"), "name": "Assessor neighborhoods"}
    )
    for kind, (code, name, type_code, type_name) in LAND_USES.items():
        type_id = _id("land_use_type", type_code)
        rows["land_uses"].append(
            {
                "land_use_id": _id("land_use", kind),
                "land_use_type_id": type_id,
                "code": code,
                "name": name,
            }
        )
        if type_id not in {r["land_use_type_id"] for r in rows["land_use_types"]}:
            rows["land_use_types"].append(
                {"land_use_type_id": type_id, "code": type_code, "name": type_name}
            )
    for kind, name in BUILDING_TYPES.items():
        rows["improvement_types"].append(
            {"improvement_type_id": _id("improvement_type", kind), "name": name}
        )
    for name, m in QUALITIES.items():
        rows["improvement_qualities"].append(
            {
                "improvement_quality_id": _id("quality", name),
                "name": name,
                "quality_adjustment_modifier": m,
            }
        )
    for name, m in CONDITIONS.items():
        rows["improvement_conditions"].append(
            {
                "improvement_condition_id": _id("condition", name),
                "name": name,
                "depreciation_modifier": m,
            }
        )
    rows["transfer_code_types"].append(
        {"transfer_code_type_id": _id("code_type", "sale"), "name": "Sale validity"}
    )
    for name, description in CODES.items():
        rows["transfer_codes"].append(
            {
                "transfer_code_id": _id("code", name),
                "transfer_code_type_id": _id("code_type", "sale"),
                "name": name,
                "description": description,
            }
        )

    areas = shapely.area(np.array([p["shape"] for p in parcels])) * (
        111_320**2 * np.cos(np.radians(ORIGIN[1]))
    )
    for p, shape_area in zip(parcels, areas, strict=True):
        cases = p["cases"]
        ends = None
        if AwkwardCase.RETIRED in cases:
            ends = sold[p["i"]] + dt.timedelta(days=200)
        built = None
        if AwkwardCase.BUILT_AFTER_SALE in cases:
            built = sold[p["i"]] + dt.timedelta(days=200)
        address = _id("address", p["i"])
        centroid = shapely.centroid(p["shape"])
        rows["addresses"].append(
            {
                "address_id": address,
                "formatted_address": f"{100 + p['i']} Example Street, {p['neighborhood']}",
                "locality": p["neighborhood"],
                "longitude": centroid.x,
                "latitude": centroid.y,
            }
        )
        no_area = AwkwardCase.NO_LAND_AREA in cases or p["kind"] == "condo"
        base = {
            "parcel_id": p["id"],
            "legacy_id": f"P{p['i']:06d}",
            "address_id": address,
            "land_area_sq_m": None if no_area else p["land"],
            "properties.view": p["view"],
        }
        if built:
            rows["parcels"].append(
                base | {"land_use_id": _id("land_use", "vacant"), "valid_to": built}
            )
        rows["parcels"].append(
            base
            | {"land_use_id": _id("land_use", p["kind"]), "valid_from": built, "valid_to": ends}
        )
        if AwkwardCase.NO_SHAPE not in cases:
            rows["parcel_geometry"].append(
                {
                    "parcel_id": p["id"],
                    "valid_to": ends,
                    "geometry": shapely.to_wkb(p["shape"]),
                    "centroid_longitude": centroid.x,
                    "centroid_latitude": centroid.y,
                    "geodesic_area_sq_m": float(shape_area),
                }
            )
        if AwkwardCase.NO_NEIGHBORHOOD not in cases:
            rows["parcel_neighborhoods"].append(
                {
                    "parcel_id": p["id"],
                    "neighborhood_id": _id("neighborhood", p["neighborhood"]),
                    "valid_to": ends,
                }
            )

        land, building = true_value(p)
        p["true_value"] = land + building
        office = 0.94 * float(np.exp(rng.normal(0, 0.12)))
        if ends is None:
            rows["parcel_values"].append(_value("parcel_id", p["id"], land * office))
        if p["kind"] == "vacant":
            continue
        buildings = [(p["kind"], p["area"], True)] + (
            [("garage", 36.0, False)] if p["garage"] else []
        )
        for n, (kind, area, primary) in enumerate(buildings):
            improvement = _id("improvement", f"{p['i']}/{n}")
            main = n == 0
            rows["improvements"].append(
                {
                    "improvement_id": improvement,
                    "legacy_id": f"B{p['i']:06d}-{n}",
                    "valid_from": built,
                    "valid_to": ends,
                    "improvement_type_id": _id("improvement_type", kind),
                    "improvement_condition_id": _id("condition", p["condition"]) if main else None,
                    "improvement_quality_id": _id("quality", p["quality"]) if main else None,
                    "area_sq_m": None if AwkwardCase.NO_BUILDING_SIZE in cases else area,
                    "full_bathrooms": 1 + int(area > 150) if main else None,
                    "half_bathrooms": int(area > 120) if main else None,
                    "bedrooms": int(np.clip(area // 45, 1, 6)) if main and kind != "shop" else None,
                    "year_built": p["year"],
                    "effective_year_built": p["year"],
                    "units": 1 if main else None,
                    "properties.roof": "metal" if p["view"] else "shingle",
                }
            )
            rows["parcel_improvements"].append(
                {
                    "parcel_id": p["id"],
                    "improvement_id": improvement,
                    "is_primary": primary and AwkwardCase.NO_PRIMARY not in cases,
                    "valid_from": built,
                    "valid_to": ends,
                }
            )
            if ends is None:
                part = 9_000.0 if not main else building - (9_000 if p["garage"] else 0)
                rows["improvement_values"].append(
                    _value("improvement_id", improvement, part * office)
                )

    for n, s in enumerate(sales):
        rows["sales"].append(
            {
                "sale_id": s["id"],
                "legacy_id": f"S{n:06d}",
                "transfer_timestamp": s["when"],
                "transfer_amount": s["price"],
                "deed_book": str(100 + n // 500),
                "deed_page": str(1 + n % 500),
            }
        )
        for q in [s["parcel"], *s["others"]]:
            rows["sale_parcels"].append(
                {"sale_id": s["id"], "parcel_id": q["id"], "transferred_share": s["share"]}
            )
        for code in s["codes"]:
            rows["sale_codes"].append({"sale_id": s["id"], "transfer_code_id": _id("code", code)})
    return rows


def _value(key: str, record: str, amount: float) -> dict[str, Any]:
    return {key: record, "market_value": round(amount, 2), "assessed_value": round(amount, 2)}


def _table(name: str, rows: list[dict[str, Any]]) -> pa.Table:
    file = FILES[name]
    fields = list(file.schema)
    if file.has_properties:
        for column in sorted({c for r in rows for c in r if c.startswith("properties.")}):
            kind = pa.bool_() if column == "properties.view" else pa.string()
            fields.append(pa.field(column, kind))
    arrays = []
    for f in fields:
        values = [r.get(f.name) for r in rows]
        if pa.types.is_decimal(f.type):
            # Arrow won't turn floats into decimals of a smaller scale by itself.
            floats = pa.array(values, pa.float64())
            arrays.append(floats.cast(f.type, safe=False))
        else:
            arrays.append(pa.array(values, f.type))
    return pa.Table.from_arrays(arrays, schema=pa.schema(fields))


def _type_name(kind: pa.DataType) -> str:
    if pa.types.is_decimal(kind):
        return f"decimal({kind.precision},{kind.scale})"  # type: ignore[attr-defined]
    if pa.types.is_timestamp(kind):
        return "timestamp"
    return {"bool": "boolean", "binary": "geometry"}.get(str(kind), str(kind))


def generate(
    out: Path,
    *,
    parcels: int = 2_000,
    seed: int = 1,
    outline_points: int = 5,
    valuation: bool = True,
) -> Path:
    """Write a dataset to `out/dataset`, and the truth to `out/answers.parquet`.

    Returns the dataset's folder. The answers are for tests: nothing that values parcels may
    read them.
    """
    rng = np.random.default_rng(seed)
    made = _parcels(rng, parcels, outline_points)
    _assign_cases(rng, made)
    sales = _sales(rng, made)
    rows = _rows(rng, made, sales)

    folder = out / "dataset"
    folder.mkdir(parents=True, exist_ok=True)
    files = []
    for name, file in FILES.items():
        if file.needs_valuation and not valuation:
            continue
        table = _table(name, rows[name])
        path = folder / f"{name}.parquet"
        if name == "parcel_geometry":
            frame = table.drop_columns(["geometry"]).to_pandas()
            shapes = shapely.from_wkb(np.array([r["geometry"] for r in rows[name]], dtype=object))
            shaped = gpd.GeoDataFrame(frame, geometry=shapes, crs="EPSG:4326")
            shaped[table.schema.names].to_parquet(path, index=False)
        else:
            pq.write_table(table, path)
        data = path.read_bytes()
        files.append(
            {
                "name": name,
                "format": "geoparquet" if name == "parcel_geometry" else "parquet",
                "row_count": table.num_rows,
                "size_bytes": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
                "columns": [
                    {"name": f.name, "type": _type_name(f.type), "nullable": f.nullable}
                    for f in table.schema
                ],
            }
        )
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "dataset_id": _id("dataset", f"{parcels}/{seed}/{outline_points}/{valuation}"),
        "legal_as_of": LEGAL_AS_OF.isoformat(),
        "read_at": LEGAL_AS_OF.isoformat(),
        "sales_since": SALES_SINCE.isoformat(),
        "transfer_code_ids": None,
        "valuation": {"id": _id("valuation", 1), "valuation_date": "2025-01-01"}
        if valuation
        else None,
        "files": files,
    }
    (folder / "manifest.json").write_text(json.dumps(manifest, indent=2))
    answers = pa.table(
        {
            "parcel_id": [p["id"] for p in made],
            "true_value": [p["true_value"] for p in made],
            "kind": [p["kind"] for p in made],
            "cases": [sorted(p["cases"]) for p in made],
        }
    )
    pq.write_table(answers, out / "answers.parquet")
    return folder
