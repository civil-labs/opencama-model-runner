"""Projects for tests, on the synthetic county."""

from datetime import date
from typing import Any

from model_runner_worker.prepare import Prepared
from model_runner_worker.project import ModelGroup, Neighborhoods, ProjectSettings, SaleRules

LINEAR = [
    "bldg_area_sq_m",
    "land_area_sq_m",
    "bldg_quality_num",
    "bldg_condition_num",
    "bldg_age_years",
    "neighborhood",
    "parcel_x_view",
]
MACHINE_LEARNING = [*LINEAR, "latitude", "longitude", "bldg_rooms_bed"]


def one_of(field: str, *values: str | bool) -> dict[str, Any]:
    return {"field": field, "op": "is_one_of", "values": list(values)}


def group(name: str, *conditions: dict[str, Any], **changes: Any) -> ModelGroup:
    return ModelGroup.model_validate(
        {
            "id": name.lower(),
            "name": name,
            "color": "#336699",
            "conditions": list(conditions),
            "linear_variables": LINEAR,
            "ml_variables": MACHINE_LEARNING,
        }
        | changes
    )


def codes(prepared: Prepared, *names: str) -> list[str]:
    return [c["id"] for c in prepared.info["transfer_codes"] if c["name"] in names]


def project(prepared: Prepared, **changes: Any) -> ProjectSettings:
    settings: dict[str, Any] = {
        "time_zone": "America/New_York",
        "valuation_date": date(2026, 1, 1),
        "neighborhoods": Neighborhoods(
            definition_id=prepared.info["neighborhood_definitions"][0]["id"]
        ),
        "groups": [
            group("Houses", one_of("land_use", "Single family residential")),
            group(
                "Condos",
                one_of("land_use", "Residential condominium"),
                linear_variables=[v for v in LINEAR if v != "land_area_sq_m"],
            ),
            group("Shops", one_of("land_use", "Retail")),
            group("Vacant", one_of("is_vacant", True), modeled=False),
        ],
        "sales": SaleRules(
            valid_codes=codes(prepared, "Qualified"),
            invalid_codes=codes(prepared, "Family", "Foreclosure"),
            window_start=date(2021, 1, 1),
        ),
        "tuning_trials": 3,
    }
    return ProjectSettings(**settings | changes)
