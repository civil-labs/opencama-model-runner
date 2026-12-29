"""The worker and the backend accept and refuse the same settings."""

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from model_runner_worker.project import ProjectSettings, read_settings

EXAMPLES = json.loads(
    (Path(__file__).parents[3] / "packages/contracts/examples/project-settings.json").read_text()
)


def _named(kind: str) -> list[Any]:
    return [pytest.param(e["settings"], id=e["name"]) for e in EXAMPLES[kind]]


@pytest.mark.parametrize("settings", _named("accepted"))
def test_accepts(settings: dict[str, Any]) -> None:
    read_settings(settings)


@pytest.mark.parametrize("settings", _named("refused"))
def test_refuses(settings: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        read_settings(settings)
    # Pydantic alone too: a rule that only the schema had would hide a difference.
    with pytest.raises(ValidationError):
        ProjectSettings.model_validate_json(json.dumps(settings))
