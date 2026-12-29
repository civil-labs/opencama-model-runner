import hashlib
import json
from pathlib import Path

import geopandas as gpd
import pandas as pd
import pyarrow.parquet as pq
import pytest

from model_runner_worker.dataset_schema import FILES
from model_runner_worker.synthetic import AwkwardCase, generate


def _read(county: Path, name: str) -> pd.DataFrame:
    return pd.read_parquet(county / "dataset" / f"{name}.parquet")


@pytest.mark.parametrize("name", list(FILES))
def test_files_have_the_documented_columns(county: Path, name: str) -> None:
    if name == "parcel_geometry":
        frame = gpd.read_parquet(county / "dataset" / "parcel_geometry.parquet")
        assert list(frame.columns) == FILES[name].schema.names
        assert frame.crs == "EPSG:4326"
        assert set(frame.geom_type) == {"MultiPolygon"}
        return
    schema = pq.read_schema(county / "dataset" / f"{name}.parquet")
    documented = FILES[name].schema
    fixed = [f for f in schema if not f.name.startswith("properties.")]
    assert [(f.name, f.type) for f in fixed] == [(f.name, f.type) for f in documented]
    for field in documented:
        if not field.nullable:
            assert (
                pq.read_table(county / "dataset" / f"{name}.parquet", columns=[field.name])[
                    0
                ].null_count
                == 0
            )


def test_every_key_resolves(county: Path) -> None:
    keys = {
        "parcel_id": _read(county, "parcels")["parcel_id"],
        "improvement_id": _read(county, "improvements")["improvement_id"],
        "sale_id": _read(county, "sales")["sale_id"],
        "land_use_id": _read(county, "land_uses")["land_use_id"],
        "land_use_type_id": _read(county, "land_use_types")["land_use_type_id"],
        "improvement_type_id": _read(county, "improvement_types")["improvement_type_id"],
        "improvement_quality_id": _read(county, "improvement_qualities")["improvement_quality_id"],
        "improvement_condition_id": _read(county, "improvement_conditions")[
            "improvement_condition_id"
        ],
        "neighborhood_id": _read(county, "neighborhoods")["neighborhood_id"],
        "transfer_code_id": _read(county, "transfer_codes")["transfer_code_id"],
        "address_id": _read(county, "addresses")["address_id"],
    }
    for name in FILES:
        if name == "parcel_geometry":
            continue
        frame = _read(county, name)
        for key, known in keys.items():
            if key in frame:
                assert set(frame[key].dropna()) <= set(known), f"{name}.{key}"


def test_manifest_matches_the_files(county: Path) -> None:
    manifest = json.loads((county / "dataset" / "manifest.json").read_text())
    assert manifest["schema_version"] == "1.0"
    assert [f["name"] for f in manifest["files"]] == list(FILES)
    for f in manifest["files"]:
        path = county / "dataset" / f"{f['name']}.parquet"
        assert hashlib.sha256(path.read_bytes()).hexdigest() == f["sha256"]
        assert path.stat().st_size == f["size_bytes"]
        assert pq.read_metadata(path).num_rows == f["row_count"]


def test_every_awkward_case_is_there(county: Path) -> None:
    cases = pd.read_parquet(county / "answers.parquet")["cases"].explode().value_counts()
    assert all(cases[c] >= 3 for c in AwkwardCase)


def test_same_seed_gives_the_same_files(tmp_path: Path) -> None:
    a = generate(tmp_path / "a", parcels=300, seed=7)
    b = generate(tmp_path / "b", parcels=300, seed=7)
    c = generate(tmp_path / "c", parcels=300, seed=8)
    assert (a / "manifest.json").read_text() == (b / "manifest.json").read_text()
    assert (a / "manifest.json").read_text() != (c / "manifest.json").read_text()


def test_without_a_valuation_the_value_files_are_missing(tmp_path: Path) -> None:
    folder = generate(tmp_path, parcels=300, valuation=False)
    assert not (folder / "parcel_values.parquet").exists()
    assert json.loads((folder / "manifest.json").read_text())["valuation"] is None


def test_outline_points_adds_detail(tmp_path: Path) -> None:
    folder = generate(tmp_path, parcels=300, outline_points=41)
    shapes = gpd.read_parquet(folder / "parcel_geometry.parquet").geometry
    assert shapes.count_coordinates().min() == 41
    assert shapes.is_valid.all()
