"""The backend's migration holds the job queue's tables, for the version this worker uses."""

from importlib.resources import files
from pathlib import Path

MIGRATION = Path(__file__).parents[2] / "backend/migrations/0001_procrastinate.sql"


def test_the_migration_is_the_installed_versions_schema() -> None:
    schema = files("procrastinate").joinpath("sql", "schema.sql").read_text()
    assert MIGRATION.read_text() == schema
