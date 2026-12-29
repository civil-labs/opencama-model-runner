from collections.abc import Callable
from pathlib import Path

import pandas as pd
import pytest

from model_runner_worker.prepare import Prepared, prepare
from model_runner_worker.synthetic import AwkwardCase, generate


@pytest.fixture(scope="session")
def county(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """A folder holding a 600-parcel county: `dataset/` and `answers.parquet`."""
    out = tmp_path_factory.mktemp("county")
    generate(out, parcels=600)
    return out


@pytest.fixture(scope="session")
def prepared_folder(county: Path) -> Path:
    prepare(county / "dataset", county / "prepared")
    return county / "prepared"


@pytest.fixture(scope="session")
def prepared(prepared_folder: Path) -> Prepared:
    return Prepared.load(prepared_folder)


@pytest.fixture(scope="session")
def with_case(county: Path) -> Callable[[AwkwardCase], list[str]]:
    """The IDs of the parcels made with an awkward case."""
    answers = pd.read_parquet(county / "answers.parquet")
    return lambda case: [
        p for p, cases in zip(answers["parcel_id"], answers["cases"], strict=True) if case in cases
    ]
