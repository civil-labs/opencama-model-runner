import json
import shutil
from collections.abc import Callable
from pathlib import Path

import geopandas as gpd
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from model_runner_worker.prepare import DatasetError, Prepared, in_effect, prepare
from model_runner_worker.synthetic import AwkwardCase, generate

Cases = Callable[[AwkwardCase], list[str]]


def _raw(county: Path, name: str) -> pd.DataFrame:
    """A file's rows, with only the versions still in effect."""
    frame = pd.read_parquet(county / "dataset" / f"{name}.parquet")
    return frame[frame["valid_to"].isna()] if "valid_to" in frame else frame


@pytest.fixture(scope="session")
def parcels(prepared: Prepared) -> pd.DataFrame:
    return prepared.parcels.set_index("parcel_id")


@pytest.fixture(scope="session")
def buildings(county: Path) -> pd.DataFrame:
    links = _raw(county, "parcel_improvements")[["parcel_id", "improvement_id", "is_primary"]]
    frame = _raw(county, "improvements")
    return links.merge(frame.astype({"area_sq_m": "float64"}), on="improvement_id")


# One test for each part of the spec's mapping table.


def test_one_row_per_live_parcel(prepared: Prepared, with_case: Cases) -> None:
    assert prepared.parcels["parcel_id"].is_unique
    assert not set(prepared.parcels["parcel_id"]) & set(with_case(AwkwardCase.RETIRED))


def test_land_use(county: Path, parcels: pd.DataFrame) -> None:
    raw = _raw(county, "parcels").merge(_raw(county, "land_uses"), on="land_use_id")
    names = raw.drop_duplicates("parcel_id").set_index("parcel_id")["name"]
    assert (parcels["land_use"] == names.reindex(parcels.index)).all()
    assert set(parcels["land_use_type"]) <= set(_raw(county, "land_use_types")["name"])


def test_land_area(county: Path, parcels: pd.DataFrame) -> None:
    raw = _raw(county, "parcels").drop_duplicates("parcel_id").set_index("parcel_id")
    recorded = raw["land_area_sq_m"].astype("float64").reindex(parcels.index)
    known = recorded.notna()
    assert (parcels.loc[known, "land_area_sq_m"] == recorded[known]).all()


def test_neighborhood(county: Path, prepared: Prepared, parcels: pd.DataFrame) -> None:
    definition = prepared.info["neighborhood_definitions"][0]
    raw = _raw(county, "parcel_neighborhoods").merge(
        _raw(county, "neighborhoods"), on="neighborhood_id"
    )
    names = raw.drop_duplicates("parcel_id").set_index("parcel_id")["name"]
    got = parcels[definition["column"]].dropna()
    assert len(got) > 500
    assert (got == names.reindex(got.index)).all()


def test_place_and_address(county: Path, parcels: pd.DataFrame) -> None:
    raw = gpd.read_parquet(county / "dataset" / "parcel_geometry.parquet")
    raw = pd.DataFrame(raw).drop_duplicates("parcel_id").set_index("parcel_id")
    got = parcels[parcels["shape"].notna()]
    assert (got["longitude"] == raw["centroid_longitude"].reindex(got.index)).all()
    shapes = gpd.GeoSeries.from_wkb(got["shape"], crs="EPSG:3857")
    assert (shapes.bounds.to_numpy() == got[["min_x", "min_y", "max_x", "max_y"]]).all(axis=None)
    points = gpd.GeoSeries(
        gpd.points_from_xy(got["point_x"], got["point_y"]), index=got.index, crs="EPSG:3857"
    )
    assert shapes.distance(points).max() < 1
    assert parcels["address"].notna().any()


def test_building_sums(parcels: pd.DataFrame, buildings: pd.DataFrame) -> None:
    live = buildings[buildings["parcel_id"].isin(parcels.index)]
    for column, name in {
        "area_sq_m": "bldg_area_sq_m",
        "units": "bldg_units",
        "bedrooms": "bldg_rooms_bed",
        "full_bathrooms": "bldg_rooms_bath_full",
        "half_bathrooms": "bldg_rooms_bath_half",
    }.items():
        expected = live.groupby("parcel_id")[column].sum(min_count=1).dropna().astype("float64")
        got = parcels[name].reindex(expected.index).astype("float64")
        pd.testing.assert_series_equal(got, expected, check_names=False)
    counts = live.groupby("parcel_id").size()
    assert (parcels["bldg_count"].reindex(counts.index) == counts).all()


def test_main_building_describes_the_parcel(
    county: Path, parcels: pd.DataFrame, buildings: pd.DataFrame
) -> None:
    primary = buildings[buildings["is_primary"]].drop_duplicates("parcel_id")
    primary = primary[primary["parcel_id"].isin(parcels.index)].set_index("parcel_id")
    got = parcels.reindex(primary.index)
    assert (got["bldg_year_built"] == primary["year_built"]).all()
    assert (got["bldg_effective_year_built"] == primary["effective_year_built"]).all()
    for table, key, name, number in (
        ("improvement_types", "improvement_type_id", "bldg_type", None),
        (
            "improvement_qualities",
            "improvement_quality_id",
            "bldg_quality",
            "quality_adjustment_modifier",
        ),
        (
            "improvement_conditions",
            "improvement_condition_id",
            "bldg_condition",
            "depreciation_modifier",
        ),
    ):
        lookup = _raw(county, table).set_index(key)
        assert (got[name] == primary[key].map(lookup["name"])).all()
        if number:
            own = primary[f"{number}_override"].astype("float64")
            expected = own.fillna(primary[key].map(lookup[number]).astype("float64"))
            assert (got[f"{name}_num"] == expected).all()


def test_a_buildings_own_modifiers_win(county: Path, tmp_path: Path) -> None:
    shutil.copytree(county / "dataset", tmp_path / "dataset")
    path = tmp_path / "dataset" / "improvements.parquet"
    table = pq.read_table(path)
    for name in ("quality_adjustment_modifier_override", "depreciation_modifier_override"):
        i = table.schema.get_field_index(name)
        kind = table.schema.field(name).type
        table = table.set_column(i, name, pa.array([0.5] * len(table)).cast(kind))
    pq.write_table(table, path)
    prepare(tmp_path / "dataset", tmp_path / "prepared")
    parcels = Prepared.load(tmp_path / "prepared").parcels
    built = parcels[~parcels["is_vacant"]]
    assert (built[["bldg_quality_num", "bldg_condition_num"]] == 0.5).all(axis=None)


def test_existing_value_is_land_plus_buildings(
    county: Path, parcels: pd.DataFrame, buildings: pd.DataFrame
) -> None:
    land = _raw(county, "parcel_values").set_index("parcel_id")["market_value"].astype("float64")
    worth = _raw(county, "improvement_values").set_index("improvement_id")["market_value"]
    each = buildings.assign(v=buildings["improvement_id"].map(worth.astype("float64")))
    expected = land.add(each.groupby("parcel_id")["v"].sum(), fill_value=0).reindex(parcels.index)
    got = parcels["existing_value"].dropna()
    assert len(got) > 500
    assert (got - expected.reindex(got.index)).abs().max() < 0.01


def test_office_fields(prepared: Prepared) -> None:
    fields = prepared.fields
    assert fields["parcel_x_view"] == {
        "name": "parcel_x_view",
        "label": "view",
        "type": "boolean",
        "building": False,
        "area": False,
    }
    assert fields["bldg_x_roof"]["type"] == "text"
    assert fields["bldg_x_roof"]["building"]


def test_every_field_is_in_both_files(prepared: Prepared) -> None:
    assert set(prepared.fields) <= set(prepared.parcels.columns)
    assert set(prepared.fields) <= set(prepared.sales.columns)


# One test for each awkward case.


def test_condos_sharing_a_shape_keep_a_blank_land_area(
    parcels: pd.DataFrame, with_case: Cases
) -> None:
    condos = parcels.reindex(with_case(AwkwardCase.STACKED_CONDO))
    assert len(condos) > 0
    assert condos["shape"].notna().all()
    assert condos["land_area_sq_m"].isna().all()


def test_other_blank_land_areas_come_from_the_shape(
    county: Path, parcels: pd.DataFrame, with_case: Cases
) -> None:
    ids = with_case(AwkwardCase.NO_LAND_AREA)
    raw = pd.DataFrame(gpd.read_parquet(county / "dataset" / "parcel_geometry.parquet"))
    measured = raw.set_index("parcel_id")["geodesic_area_sq_m"].astype("float64")
    assert (parcels["land_area_sq_m"].reindex(ids) == measured.reindex(ids)).all()


def test_no_shape(parcels: pd.DataFrame, with_case: Cases) -> None:
    rows = parcels.reindex(with_case(AwkwardCase.NO_SHAPE))
    assert rows["land_use"].notna().all()
    assert rows[["shape", "latitude", "point_x"]].isna().all(axis=None)


def test_a_building_with_no_size_is_not_vacant_land(
    parcels: pd.DataFrame, with_case: Cases
) -> None:
    rows = parcels.reindex(with_case(AwkwardCase.NO_BUILDING_SIZE))
    assert rows["size_missing"].all()
    assert not rows["is_vacant"].any()
    vacant = parcels[parcels["is_vacant"]]
    assert (vacant["bldg_area_sq_m"] == 0).all()
    assert not vacant["size_missing"].any()


def test_several_buildings_count_together(parcels: pd.DataFrame, with_case: Cases) -> None:
    assert (parcels["bldg_count"].reindex(with_case(AwkwardCase.SEVERAL_BUILDINGS)) > 1).all()


def test_largest_building_is_the_main_one_when_none_is_primary(
    parcels: pd.DataFrame, buildings: pd.DataFrame, with_case: Cases
) -> None:
    ids = with_case(AwkwardCase.NO_PRIMARY)
    mine = buildings[buildings["parcel_id"].isin(ids)]
    largest = mine.sort_values("area_sq_m").groupby("parcel_id").tail(1).set_index("parcel_id")
    assert len(largest) == len(ids) > 0
    assert (parcels["bldg_year_built"].reindex(largest.index) == largest["year_built"]).all()


def test_a_sale_has_the_parcel_as_it_was_that_day(prepared: Prepared, with_case: Cases) -> None:
    sales = prepared.sales
    rows = sales[sales["parcel_id"].isin(with_case(AwkwardCase.BUILT_AFTER_SALE))]
    assert len(rows) > 0
    assert rows["is_vacant"].all()
    assert rows["changed_since"].all()
    now = prepared.parcels.set_index("parcel_id")
    assert not now["is_vacant"].reindex(rows["parcel_id"]).any()


def test_sales_of_retired_parcels(prepared: Prepared, with_case: Cases) -> None:
    sales = prepared.sales
    retired = sales["parcel_id"].isin(with_case(AwkwardCase.RETIRED))
    assert retired.any()
    assert (sales["parcel_is_live"] == ~retired).all()
    assert sales.loc[retired, "land_use"].notna().all()
    assert not sales.loc[retired, "changed_since"].any()


def test_sales_of_several_parcels_and_several_codes(prepared: Prepared, county: Path) -> None:
    sales = prepared.sales
    assert set(sales["sale_id"]) == set(_raw(county, "sales")["sale_id"])
    several = sales[sales["parcel_count"] > 1]
    assert len(several) > 0
    assert (
        several.groupby("sale_id").size() == several.groupby("sale_id")["parcel_count"].first()
    ).all()
    assert sales["codes"].map(len).max() > 1
    assert (sales["share"] < 1).any()
    assert (sales["price"] == 0).any()


def test_no_neighborhood(prepared: Prepared, parcels: pd.DataFrame, with_case: Cases) -> None:
    column = prepared.info["neighborhood_definitions"][0]["column"]
    assert parcels[column].reindex(with_case(AwkwardCase.NO_NEIGHBORHOOD)).isna().all()


def test_problems_are_counted(prepared: Prepared, with_case: Cases) -> None:
    problems = prepared.info["problems"]
    assert problems["no_shape"] == len(with_case(AwkwardCase.NO_SHAPE))
    assert problems["no_building_size"] == len(with_case(AwkwardCase.NO_BUILDING_SIZE))
    assert problems["no_neighborhood"] == len(with_case(AwkwardCase.NO_NEIGHBORHOOD))
    assert problems["no_land_area"] == len(with_case(AwkwardCase.STACKED_CONDO))
    assert problems["sale_of_retired_parcel"] > 0
    assert problems["sale_without_parcel"] == 0


# The rest.


def test_versions_run_from_their_start_up_to_their_end() -> None:
    day = [pd.Timestamp(f"2020-01-0{d}", tz="UTC") for d in range(1, 4)]
    versions = pd.DataFrame(
        {"v": ["a", "b"], "valid_from": [pd.NaT, day[1]], "valid_to": [day[1], pd.NaT]}
    )
    assert list(in_effect(versions, day[0])["v"]) == ["a"]
    assert list(in_effect(versions, day[1])["v"]) == ["b"]
    assert list(in_effect(versions, day[2])["v"]) == ["b"]


def test_without_a_valuation(tmp_path: Path) -> None:
    generate(tmp_path, parcels=150, valuation=False)
    summary = prepare(tmp_path / "dataset", tmp_path / "prepared")
    assert not summary.has_valuation
    assert Prepared.load(tmp_path / "prepared").parcels["existing_value"].isna().all()


@pytest.mark.parametrize("version", ["2.0", "", "10.1"])
def test_refuses_other_schema_versions(county: Path, tmp_path: Path, version: str) -> None:
    manifest = json.loads((county / "dataset" / "manifest.json").read_text())
    (tmp_path / "manifest.json").write_text(json.dumps(manifest | {"schema_version": version}))
    with pytest.raises(DatasetError, match="schema version"):
        prepare(tmp_path, tmp_path / "out")


def test_the_same_dataset_gives_the_same_files(
    county: Path, prepared_folder: Path, tmp_path: Path
) -> None:
    shutil.copytree(county / "dataset", tmp_path / "dataset")
    prepare(tmp_path / "dataset", tmp_path / "again")
    for name in ("parcels.parquet", "sales.parquet", "dataset.json"):
        assert (tmp_path / "again" / name).read_bytes() == (prepared_folder / name).read_bytes()
