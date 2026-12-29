"""A Postgres built from the backend's own migrations, and rows as the backend adds them."""

import json
import shutil
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import psycopg
from psycopg.types.json import Jsonb
from testcontainers.community.postgres import PostgresContainer

from model_runner_worker.jobs import FILES, Connection, connect
from model_runner_worker.project import ProjectSettings

BACKEND = Path(__file__).parents[2] / "backend"
TEMPLATE = "model_runner_template"


@contextmanager
def postgres() -> Iterator[str]:
    container = PostgresContainer("postgres:18-alpine", dbname=TEMPLATE, driver=None)
    with container.with_command("postgres -c fsync=off") as server:
        url = server.get_connection_url()
        with psycopg.connect(url, autocommit=True) as db:
            for file in [*sorted(BACKEND.glob("migrations/*.sql")), BACKEND / "src/db/roles.sql"]:
                db.execute(file.read_text())  # pyright: ignore
            for role in ("backend", "worker"):
                db.execute(f"alter role model_runner_{role} password '{role}'")  # pyright: ignore
        yield url


class Database:
    """A database of its own, with one user and one dataset."""

    def __init__(self, server: str, volume: Path) -> None:
        self._server = server
        self.volume = volume
        self.name = f"test_{uuid.uuid4().hex}"
        with psycopg.connect(self._at("postgres"), autocommit=True) as db:
            db.execute(f"create database {self.name} template {TEMPLATE}")  # pyright: ignore
        self.url = self._at(self.name, "worker")
        self.backend: Connection = connect(self._at(self.name, "backend"))
        self.user = self._insert("users", issuer="i", subject="s")
        self.dataset = self._insert(
            "datasets",
            civil_os_dataset_id=uuid.uuid4(),
            legal_as_of="2026-01-01T00:00:00Z",
            sales_since="2021-01-01",
            status="importing",
            folder="datasets/one",
        )

    def _at(self, name: str, role: str | None = None) -> str:
        parts = urlsplit(self._server)
        login = f"model_runner_{role}:{role}" if role else f"{parts.username}:{parts.password}"
        return urlunsplit(
            parts._replace(netloc=f"{login}@{parts.hostname}:{parts.port}", path=name)
        )

    def _insert(self, table: str, **values: Any) -> uuid.UUID:
        names = ", ".join(values)
        marks = ", ".join(["%s"] * len(values))
        row = self.backend.execute(
            f"insert into {table} ({names}) values ({marks}) returning id",  # pyright: ignore[reportArgumentType]
            list(values.values()),
        ).fetchone()
        assert row is not None
        return row["id"]

    def files(self, dataset: Path) -> None:
        """Put a dataset's files where the backend downloads them."""
        shutil.copytree(dataset, self.volume / "datasets/one" / FILES)

    def add_job(self, kind: str, settings: ProjectSettings | None = None) -> uuid.UUID:
        subject: dict[str, Any] = {}
        if settings is not None:
            document = Jsonb(json.loads(settings.model_dump_json()))
            subject["project_id"] = self._insert(
                "projects",
                name="P",
                owner_id=self.user,
                dataset_id=self.dataset,
                settings=document,
            )
            frozen = {"settings": document, "sale_decisions": Jsonb({})} | subject
            if kind == "check_sales":
                check = self._insert(
                    "sales_checks", **frozen, inputs_hash="h", folder="sales-checks/one"
                )
                subject["sales_check_id"] = check
            else:
                run = self._insert("runs", **frozen, started_by_id=self.user, folder="runs/one")
                subject["run_id"] = run
        job = uuid.uuid4()
        queued = self.backend.execute(
            """select (procrastinate_defer_jobs_v2(array[
                 row('model-runner', %s, 0, %s, null, %s, null, 'ordered')
                   ::procrastinate_job_to_defer_v2]))[1] as id""",
            [kind, str(uuid.uuid4()), Jsonb({"job_id": str(job)})],
        ).fetchone()
        assert queued is not None
        self._insert(
            "jobs",
            id=job,
            kind=kind,
            queue_job_id=queued["id"],
            queued_by_id=self.user,
            dataset_id=self.dataset,
            traceparent="00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
            **subject,
        )
        return job

    def one(self, statement: str, *values: Any) -> dict[str, Any]:
        row = self.backend.execute(statement, list(values)).fetchone()  # pyright: ignore[reportArgumentType]
        assert row is not None
        return row

    def job(self, job: uuid.UUID) -> dict[str, Any]:
        return self.one(
            """select j.*, q.status::text from jobs j
               join procrastinate_jobs q on q.id = j.queue_job_id where j.id = %s""",
            job,
        )

    def cancel(self, job: uuid.UUID) -> None:
        self.backend.execute(
            "select procrastinate_cancel_job_v1(%s, true, false)", [self.job(job)["queue_job_id"]]
        )
