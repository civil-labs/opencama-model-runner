import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from projects import project

from model_runner_worker.pipeline import check_sales
from model_runner_worker.prepare import Prepared
from model_runner_worker.project import Decisions, ProjectSettings
from model_runner_worker.results import ratio_study
from model_runner_worker.stages import Progress, RunFailed

NONE = pd.Series(dtype="float64")


def test_ratio_study_by_hand() -> None:
    study = ratio_study(pd.Series([90.0, 200.0, 330.0]), pd.Series([100.0, 200.0, 300.0]))
    assert study["sales"] == 3
    assert study["median"]["value"] == pytest.approx(1.0)
    assert study["cod"]["value"] == pytest.approx(100 * (0.1 + 0 + 0.1) / 3)
    assert study["prd"]["value"] == pytest.approx(1.0 / (620 / 600))
    assert study["prb"]["value"] > 0, "dearer property is valued higher"
    for figure in ("median", "cod", "prd", "prb"):
        assert study[figure]["low"] <= study[figure]["value"] <= study[figure]["high"]


def test_ratio_study_leaves_out_what_it_cannot_use() -> None:
    study = ratio_study(pd.Series([100.0, np.nan, 100.0]), pd.Series([100.0, 100.0, 0.0]))
    assert study["sales"] == 1
    assert study["median"]["value"] == 1.0
    assert study["prb"] is None
    assert ratio_study(NONE, NONE) == dict.fromkeys(("median", "cod", "prd", "prb")) | {"sales": 0}


@pytest.fixture(scope="module")
def checked(prepared_folder: Path, tmp_path_factory: pytest.TempPathFactory) -> Path:
    folder = tmp_path_factory.mktemp("check")
    prepared = Prepared.load(prepared_folder)
    seen: list[Progress] = []
    check_sales(
        prepared_folder,
        project(prepared),
        {},
        folder / "work",
        folder / "out",
        seen.append,
        lambda: False,
    )
    assert {p.stage for p in seen} == {"assemble", "clean"}
    return folder


@pytest.mark.timeout(90)
def test_every_sale_is_accounted_for(checked: Path, prepared: Prepared) -> None:
    sales = pd.read_parquet(checked / "out" / "sales.parquet")
    check = json.loads((checked / "out" / "check.json").read_text())
    assert sorted(sales["sale_id"]) == sorted(prepared.sales["sale_id"].unique())
    assert "other" not in set(sales["status"])
    counts = [*(g["sales"] for g in check["groups"].values()), check["no_group"]["sales"]]
    assert sum(sum(c.values()) for c in counts) == len(sales)
    used = sales[sales["status"] == "used"]
    assert len(used) > 100
    assert used["price_time_adjusted"].notna().all()


def test_every_parcel_is_accounted_for(checked: Path, prepared: Prepared) -> None:
    check = json.loads((checked / "out" / "check.json").read_text())
    parcels = sum(g["parcels"] for g in check["groups"].values())
    assert parcels + check["no_group"]["parcels"] == len(prepared.parcels) - sum(
        prepared.parcels["size_missing"]
    )


def test_a_sale_before_building_trains_but_is_not_studied(
    checked: Path, prepared: Prepared
) -> None:
    sales = pd.read_parquet(checked / "out" / "sales.parquet")
    changed = prepared.sales.loc[prepared.sales["changed_since"], "sale_id"]
    used = sales[sales["status"] == "used"].set_index("sale_id")["in_ratio_study"]
    assert not used[used.index.isin(changed)].any()
    assert used[~used.index.isin(changed)].all()


def test_flags_name_their_sales(checked: Path) -> None:
    sales = pd.read_parquet(checked / "out" / "sales.parquet").set_index("sale_id")["status"]
    flags = pd.read_parquet(checked / "out" / "flags.parquet")
    dropped = flags.loc[flags["dropped"], "sale_id"]
    assert (sales.reindex(dropped) == "flagged").all()
    assert set(sales.index[sales == "flagged"]) == set(dropped)


def test_existing_values_are_judged(checked: Path, prepared: Prepared) -> None:
    houses = json.loads((checked / "out" / "check.json").read_text())["evaluate"]["houses"]
    sales = pd.read_parquet(checked / "out" / "sales.parquet")
    mine = sales[(sales["model_group"] == "houses") & sales["in_ratio_study"]]
    existing = prepared.parcels.set_index("parcel_id")["existing_value"]
    ratios = mine["parcel_id"].map(existing) / mine["price_time_adjusted"]
    assert houses["sales"] == len(mine)
    assert houses["median"]["value"] == pytest.approx(ratios.median())
    assert houses["no_existing_value"] == 0


def test_groups_with_few_sales_for_a_time_index_are_marked(checked: Path) -> None:
    check = json.loads((checked / "out" / "check.json").read_text())
    for name, found in check["groups"].items():
        assert found["time_adjustment"] == {"on": True, "few_sales": True}, name
    assert set(check["time_index"]) == set(check["groups"])


@pytest.mark.timeout(90)
def test_time_adjustment_can_be_off_for_one_group(
    checked: Path, prepared_folder: Path, prepared: Prepared, tmp_path: Path
) -> None:
    settings = project(prepared)
    houses, *others = settings.groups
    houses = houses.model_copy(update={"time_adjustment": False})
    check = check_sales(
        prepared_folder,
        settings.model_copy(update={"groups": [houses, *others]}),
        {},
        tmp_path / "work",
        tmp_path / "out",
        lambda _: None,
        lambda: False,
    )
    prices = prepared.sales.drop_duplicates("sale_id").set_index("sale_id")["price"]

    def adjusted(folder: Path, group: str) -> pd.Series:
        sales = pd.read_parquet(folder / "sales.parquet").set_index("sale_id")
        mine = sales[(sales["model_group"] == group) & (sales["status"] == "used")]
        return mine["price_time_adjusted"] / prices.reindex(mine.index)

    assert (adjusted(tmp_path / "out", "houses") == 1).all()
    assert (adjusted(checked / "out", "houses") != 1).any()
    vacant = adjusted(tmp_path / "out", "vacant")
    pd.testing.assert_series_equal(vacant, adjusted(checked / "out", "vacant"))
    assert not check["groups"]["houses"]["time_adjustment"]["on"]
    assert "houses" not in check["time_index"]


@pytest.mark.timeout(90)
def test_keeping_a_flagged_sale_puts_it_back(
    checked: Path, prepared_folder: Path, prepared: Prepared, tmp_path: Path
) -> None:
    before = pd.read_parquet(checked / "out" / "sales.parquet").set_index("sale_id")["status"]
    flagged = before.index[before == "flagged"]
    if len(flagged) == 0:
        pytest.fail("the county needs a flagged sale")
    sale = str(flagged[0])
    check_sales(
        prepared_folder,
        project(prepared),
        {sale: "keep"},
        tmp_path / "work",
        tmp_path / "out",
        lambda _: None,
        lambda: False,
    )
    after = pd.read_parquet(tmp_path / "out" / "sales.parquet").set_index("sale_id")["status"]
    assert after[sale] == "used"
    flags = pd.read_parquet(tmp_path / "out" / "flags.parquet").set_index("sale_id")
    assert bool(flags.loc[[sale], "kept"].all())


def _only(prepared: Prepared, sales: list[str]) -> tuple[ProjectSettings, Decisions]:
    """Leaves out every sale by its code, but for some that are kept."""
    settings = project(prepared)
    codes = [c["id"] for c in prepared.info["transfer_codes"]]
    rules = settings.sales.model_copy(update={"valid_codes": [], "invalid_codes": codes})
    return settings.model_copy(update={"sales": rules}), dict.fromkeys(sales, "keep")


@pytest.mark.timeout(90)
def test_a_group_with_too_few_sales_for_a_time_index_keeps_its_prices(
    checked: Path, prepared_folder: Path, prepared: Prepared, tmp_path: Path
) -> None:
    sales = pd.read_parquet(checked / "out" / "sales.parquet")
    used = sales[sales["status"] == "used"]
    houses = used[used["model_group"] == "houses"]["sale_id"][:60]
    shops = used[used["model_group"] == "shops"]["sale_id"][:3]
    settings, decisions = _only(prepared, [*houses, *shops])
    check = check_sales(
        prepared_folder,
        settings,
        decisions,
        tmp_path / "work",
        tmp_path / "out",
        lambda _: None,
        lambda: False,
    )
    # The database refuses NaN.
    json.dumps(check, allow_nan=False)
    assert check["time_index"]["shops"] == []
    assert check["time_index"]["houses"]
    after = pd.read_parquet(tmp_path / "out" / "sales.parquet").set_index("sale_id")
    prices = prepared.sales.drop_duplicates("sale_id").set_index("sale_id")["price"]
    mine = after[(after["model_group"] == "shops") & (after["status"] == "used")]
    assert len(mine) > 0
    assert (mine["price_time_adjusted"] == prices.reindex(mine.index)).all()


def test_no_sales_at_all_says_so(prepared_folder: Path, prepared: Prepared, tmp_path: Path) -> None:
    settings, decisions = _only(prepared, [])
    folders = (tmp_path / "work", tmp_path / "out")
    with pytest.raises(RunFailed, match="No sales count"):
        check_sales(prepared_folder, settings, decisions, *folders, lambda _: None, lambda: False)
