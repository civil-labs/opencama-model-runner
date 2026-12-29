from pathlib import Path

import pytest

from model_runner_worker.synthetic import generate


@pytest.fixture(scope="session")
def county(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """A folder holding a 600-parcel county: `dataset/` and `answers.parquet`."""
    out = tmp_path_factory.mktemp("county")
    generate(out, parcels=600)
    return out
