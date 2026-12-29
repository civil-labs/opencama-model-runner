"""Turns a civil-os modeling dataset into one file of parcels and one of sales.

civil-os splits a parcel over several files and keeps a version for each period. The parcels use
the versions in effect on the dataset's legal date. A sale uses the versions in effect on its own
date. Both files are in metric units and hold nothing that depends on a project, so a dataset is
prepared once. The backend draws maps, previews groups and lists sales from them.
"""

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from .dataset_schema import FILES, SCHEMA_MAJOR

NEIGHBORHOOD_PREFIX = "neighborhood_"
PARCEL_PROPERTY_PREFIX = "parcel_x_"
BUILDING_PROPERTY_PREFIX = "bldg_x_"
WEB_MERCATOR = "EPSG:3857"
# Mercator can't show the poles, and maps stop here.
_MAX_LATITUDE = 85.05


class DatasetError(Exception):
    """A dataset that can't be used, in words the user can read."""


@dataclass
class Field:
    """A characteristic that rules and models can use."""

    name: str
    label: str
    type: str  # number, text or boolean
    building: bool = False
    # Areas are stored in square meters and shown in the project's units.
    area: bool = False


@dataclass
class Summary:
    """What the Data step shows, saved as dataset.json."""

    dataset_id: str
    schema_version: str
    legal_as_of: str
    sales_since: str
    has_valuation: bool
    counts: dict[str, int]
    problems: dict[str, int]
    fields: list[Field]
    neighborhood_definitions: list[dict[str, str]]
    transfer_codes: list[dict[str, Any]] = field(default_factory=list)

    def write(self, path: Path) -> None:
        path.write_text(json.dumps(self, default=lambda o: o.__dict__, indent=2))


@dataclass(frozen=True)
class Prepared:
    """A prepared dataset, as `prepare` wrote it."""

    parcels: pd.DataFrame
    sales: pd.DataFrame
    info: dict[str, Any]

    @classmethod
    def load(cls, folder: Path) -> "Prepared":
        return cls(
            pd.read_parquet(folder / "parcels.parquet"),
            pd.read_parquet(folder / "sales.parquet"),
            json.loads((folder / "dataset.json").read_text()),
        )

    @property
    def fields(self) -> dict[str, dict[str, Any]]:
        return {f["name"]: f for f in self.info["fields"]}


class Dataset:
    """Reads a dataset's files, checking the manifest first."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        try:
            self.manifest = json.loads((folder / "manifest.json").read_text())
        except (OSError, ValueError) as e:
            raise DatasetError("The dataset has no readable manifest.") from e
        version = str(self.manifest.get("schema_version", ""))
        if version.split(".")[0] != str(SCHEMA_MAJOR):
            raise DatasetError(
                f"This dataset uses schema version {version or 'unknown'}. "
                f"This version of Model Runner reads version {SCHEMA_MAJOR}."
            )
        self.names = {f["name"] for f in self.manifest["files"]}

    def read(self, name: str) -> pd.DataFrame:
        if name not in self.names:
            if FILES[name].needs_valuation:
                return FILES[name].schema.empty_table().to_pandas()
            raise DatasetError(f"The dataset is missing its {name} file.")
        path = self.folder / f"{name}.parquet"
        if name == "parcel_geometry":
            return pd.DataFrame(gpd.read_parquet(path))
        frame = pd.read_parquet(path)
        for f in FILES[name].schema:
            if str(f.type).startswith("decimal"):
                frame[f.name] = frame[f.name].astype("float64")
        return frame


def in_effect(versions: pd.DataFrame, when: pd.Timestamp | str) -> pd.DataFrame:
    """The versions in effect at a time: one time for all, or a column holding each row's own."""
    at = versions[when] if isinstance(when, str) else when
    starts, ends = versions["valid_from"], versions["valid_to"]
    return versions[(starts.isna() | (starts <= at)) & (ends.isna() | (ends > at))]


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_") or "field"


def _property_names(frame: pd.DataFrame, prefix: str) -> dict[str, str]:
    """`properties.*` columns, renamed so that every tool accepts them, without two the same."""
    names: dict[str, str] = {}
    for column in [c for c in frame.columns if c.startswith("properties.")]:
        base = name = prefix + _slug(column.removeprefix("properties."))
        n = 2
        while name in names.values():
            name, n = f"{base}_{n}", n + 1
        names[column] = name
    return names


def _kind(series: pd.Series) -> str:
    if pd.api.types.is_bool_dtype(series):
        return "boolean"
    if pd.api.types.is_numeric_dtype(series):
        return "number"
    # A nullable boolean column reads as objects.
    values = series.dropna()
    return "boolean" if len(values) and all(isinstance(v, bool) for v in values) else "text"


class _Characteristics:
    """What a parcel was like at a time: its own attributes and its buildings'."""

    def __init__(self, data: Dataset) -> None:
        uses = data.read("land_uses").merge(
            data.read("land_use_types")[["land_use_type_id", "name"]].rename(
                columns={"name": "land_use_type"}
            ),
            on="land_use_type_id",
            how="left",
        )
        parcels = data.read("parcels")
        self.parcel_properties = _property_names(parcels, PARCEL_PROPERTY_PREFIX)
        self.parcels = parcels.rename(columns=self.parcel_properties).merge(
            uses.rename(columns={"name": "land_use", "code": "land_use_code"}),
            on="land_use_id",
            how="left",
        )
        self.shapes = data.read("parcel_geometry")
        self.neighborhoods = data.read("parcel_neighborhoods").merge(
            data.read("neighborhoods")[["neighborhood_id", "neighborhood_definition_id", "name"]],
            on="neighborhood_id",
        )
        self.definitions = data.read("neighborhood_definitions").sort_values("name")
        self.links = data.read("parcel_improvements")
        buildings = data.read("improvements")
        self.building_properties = _property_names(buildings, BUILDING_PROPERTY_PREFIX)
        types = data.read("improvement_types")[["improvement_type_id", "name"]]
        qualities = data.read("improvement_qualities")[
            ["improvement_quality_id", "name", "quality_adjustment_modifier"]
        ]
        conditions = data.read("improvement_conditions")[
            ["improvement_condition_id", "name", "depreciation_modifier"]
        ]
        self.buildings = (
            buildings.rename(columns=self.building_properties)
            .merge(
                types.rename(columns={"name": "bldg_type"}), on="improvement_type_id", how="left"
            )
            .merge(
                qualities.rename(
                    columns={
                        "name": "bldg_quality",
                        "quality_adjustment_modifier": "bldg_quality_num",
                    }
                ),
                on="improvement_quality_id",
                how="left",
            )
            .merge(
                conditions.rename(
                    columns={
                        "name": "bldg_condition",
                        "depreciation_modifier": "bldg_condition_num",
                    }
                ),
                on="improvement_condition_id",
                how="left",
            )
        )

        # A building's own modifier is used over its quality's or condition's.
        for name, override in (
            ("bldg_quality_num", "quality_adjustment_modifier_override"),
            ("bldg_condition_num", "depreciation_modifier_override"),
        ):
            self.buildings[name] = self.buildings[override].fillna(self.buildings[name])

    def at(self, rows: pd.DataFrame, keys: list[str]) -> pd.DataFrame:
        """Adds each row's characteristics. `rows` has `keys`, a `parcel_id`, and a time `at`."""
        wanted = rows[[*keys, "at"]]

        def current(table: pd.DataFrame, on: str = "parcel_id") -> pd.DataFrame:
            found = in_effect(wanted.merge(table, on=on), "at")
            return found.drop(columns=["valid_from", "valid_to", "at"]).drop_duplicates(keys)

        out = rows.merge(
            current(self.parcels)[
                [
                    *keys,
                    "land_use",
                    "land_use_code",
                    "land_use_type",
                    "land_area_sq_m",
                    *self.parcel_properties.values(),
                ]
            ],
            on=keys,
            how="left",
        ).merge(current(self.shapes), on=keys, how="left")
        for definition in self.definitions["neighborhood_definition_id"]:
            of = self.neighborhoods[self.neighborhoods["neighborhood_definition_id"] == definition]
            named = current(of)[[*keys, "name"]].rename(
                columns={"name": neighborhood_column(definition)}
            )
            out = out.merge(named, on=keys, how="left")
        return out.merge(self._buildings_at(wanted, keys), on=keys, how="left")

    def _buildings_at(self, wanted: pd.DataFrame, keys: list[str]) -> pd.DataFrame:
        links = in_effect(wanted.merge(self.links, on="parcel_id"), "at")
        links = links.drop(columns=["valid_from", "valid_to"])
        standing = in_effect(links.merge(self.buildings, on="improvement_id"), "at")
        # The main building: the one marked primary, or else the largest. IDs settle a tie, so
        # the same dataset always gives the same answer.
        standing = standing.sort_values(
            [*keys, "is_primary", "area_sq_m", "improvement_id"],
            ascending=[*[True] * len(keys), False, False, True],
            na_position="last",
        )
        main = standing.drop_duplicates(keys)[
            [
                *keys,
                "bldg_type",
                "year_built",
                "effective_year_built",
                "bldg_quality",
                "bldg_quality_num",
                "bldg_condition",
                "bldg_condition_num",
                *self.building_properties.values(),
            ]
        ].rename(
            columns={
                "year_built": "bldg_year_built",
                "effective_year_built": "bldg_effective_year_built",
            }
        )
        groups = standing.groupby(keys, sort=False)
        # min_count keeps a sum of nothing but blanks blank, instead of 0.
        sums = groups[["area_sq_m", "units", "bedrooms", "full_bathrooms", "half_bathrooms"]].sum(
            min_count=1
        )
        sums["bldg_count"] = groups.size()
        return main.merge(
            sums.reset_index().rename(
                columns={
                    "area_sq_m": "bldg_area_sq_m",
                    "units": "bldg_units",
                    "bedrooms": "bldg_rooms_bed",
                    "full_bathrooms": "bldg_rooms_bath_full",
                    "half_bathrooms": "bldg_rooms_bath_half",
                }
            ),
            on=keys,
        )


def neighborhood_column(definition_id: str) -> str:
    return NEIGHBORHOOD_PREFIX + definition_id.replace("-", "")


def _tidy(frame: pd.DataFrame) -> pd.DataFrame:
    """Rules that hold for a parcel today and at a sale."""
    frame["bldg_count"] = frame["bldg_count"].fillna(0).astype("int32")
    frame["is_vacant"] = frame["bldg_count"] == 0
    size = frame["bldg_area_sq_m"]
    frame["bldg_area_sq_m"] = size.where(size > 0).mask(frame["is_vacant"], 0.0)
    # openavmkit takes a blank size for vacant land, so these can't be valued.
    frame["size_missing"] = frame["bldg_area_sq_m"].isna()
    land = frame["land_area_sq_m"]
    frame["land_area_sq_m"] = land.where(land > 0)
    return frame


def _land_area(frame: pd.DataFrame) -> pd.Series:
    """Blank land areas filled from the parcel's shape, unless other parcels share that shape."""
    shape = shapely.to_wkb(frame["geometry"].to_numpy())
    shared = pd.Series(shape, index=frame.index).where(frame["geometry"].notna())
    alone = shared.notna() & ~shared.duplicated(keep=False)
    return frame["land_area_sq_m"].fillna(frame["geodesic_area_sq_m"].where(alone))


def _existing_values(data: Dataset, links: pd.DataFrame) -> pd.DataFrame:
    """The office's values: the parcel's own, which is its land, plus its improvements'."""
    land = data.read("parcel_values").set_index("parcel_id")["market_value"]
    buildings = data.read("improvement_values")[["improvement_id", "market_value"]]
    each = links.merge(buildings, on="improvement_id", how="left")
    total = each.groupby("parcel_id")["market_value"].agg(
        sum="sum", complete=lambda v: v.notna().all()
    )
    out = pd.DataFrame({"existing_land_value": land})
    out["existing_building_value"] = total["sum"].reindex(out.index).fillna(0.0)
    complete = total["complete"].reindex(out.index)
    # A building with no value: the total isn't known.
    out["existing_value"] = (out["existing_land_value"] + out["existing_building_value"]).where(
        complete.isna() | complete.eq(True)
    )
    return out.reset_index(names="parcel_id")


def prepare(dataset: Path, out: Path) -> Summary:
    """Write parcels.parquet, sales.parquet and dataset.json to `out`."""
    data = Dataset(dataset)
    legal = pd.Timestamp(data.manifest["legal_as_of"])
    characteristics = _Characteristics(data)

    live = in_effect(characteristics.parcels, legal).drop_duplicates("parcel_id")
    parcels = live[["parcel_id", "legacy_id", "address_id"]].assign(at=legal)
    parcels = _tidy(characteristics.at(parcels, ["parcel_id"])).drop(columns="at")
    parcels["land_area_sq_m"] = _land_area(parcels)
    addresses = data.read("addresses")[["address_id", "formatted_address"]]
    parcels = (
        parcels.merge(addresses, on="address_id", how="left")
        .drop(columns="address_id")
        .rename(
            columns={
                "formatted_address": "address",
                "centroid_longitude": "longitude",
                "centroid_latitude": "latitude",
            }
        )
    )
    has_valuation = "parcel_values" in data.names
    if has_valuation:
        links = in_effect(characteristics.links, legal)[["parcel_id", "improvement_id"]]
        parcels = parcels.merge(_existing_values(data, links), on="parcel_id", how="left")
    else:
        parcels["existing_value"] = np.nan
        parcels["existing_land_value"] = np.nan
        parcels["existing_building_value"] = np.nan

    sales = _sales(data, characteristics, parcels)
    fields = _fields(characteristics, parcels)
    out.mkdir(parents=True, exist_ok=True)
    _write_parcels(parcels, out / "parcels.parquet")
    sales.to_parquet(out / "sales.parquet", index=False)

    codes = data.read("transfer_codes")
    used = data.read("sale_codes")["transfer_code_id"].value_counts()
    first_definition = [
        neighborhood_column(d) for d in characteristics.definitions["neighborhood_definition_id"]
    ]
    single = sales.drop_duplicates("sale_id")
    summary = Summary(
        dataset_id=data.manifest["dataset_id"],
        schema_version=data.manifest["schema_version"],
        legal_as_of=data.manifest["legal_as_of"],
        sales_since=data.manifest["sales_since"],
        has_valuation=has_valuation,
        counts={
            "parcels": len(parcels),
            "buildings": int(parcels["bldg_count"].sum()),
            "sales": len(data.read("sales")),
        },
        problems={
            "no_shape": int(parcels["geometry"].isna().sum()),
            "no_land_area": int(parcels["land_area_sq_m"].isna().sum()),
            "no_neighborhood": int(parcels[first_definition].isna().all(axis=1).sum())
            if first_definition
            else len(parcels),
            "no_building_size": int(parcels["size_missing"].sum()),
            "sale_without_parcel": len(data.read("sales")) - len(single),
            "sale_of_retired_parcel": int((~single["parcel_is_live"]).sum()),
        },
        fields=fields,
        neighborhood_definitions=[
            {"id": i, "name": str(d.name), "column": neighborhood_column(i)}
            for d in characteristics.definitions.itertuples(index=False)
            for i in [str(d.neighborhood_definition_id)]
        ],
        transfer_codes=[
            {
                "id": c.transfer_code_id,
                "name": c.name,
                "description": c.description,
                "sales": int(used.get(c.transfer_code_id, 0)),
            }
            for c in codes.sort_values("name").itertuples(index=False)
        ],
    )
    summary.write(out / "dataset.json")
    return summary


def _sales(data: Dataset, characteristics: _Characteristics, parcels: pd.DataFrame) -> pd.DataFrame:
    """One row per sale and parcel, with the parcel as it was on the day."""
    sales = data.read("sales")
    covered = data.read("sale_parcels")
    codes = data.read("sale_codes").groupby("sale_id")["transfer_code_id"].agg(sorted)
    rows = sales.merge(covered, on="sale_id").rename(
        columns={
            "transfer_timestamp": "sold_at",
            "transfer_amount": "price",
            "transferred_share": "share",
        }
    )
    rows["at"] = rows["sold_at"]
    out = _tidy(characteristics.at(rows, ["sale_id", "parcel_id"])).drop(
        columns=["at", "geometry", "geodesic_area_sq_m"]
    )
    out = out.rename(columns={"centroid_longitude": "longitude", "centroid_latitude": "latitude"})
    out["parcel_count"] = out.groupby("sale_id")["parcel_id"].transform("size").astype("int32")
    listed = out["sale_id"].map(codes)
    out["codes"] = [c if isinstance(c, list) else [] for c in listed]
    today = parcels.set_index("parcel_id")
    out["parcel_is_live"] = out["parcel_id"].isin(today.index)
    # A blank area at the sale takes today's, which may come from the shape.
    out["land_area_sq_m"] = out["land_area_sq_m"].fillna(
        out["parcel_id"].map(today["land_area_sq_m"])
    )
    # Built on or cleared since, so today's value can't be compared with the price.
    out["changed_since"] = (
        out["is_vacant"]
        .ne(out["parcel_id"].map(today["is_vacant"]).astype("boolean"))
        .fillna(False)
        .astype(bool)
    )
    return out.sort_values(["sold_at", "sale_id", "parcel_id"], ignore_index=True)


def _fields(characteristics: _Characteristics, parcels: pd.DataFrame) -> list[Field]:
    fields = [
        Field("land_use", "Land use", "text"),
        Field("land_use_type", "Land use type", "text"),
        Field("land_area_sq_m", "Land area", "number", area=True),
        Field("latitude", "Latitude", "number"),
        Field("longitude", "Longitude", "number"),
        Field("is_vacant", "Vacant", "boolean"),
        Field("bldg_type", "Building type", "text", building=True),
        Field("bldg_area_sq_m", "Building area", "number", building=True, area=True),
        Field("bldg_count", "Buildings", "number", building=True),
        Field("bldg_units", "Units", "number", building=True),
        Field("bldg_year_built", "Year built", "number", building=True),
        Field("bldg_effective_year_built", "Effective year built", "number", building=True),
        Field("bldg_quality", "Quality", "text", building=True),
        Field("bldg_quality_num", "Quality rating", "number", building=True),
        Field("bldg_condition", "Condition", "text", building=True),
        Field("bldg_condition_num", "Condition rating", "number", building=True),
        Field("bldg_rooms_bed", "Bedrooms", "number", building=True),
        Field("bldg_rooms_bath_full", "Full bathrooms", "number", building=True),
        Field("bldg_rooms_bath_half", "Half bathrooms", "number", building=True),
    ]
    for names, building in (
        (characteristics.parcel_properties, False),
        (characteristics.building_properties, True),
    ):
        for column, name in names.items():
            label = column.removeprefix("properties.")
            fields.append(Field(name, label, _kind(parcels[name]), building=building))
    return fields


def _write_parcels(parcels: pd.DataFrame, path: Path) -> None:
    """Sorted by place, with shapes in Web Mercator and their bounds, so a tile reads little."""
    shapes = gpd.GeoSeries(parcels["geometry"], crs="EPSG:4326")
    latitude = parcels["latitude"].clip(-_MAX_LATITUDE, _MAX_LATITUDE)
    points = gpd.GeoSeries(
        gpd.points_from_xy(parcels["longitude"], latitude), index=parcels.index, crs="EPSG:4326"
    ).to_crs(WEB_MERCATOR)
    drawn = shapes.to_crs(WEB_MERCATOR)
    out = parcels.drop(columns=["geometry", "geodesic_area_sq_m"])
    out[["min_x", "min_y", "max_x", "max_y"]] = drawn.bounds
    out["point_x"], out["point_y"] = points.x, points.y
    out["shape"] = drawn.to_wkb()
    has_shape = drawn.notna()
    if has_shape.any():
        out["order"] = gpd.GeoSeries(drawn[has_shape]).hilbert_distance()
    else:
        out["order"] = np.nan
    out = out.sort_values(["order", "parcel_id"], ignore_index=True).drop(columns="order")
    out.to_parquet(path, index=False, row_group_size=10_000)
