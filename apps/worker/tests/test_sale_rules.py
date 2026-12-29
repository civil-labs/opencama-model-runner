from collections.abc import Callable
from datetime import date

import pytest
from projects import codes, project

from model_runner_worker.prepare import Prepared
from model_runner_worker.project import SaleRules
from model_runner_worker.sale_rules import Reason, left_out, used_sales
from model_runner_worker.synthetic import AwkwardCase


def test_every_reason_happens(prepared: Prepared) -> None:
    settings = project(prepared)
    counted = left_out(prepared, settings, {}).dropna().unique()
    assert set(counted) == set(Reason) - {Reason.EXCLUDED}


@pytest.mark.parametrize(
    ("case", "reason"),
    [
        (AwkwardCase.ZERO_SALE, Reason.PRICE),
        (AwkwardCase.SEVERAL_PARCEL_SALE, Reason.SEVERAL_PARCELS),
        (AwkwardCase.PARTIAL_SALE, Reason.PARTIAL),
        (AwkwardCase.RETIRED, Reason.RETIRED_PARCEL),
        (AwkwardCase.NO_BUILDING_SIZE, Reason.NO_BUILDING_SIZE),
    ],
)
def test_reason_for_each_case(
    prepared: Prepared,
    with_case: Callable[[AwkwardCase], list[str]],
    case: AwkwardCase,
    reason: Reason,
) -> None:
    # Without code rules, and with a window that takes everything.
    settings = project(prepared, sales=SaleRules(window_start=date(2000, 1, 1)))
    reasons = left_out(prepared, settings, {})
    sales = prepared.sales
    mine = sales.loc[sales["parcel_id"].isin(with_case(case)), "sale_id"].unique()
    assert len(mine) > 0
    assert (reasons.reindex(mine) == reason).any()
    assert reason not in set(reasons.drop(mine).dropna())


def test_codes(prepared: Prepared) -> None:
    sales = prepared.sales.drop_duplicates("sale_id").set_index("sale_id")["codes"]
    valid, invalid = codes(prepared, "Qualified"), codes(prepared, "Family")
    reasons = left_out(prepared, project(prepared), {})
    kept = [set(sales[s]) for s in reasons.index[reasons.isna()]]
    assert all(set(valid) & c and not set(invalid) & c for c in kept)
    # With nothing marked, codes rule nothing out.
    none = left_out(prepared, project(prepared, sales=SaleRules(window_start=date(2021, 1, 1))), {})
    assert Reason.CODE not in set(none.dropna())


def test_decisions(prepared: Prepared) -> None:
    settings = project(prepared)
    before = left_out(prepared, settings, {})
    counted, by_code, by_price = (
        before.index[before.isna()][0],
        before.index[before == Reason.CODE][0],
        before.index[before == Reason.PRICE][0],
    )
    after = left_out(prepared, settings, {counted: "exclude", by_code: "keep", by_price: "keep"})
    assert after[counted] == Reason.EXCLUDED
    assert after[by_code] != Reason.CODE, "keep overrides the code rule"
    assert after[by_price] == Reason.PRICE, "but not the others"


def test_window_is_in_the_projects_time_zone(prepared: Prepared) -> None:
    settings = project(prepared)
    used = used_sales(prepared, left_out(prepared, settings, {}))
    days = used["sold_at"].dt.tz_convert(settings.time_zone).dt.date
    assert days.min() >= settings.sales.window_start
    assert days.max() <= settings.valuation_date
    assert used["sale_id"].is_unique
