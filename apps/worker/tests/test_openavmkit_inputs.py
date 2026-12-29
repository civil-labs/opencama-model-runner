import json
import os
import socket
from datetime import date
from pathlib import Path
from typing import Any

import pandas as pd
import pytest
from openavmkit.utilities.settings import load_settings
from projects import group, one_of, project
from pydantic import ValidationError

from model_runner_worker.openavmkit_inputs import (
    SQFT_PER_SQM,
    Codes,
    group_filter,
    write_inputs,
)
from model_runner_worker.prepare import Prepared
from model_runner_worker.project import ProjectSettings
from model_runner_worker.sale_rules import left_out, used_sales


def _write(folder: Path, prepared: Prepared, settings: ProjectSettings) -> dict[str, Any]:
    used = used_sales(prepared, left_out(prepared, settings, {}))
    return write_inputs(folder, prepared, settings, used, {})


def _tagged(folder: Path, monkeypatch: pytest.MonkeyPatch) -> pd.Series:
    """Each parcel's group, as openavmkit tags it."""
    from openavmkit.headless import run_stage

    def refuse(*_: object, **__: object) -> None:
        raise AssertionError("openavmkit tried to use the network")

    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket, "getaddrinfo", refuse)
    before = os.getcwd()
    try:
        run_stage(folder, "assemble", lambda _: None, lambda: False)
    finally:
        os.chdir(before)
    universe = pd.read_parquet(folder / "out" / "look" / "1-assemble-universe.parquet")
    return universe.set_index("key")["model_group"]


def test_condition_filters(prepared: Prepared) -> None:
    settings = project(prepared)
    codes = Codes(prepared, settings)

    def build(*conditions: dict[str, Any], match: str = "all") -> list[Any]:
        return group_filter(group("G", *conditions, match=match), prepared, settings, codes)

    house = ["and", ["not", ["isempty", "land_class"]]]
    chosen = [*house, ["isin", "land_class", ["str:SingleFamilyResidential"]]]
    assert build(one_of("land_use", "Single family residential")) == chosen
    unchosen = {"field": "land_use", "op": "is_not_one_of", "values": ["Single family residential"]}
    assert build(unchosen) == ["not", chosen]
    blank = {"field": "land_area_sq_m", "op": "is_blank"}
    assert build(blank) == ["isempty", "land_area_sqft"]
    assert build(blank | {"op": "is_not_blank"}) == ["not", ["isempty", "land_area_sqft"]]
    big = {"field": "land_area_sq_m", "op": "at_least", "value": 5000}
    rule = ["and", ["not", ["isempty", "land_area_sqft"]], [">=", "land_area_sqft", 5000.0]]
    assert build(big) == rule
    small = [*rule[:2], ["<=", "land_area_sqft", 5000.0]]
    assert build(big | {"op": "at_most"}) == small
    assert build(big, blank, match="any") == ["or", rule, ["isempty", "land_area_sqft"]]


@pytest.mark.timeout(60)
def test_openavmkit_puts_each_parcel_in_the_expected_group(
    prepared: Prepared, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One group for each kind of condition, checked against the same rules in pandas."""
    at_most, at_least = "at_most", "at_least"
    settings = project(
        prepared,
        groups=[
            group("NoArea", {"field": "land_area_sq_m", "op": "is_blank"}),
            group("Old", {"field": "bldg_year_built", "op": at_most, "value": 1950}),
            group("Big", {"field": "bldg_area_sq_m", "op": at_least, "value": 2500}),
            group("View", one_of("parcel_x_view", True)),
            group("NoBuilding", {"field": "bldg_type", "op": "is_blank"}),
            group(
                "Roof",
                one_of("bldg_x_roof", "shingle"),
                {"field": "bldg_year_built", "op": at_least, "value": 1980},
            ),
            group(
                "Rest",
                {"field": "land_use", "op": "is_not_one_of", "values": ["Retail"]},
                {"field": "bldg_rooms_bed", "op": "is_not_blank"},
            ),
        ],
    )
    _write(tmp_path, prepared, settings)
    got = _tagged(tmp_path, monkeypatch)

    p = prepared.parcels[~prepared.parcels["size_missing"]].set_index("parcel_id")
    expected = pd.Series("UNKNOWN", index=p.index)
    for name, matches in reversed(
        [
            ("noarea", p["land_area_sq_m"].isna()),
            ("old", p["bldg_year_built"] <= 1950),
            ("big", p["bldg_area_sq_m"] * SQFT_PER_SQM >= 2500),
            ("view", p["parcel_x_view"].eq(True)),
            ("nobuilding", p["is_vacant"]),
            ("roof", (p["bldg_x_roof"] == "shingle") & (p["bldg_year_built"] >= 1980)),
            ("rest", (p["land_use"] != "Retail") & p["bldg_rooms_bed"].notna()),
        ]
    ):
        expected = expected.mask(matches, name)
    assert set(got.index) == set(p.index), "every parcel stays in, with or without a shape"
    counts = expected.value_counts()
    assert len(counts) == 8, f"the county needs a parcel for each rule: {counts}"
    got = got.fillna("UNKNOWN").replace("", "UNKNOWN").astype(str)
    pd.testing.assert_series_equal(got, expected.reindex(got.index), check_names=False)


def test_settings_carry_the_projects_choices(prepared: Prepared, tmp_path: Path) -> None:
    settings = project(prepared)
    houses, condos, *others = settings.groups
    houses = houses.model_copy(update={"engines": ["lightgbm", "mra"]})
    written = _write(
        tmp_path, prepared, settings.model_copy(update={"groups": [houses, condos, *others]})
    )
    assert written == json.loads((tmp_path / "in" / "settings.json").read_text())
    modeling = written["modeling"]
    assert modeling["metadata"]["valuation_date"] == "2026-01-01"
    assert modeling["metadata"]["use_sales_from"] == {"improved": 2021, "vacant": 2021}
    main = modeling["instructions"]["main"]
    assert main["run"] == ["lightgbm", "mra", "multi_mra", "assessor"]
    assert main["ensemble"] == {"type": "median", "models": ["lightgbm", "mra", "multi_mra"]}
    assert main["skip"] == {"houses": ["multi_mra"], "vacant": main["run"]}
    models = modeling["models"]["main"]
    assert set(models) == {"houses", "condos", "shops"}
    assert "land_area_sqft" in models["houses"]["mra"]["ind_vars"]
    assert "land_area_sqft" not in models["condos"]["mra"]["ind_vars"]
    assert "land_area_sqft" in models["condos"]["lightgbm"]["ind_vars"]
    assert models["houses"]["mra"]["log"] is False
    assert models["houses"]["lightgbm"]["n_trials"] == 3
    scrutiny = written["analysis"]["sales_scrutiny"]
    assert scrutiny["write_flags"]
    assert written["data"]["process"]["enrich"] == {"basic": {"enabled": False}}


def test_openavmkit_accepts_the_settings(
    prepared: Prepared, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _write(tmp_path, prepared, project(prepared))
    monkeypatch.chdir(tmp_path)
    loaded = load_settings()
    assert loaded is not None
    assert set(loaded["modeling"]["model_groups"]) == {"houses", "condos", "shops", "vacant"}


def test_units(prepared: Prepared, tmp_path: Path) -> None:
    _write(tmp_path / "imperial", prepared, project(prepared))
    _write(tmp_path / "metric", prepared, project(prepared, units="metric"))
    feet = pd.read_parquet(tmp_path / "imperial" / "in" / "parcels.parquet")
    meters = pd.read_parquet(tmp_path / "metric" / "in" / "parcels.parquet")
    for name in ("land_area", "bldg_area_finished"):
        ratio = (feet[f"{name}_sqft"] / meters[f"{name}_sqm"]).dropna()
        assert (ratio - SQFT_PER_SQM).abs().max() < 1e-6


def test_text_values_become_plain_codes(prepared: Prepared, tmp_path: Path) -> None:
    _write(tmp_path, prepared, project(prepared))
    names = json.loads((tmp_path / "in" / "codes.json").read_text())
    written = pd.read_parquet(tmp_path / "in" / "parcels.parquet").set_index("key")
    real = prepared.parcels.set_index("parcel_id")
    assert all(c.isalnum() for field in names.values() for c in field)
    back = written["land_class"].map(names["land_class"])
    assert (back == real["land_use"].reindex(back.index)).all()
    assert "Mill Creek" in names["neighborhood"].values()


def test_similar_text_values_keep_separate_codes(prepared: Prepared) -> None:
    parcels = prepared.parcels.copy()
    parcels.loc[:3, "land_use"] = ["A-1", "A 1", "a1", "Unknown"]
    changed = Prepared(parcels, prepared.sales, prepared.info)
    codes = Codes(changed, project(prepared)).by_field["land_class"]
    lowered = [c.lower() for c in codes.values()]
    assert len(set(lowered)) == len(lowered)
    assert "unknown" not in lowered


def test_buildings_without_a_size_stay_out(prepared: Prepared, tmp_path: Path) -> None:
    _write(tmp_path, prepared, project(prepared))
    without = set(prepared.parcels.loc[prepared.parcels["size_missing"], "parcel_id"])
    assert without
    for name in ("parcels", "geo_parcels", "sales"):
        keys = pd.read_parquet(tmp_path / "in" / f"{name}.parquet")["key"]
        assert not without & set(keys)


def test_sale_dates_are_local(prepared: Prepared, tmp_path: Path) -> None:
    _write(tmp_path, prepared, project(prepared))
    written = pd.read_parquet(tmp_path / "in" / "sales.parquet").set_index("key_sale")
    sold = prepared.sales.drop_duplicates("sale_id").set_index("sale_id")["sold_at"]
    local = sold.dt.tz_convert("America/New_York").dt.strftime("%Y-%m-%d")
    assert (written["sale_date"] == local.reindex(written.index)).all()


@pytest.mark.parametrize(
    "changes",
    [
        {"valuation_date": date(2020, 1, 1)},
        {"groups": []},
        {"version": 2},
        {"unexpected": True},
    ],
)
def test_bad_settings_are_refused(prepared: Prepared, changes: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        project(prepared, **changes)
