"""A project's settings and the user's decisions on sales: all a run needs besides its dataset.

The backend has the same rules in Zod (packages/contracts/src/project-settings.ts). It exports them
as project_settings.schema.json, and both are tested on the same examples.
"""

import json
from datetime import date
from functools import cache
from importlib.resources import files
from typing import Annotated, Any, Literal
from zoneinfo import available_timezones

from jsonschema import Draft202012Validator
from pydantic import BaseModel, ConfigDict, Field, model_validator

SETTINGS_VERSION = 1

Engine = Literal["lightgbm", "mra", "multi_mra"]
ENGINES: tuple[Engine, ...] = ("lightgbm", "mra", "multi_mra")
LINEAR: tuple[Engine, ...] = ("mra", "multi_mra")


class Model(BaseModel):
    # Strict, so that "yes" isn't true and "100" isn't a number, as in Zod.
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)


class ValuesCondition(Model):
    field: str
    op: Literal["is_one_of", "is_not_one_of"]
    values: Annotated[list[str | bool], Field(min_length=1)]


class NumberCondition(Model):
    field: str
    op: Literal["at_least", "at_most"]
    value: float


class BlankCondition(Model):
    field: str
    op: Literal["is_blank", "is_not_blank"]


Condition = Annotated[ValuesCondition | NumberCondition | BlankCondition, Field(discriminator="op")]


class ModelGroup(Model):
    id: Annotated[str, Field(pattern=r"^[a-z][a-z0-9_]{0,39}$")]
    name: Annotated[str, Field(min_length=1, max_length=80)]
    color: Annotated[str, Field(pattern=r"^#[0-9a-f]{6}$")]
    match: Literal["all", "any"] = "all"
    conditions: Annotated[list[Condition], Field(min_length=1)]
    # "Model this group": a group left out keeps its parcels, and they get no value.
    modeled: bool = True
    linear_variables: list[str] = []
    ml_variables: list[str] = []
    engines: list[Engine] = list(ENGINES)
    # Whether sale prices are brought to the valuation date.
    time_adjustment: bool = True
    # Which of the IAAO's ranges the group's ratio studies are judged against.
    category: Literal[
        "residential",
        "residential_homogeneous",
        "residential_rural",
        "apartments",
        "commercial",
        "vacant",
        "agricultural",
    ] = "residential"


class Neighborhoods(Model):
    # Only legal neighborhoods for now (docs/neighborhood-sets).
    source: Literal["legal"] = "legal"
    definition_id: str


class SaleRules(Model):
    valid_codes: list[str] = []
    invalid_codes: list[str] = []
    window_start: date


class ProjectSettings(Model):
    version: Literal[1] = SETTINGS_VERSION
    units: Literal["imperial", "metric"] = "imperial"
    time_zone: str
    valuation_date: date
    neighborhoods: Neighborhoods | None
    groups: Annotated[list[ModelGroup], Field(min_length=1)]
    sales: SaleRules
    # How many times LightGBM is tuned. Tests use fewer.
    tuning_trials: Annotated[int, Field(ge=1, le=500)] = 50

    @model_validator(mode="after")
    def _consistent(self) -> "ProjectSettings":
        if self.time_zone not in available_timezones():
            raise ValueError("This isn't a time zone.")
        ids = [g.id for g in self.groups]
        if len(set(ids)) != len(ids):
            raise ValueError("Two model groups have the same ID.")
        if set(self.sales.valid_codes) & set(self.sales.invalid_codes):
            raise ValueError("A sale code can't be both valid and invalid.")
        if self.sales.window_start >= self.valuation_date:
            raise ValueError("The sales window must start before the valuation date.")
        return self


# A sale's ID, and what the user chose for it.
Decisions = dict[str, Literal["keep", "exclude"]]


@cache
def _schema() -> Draft202012Validator:
    text = files("model_runner_worker").joinpath("project_settings.schema.json").read_text()
    return Draft202012Validator(json.loads(text))


def read_settings(settings: dict[str, Any]) -> ProjectSettings:
    """Settings as the backend saved them. Raises ValueError if either side would refuse them."""
    problems = [e.message for e in _schema().iter_errors(settings)]
    if problems:
        raise ValueError("; ".join(problems))
    return ProjectSettings.model_validate_json(json.dumps(settings))
