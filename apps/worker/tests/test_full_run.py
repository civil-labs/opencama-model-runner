"""A 2,000-parcel county, from dataset to values, through the command line."""

import json
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import pytest
from projects import project

from model_runner_worker.__main__ import main
from model_runner_worker.prepare import Prepared, prepare
from model_runner_worker.results import CONTRIBUTION_TOLERANCE

pytestmark = pytest.mark.timeout(300)


@pytest.fixture(scope="module")
def ran(tmp_path_factory: pytest.TempPathFactory) -> Path:
    folder = tmp_path_factory.mktemp("full")
    assert main(["synthetic", str(folder)]) == 0
    prepare(folder / "dataset", folder / "first")
    settings = project(Prepared.load(folder / "first"), tuning_trials=5)
    (folder / "settings.json").write_text(settings.model_dump_json())
    arguments = [str(folder / name) for name in ("dataset", "settings.json", "out")]
    assert main(["run", *arguments]) == 0
    return folder


@pytest.fixture(scope="module")
def run(ran: Path) -> dict[str, Any]:
    return json.loads((ran / "out" / "run" / "run.json").read_text())


def test_values_are_close_to_the_true_ones(ran: Path) -> None:
    values = pd.read_parquet(ran / "out" / "run" / "predictions.parquet")
    truth = pd.read_parquet(ran / "answers.parquet").set_index("parcel_id")["true_value"]
    assert list(values.columns) == ["parcel_id", "model_group", "market_value"]
    assert values["parcel_id"].is_unique
    ratio = values["market_value"] / values["parcel_id"].map(truth)
    for name, mine in ratio.groupby(values["model_group"]):
        assert 0.90 < mine.median() < 1.10, name


def test_every_parcel_in_a_modeled_group_has_a_value(ran: Path) -> None:
    values = pd.read_parquet(ran / "out" / "run" / "predictions.parquet")
    parcels = Prepared.load(ran / "out" / "prepared").parcels
    expected = parcels[~parcels["is_vacant"] & ~parcels["size_missing"]]
    assert set(values["parcel_id"]) == set(expected["parcel_id"])
    assert np.isfinite(values["market_value"]).all()
    assert expected["shape"].isna().any(), "parcels with no shape are valued too"


def test_models_beat_the_offices_values(
    run: dict[str, Any],
) -> None:
    houses = run["figures"]["houses"]
    assert set(houses) == {"lightgbm", "mra", "multi_mra", "ensemble", "existing"}
    assert len({int(m["sales"]) for m in houses.values()}) == 1, "all judged on the same sales"
    assert houses["ensemble"]["cod"]["value"] < houses["existing"]["cod"]["value"]


def test_large_groups_have_enough_sales_for_a_time_index(ran: Path) -> None:
    groups = json.loads((ran / "out" / "check" / "check.json").read_text())["groups"]
    assert not groups["houses"]["time_adjustment"]["few_sales"]
    assert groups["condos"]["time_adjustment"]["few_sales"]


def test_contributions_add_up(ran: Path) -> None:
    checks = json.loads((ran / "out" / "run" / "run.json").read_text())["contribution_checks"]
    assert all(m["adds_up"] for group in checks.values() for m in group.values())
    folder = ran / "out" / "run"
    fixed = {"parcel_id", "sale_id", "model_group", "model", "prediction", "difference"}
    for name in ("sales", "universe"):
        table = pd.read_parquet(folder / f"contributions_{name}.parquet")
        parts = table[[c for c in table.columns if c not in fixed]].sum(axis=1)
        off = (parts - table["prediction"]).abs() / table["prediction"].abs()
        assert off.max() < CONTRIBUTION_TOLERANCE
    values = pd.read_parquet(folder / "predictions.parquet").set_index("parcel_id")["market_value"]
    ensemble = table[table["model"] == "ensemble"].set_index("parcel_id")["prediction"]
    assert (ensemble.reindex(values.index) - values).abs().max() < 1


def test_contributions_use_the_datasets_names(ran: Path) -> None:
    table = pd.read_parquet(ran / "out" / "run" / "contributions_universe.parquet")
    names = set(table.columns)
    assert {
        "bldg_area_sq_m",
        "land_area_sq_m",
        "neighborhood",
        "bldg_age_years",
        "parcel_x_view",
    } <= names
    assert not [n for n in names if n.startswith("neighborhood_") or n.endswith(("sqft", "_True"))]


def test_mra_uses_every_neighborhood(ran: Path) -> None:
    """openavmkit drops text values with a space from linear models (the plan's finding 15)."""
    out = ran / "out"
    table = pd.read_parquet(out / "run" / "contributions_universe.parquet")
    mra = table[(table["model"] == "mra") & (table["model_group"] == "houses")]
    prepared = Prepared.load(out / "prepared")
    column = prepared.info["neighborhood_definitions"][0]["column"]
    names = prepared.parcels.set_index("parcel_id")[column]
    amounts = mra.groupby(mra["parcel_id"].map(names))["neighborhood"].agg(["min", "max"])
    assert len(amounts) == 5
    assert (amounts["max"] - amounts["min"]).max() < 0.01, "one amount for each neighborhood"
    assert amounts["min"].round().nunique() == 5


def test_files_say_what_made_them(ran: Path) -> None:
    folder = ran / "out" / "run"
    run = json.loads((folder / "run.json").read_text())
    assert (
        run["dataset_id"]
        == json.loads((ran / "dataset" / "manifest.json").read_text())["dataset_id"]
    )
    assert run["settings"] == json.loads((ran / "settings.json").read_text())
    assert len(run["versions"]["openavmkit"]) == 40
    assert json.loads((folder / "openavmkit" / "settings.json").read_text())["modeling"]
    assert "=== model ===" in (folder / "log.txt").read_text()
    sales = pd.read_parquet(folder / "sales.parquet")
    assert set(sales["fold"]) == {0, 1, 2, 3, 4}
    assert sales["sale_id"].is_unique
