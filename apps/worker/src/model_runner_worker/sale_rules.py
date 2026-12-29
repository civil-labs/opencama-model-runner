"""Which sales count, and why the others don't.

The backend shows the same counts while a user edits, with the same rules in SQL. A test in the
backend compares the two.
"""

from enum import StrEnum

import pandas as pd

from .prepare import Prepared
from .project import Decisions, ProjectSettings


class Reason(StrEnum):
    """Why a sale is left out. A sale has the first that applies, in this order."""

    EXCLUDED = "excluded"  # by the user
    CODE = "code"
    PRICE = "price"
    SEVERAL_PARCELS = "several_parcels"
    PARTIAL = "partial"
    WINDOW = "window"
    RETIRED_PARCEL = "retired_parcel"
    NO_BUILDING_SIZE = "no_building_size"


def left_out(prepared: Prepared, settings: ProjectSettings, decisions: Decisions) -> pd.Series:
    """Each sale's reason, by sale ID, with a blank for a sale that counts."""
    sales = prepared.sales
    choice = sales["sale_id"].map(decisions)
    valid, invalid = set(settings.sales.valid_codes), set(settings.sales.invalid_codes)
    code_ok = pd.Series(
        [_codes_count(set(codes), valid, invalid) for codes in sales["codes"]], index=sales.index
    )
    sold_on = sales["sold_at"].dt.tz_convert(settings.time_zone).dt.date
    in_window = (sold_on >= settings.sales.window_start) & (sold_on <= settings.valuation_date)
    # The parcel as it is now can also lack a size, and then it isn't valued.
    parcels = prepared.parcels
    not_valued = sales["parcel_id"].isin(parcels.loc[parcels["size_missing"], "parcel_id"])

    reason = pd.Series(pd.NA, index=sales.index, dtype="string")
    # Last to first, so that the first that applies is what stays.
    for name, applies in (
        (Reason.NO_BUILDING_SIZE, sales["size_missing"] | not_valued),
        (Reason.RETIRED_PARCEL, ~sales["parcel_is_live"]),
        (Reason.WINDOW, ~in_window),
        (Reason.PARTIAL, sales["share"].notna() & (sales["share"] < 1)),
        (Reason.SEVERAL_PARCELS, sales["parcel_count"] > 1),
        (Reason.PRICE, ~(sales["price"] > 0)),
        (Reason.CODE, ~code_ok & (choice != "keep").fillna(True)),
        (Reason.EXCLUDED, (choice == "exclude").fillna(False)),
    ):
        reason = reason.mask(applies.astype(bool), str(name))
    # A sale of several parcels has several rows, which agree on the reasons that come first.
    first = pd.DataFrame({"sale_id": sales["sale_id"], "reason": reason})
    return first.drop_duplicates("sale_id").set_index("sale_id")["reason"]


def used_sales(prepared: Prepared, reasons: pd.Series) -> pd.DataFrame:
    counted = reasons.index[reasons.isna()]
    return prepared.sales[prepared.sales["sale_id"].isin(counted)].reset_index(drop=True)


def _codes_count(codes: set[str], valid: set[str], invalid: set[str]) -> bool:
    return not invalid & codes and (not valid or bool(valid & codes))
