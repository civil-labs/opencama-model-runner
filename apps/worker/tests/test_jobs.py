import asyncio
import io
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pandas as pd
import pytest
from database import Database
from projects import project

from model_runner_worker import jobs, pipeline
from model_runner_worker.config import LoggingConfig
from model_runner_worker.logs import Log
from model_runner_worker.prepare import Prepared
from model_runner_worker.stages import Progress, RunCancelled
from model_runner_worker.tasks import queue_app, run_worker, send_queue_logs_to

TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736"


def _work(database: Database) -> str:
    """Do every waiting job, as the worker does, and return the logs."""
    stream = io.StringIO()
    log = Log(LoggingConfig(log_level="debug"), stream)
    send_queue_logs_to(log)
    app = queue_app(database.url, database.volume, log)
    asyncio.run(run_worker(app, database.url, database.volume, log, wait=False))
    return stream.getvalue()


def _records(logs: str, message: str) -> list[dict[str, Any]]:
    lines = [json.loads(x) for x in logs.splitlines()]
    records = [x["resourceLogs"][0]["scopeLogs"][0]["logRecords"][0] for x in lines]
    return [r for r in records if r["body"]["stringValue"] == message]


def _leftovers(database: Database) -> list[Path]:
    return list((database.volume / jobs.WORK).glob("*"))


@pytest.fixture
def imported(database: Database, prepared_folder: Path) -> Database:
    shutil.copytree(prepared_folder, database.volume / "datasets/one/prepared")
    return database


def test_import(database: Database, county: Path) -> None:
    database.files(county / "dataset")
    job = database.add_job("import_dataset")
    logs = _work(database)
    found = database.job(job)
    assert (found["status"], found["error"]) == ("succeeded", None)
    assert found["started_at"] < found["finished_at"]
    dataset = database.one("select * from datasets")
    assert dataset["status"] == "ready"
    assert dataset["schema_version"].startswith("1.")
    prepared = Prepared.load(database.volume / "datasets/one/prepared")
    assert dataset["summary"]["counts"]["parcels"] == len(prepared.parcels) > 500
    assert _leftovers(database) == []

    (finished,) = _records(logs, "Job finished")
    assert finished["traceId"] == TRACE_ID
    names = {a["key"] for a in finished["attributes"]}
    assert {"model_runner.job.id", "model_runner.job.kind", "model_runner.duration_ms"} <= names


def test_a_failed_import_says_why_and_can_be_retried(database: Database, county: Path) -> None:
    database.files(county / "dataset")
    manifest = database.volume / "datasets/one/files/manifest.json"
    good = manifest.read_text()
    manifest.write_text(json.dumps(json.loads(good) | {"schema_version": "2.0"}))
    job = database.add_job("import_dataset")
    logs = _work(database)
    assert database.job(job)["status"] == "failed"
    assert "schema version 2.0" in database.job(job)["error"]
    assert database.one("select * from datasets")["status"] == "failed"
    assert not (database.volume / "datasets/one/prepared").exists()
    assert "DatasetError" in (database.volume / "datasets/one/log.txt").read_text()
    assert len(_records(logs, "Job failed")) == 1

    manifest.write_text(good)
    again = database.add_job("import_dataset")
    _work(database)
    assert database.job(again)["status"] == "succeeded"
    assert database.one("select * from datasets")["error"] is None


def test_check_sales(imported: Database, prepared: Prepared) -> None:
    job = imported.add_job("check_sales", project(prepared))
    logs = _work(imported)
    assert imported.job(job)["status"] == "succeeded"
    result = imported.one("select result from sales_checks")["result"]
    funnel = result["funnel"]
    assert funnel["sales"] == prepared.sales["sale_id"].nunique()
    assert funnel["used"] + sum(x["sales"] for x in funnel["left_out"]) == funnel["sales"]
    assert result["evaluate"]["houses"]["median"]["value"] > 0
    assert result["time_index"]["houses"]
    flags = pd.read_parquet(imported.volume / "sales-checks/one/flags.parquet")
    assert len(flags) > 0
    assert flags["reason"].str.endswith(".").all()
    assert not flags["reason"].str.contains("look unusual").any(), "a flag has no words of its own"

    # Nothing of what the job worked on, such as a parcel's ID.
    ids = {*prepared.parcels["parcel_id"], *prepared.sales["sale_id"]}
    assert not any(i in logs for i in ids)
    assert "America/New_York" not in logs


@pytest.mark.timeout(200)
def test_run_models(imported: Database, prepared: Prepared) -> None:
    settings = project(prepared, tuning_trials=1)
    houses = settings.model_copy(update={"groups": settings.groups[:1]})
    job = imported.add_job("run_models", houses)
    _work(imported)
    found = imported.job(job)
    assert (found["status"], found["progress_fraction"]) == ("succeeded", 1)
    run = imported.one("select * from runs")
    assert run["result"]["final_model"] == {"houses": "ensemble"}
    assert len(run["tool_versions"]["openavmkit"]) == 40
    metrics = imported.backend.execute("select * from run_metrics").fetchall()
    assert {m["model"] for m in metrics} == {"lightgbm", "mra", "multi_mra", "ensemble", "existing"}
    assert all(m["median_low"] <= m["median"] <= m["median_high"] for m in metrics)
    files = {p.name for p in (imported.volume / "runs/one").iterdir()}
    assert {"run.json", "predictions.parquet", "sales.parquet", "log.txt"} <= files


def _slow(monkeypatch: pytest.MonkeyPatch, during: Callable[[], None]) -> None:
    """Stands in for a long model run. It calls `during` once it's going."""

    def run(*arguments: Any) -> dict[str, Any]:
        on_progress, cancelled = arguments[-2:]
        on_progress(Progress("model", "fit", "Fitting", 0.5))
        during()
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if cancelled():
                raise RunCancelled
            time.sleep(0.02)
        raise AssertionError("it was never told to stop")

    monkeypatch.setattr(pipeline, "run_models", run)


def test_cancelling_partway(
    imported: Database, prepared: Prepared, monkeypatch: pytest.MonkeyPatch
) -> None:
    job = imported.add_job("run_models", project(prepared))
    _slow(monkeypatch, lambda: imported.cancel(job))
    logs = _work(imported)
    found = imported.job(job)
    assert (found["status"], found["error"]) == ("aborted", None)
    assert (found["progress_stage"], found["progress_message"]) == ("model", "Fitting")
    assert not (imported.volume / "runs/one").exists()
    assert _leftovers(imported) == []
    assert len(_records(logs, "Job cancelled")) == 1


def test_a_worker_that_was_given_up_on_saves_nothing(
    imported: Database, prepared: Prepared, monkeypatch: pytest.MonkeyPatch
) -> None:
    job = imported.add_job("check_sales", project(prepared))

    def check(*arguments: Any) -> dict[str, Any]:
        arguments[4].mkdir()
        queued = imported.job(job)["queue_job_id"]
        imported.backend.execute(
            "select procrastinate_finish_job_v1(%s, 'failed', false)", [queued]
        )
        imported.backend.execute("update jobs set error = 'Lost' where id = %s", [job])
        return {"funnel": {}}

    monkeypatch.setattr(pipeline, "check_sales", check)
    _work(imported)
    assert imported.one("select result from sales_checks")["result"] is None
    assert not (imported.volume / "sales-checks/one").exists()
    assert imported.job(job)["error"] == "Lost"


def test_an_unexpected_error_keeps_its_details_in_the_jobs_log(
    imported: Database, prepared: Prepared, monkeypatch: pytest.MonkeyPatch
) -> None:
    job = imported.add_job("check_sales", project(prepared))

    def check(*_: Any) -> None:
        raise ValueError("could not convert '12 Example Street'")

    monkeypatch.setattr(pipeline, "check_sales", check)
    logs = _work(imported)
    assert imported.job(job)["error"] == jobs.UNEXPECTED
    assert "Example Street" not in logs
    assert '"ValueError"' in logs
    kept = (imported.volume / "sales-checks/one/log.txt").read_text()
    assert "Example Street" in kept


@pytest.mark.parametrize(("aborting", "status"), [(False, "failed"), (True, "aborted")])
def test_a_lost_workers_job_is_ended(database: Database, aborting: bool, status: str) -> None:
    job = database.add_job("import_dataset")
    worker = database.one(
        """insert into procrastinate_workers (last_heartbeat)
           values (now() - interval '61 seconds') returning id"""
    )["id"]
    database.backend.execute(
        "update procrastinate_jobs set status = 'doing', worker_id = %s, abort_requested = %s",
        [worker, aborting],
    )
    left = database.volume / jobs.WORK / str(job)
    left.mkdir(parents=True)
    with jobs.connect(database.url) as db:
        jobs.remove_leftovers(db, database.volume)
        assert left.exists(), "it may still be running"
        assert jobs.fail_lost_jobs(db, Log(LoggingConfig(), io.StringIO())) == [job]
        assert jobs.fail_lost_jobs(db, Log(LoggingConfig(), io.StringIO())) == []
        jobs.remove_leftovers(db, database.volume)
    assert not left.exists()
    assert (database.job(job)["status"], database.job(job)["error"]) == (status, jobs.LOST_WORKER)


def test_a_working_workers_job_is_left_alone(database: Database) -> None:
    database.add_job("import_dataset")
    database.backend.execute(
        """with w as (insert into procrastinate_workers default values returning id)
           update procrastinate_jobs set status = 'doing', worker_id = (select id from w)"""
    )
    with jobs.connect(database.url) as db:
        assert jobs.fail_lost_jobs(db, Log(LoggingConfig(), io.StringIO())) == []


class _Process:
    """The real worker, running a real job."""

    def __init__(self, database: Database) -> None:
        self.process = subprocess.Popen(
            [sys.executable, "-m", "model_runner_worker", "work"],
            env=os.environ | {"DATABASE_URL": database.url, "VOLUME_PATH": str(database.volume)},
            stdout=subprocess.PIPE,
            text=True,
        )
        self._database = database

    def wait_for_child(self, job: uuid.UUID) -> list[int]:
        """The job's own processes, once openavmkit is running."""
        folder = str(self._database.volume / jobs.WORK / str(job))
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            if self._database.job(job)["progress_stage"]:
                found = _processes(folder)
                if found:
                    return found
            time.sleep(0.1)
        raise AssertionError("the job never started")


def _processes(naming: str) -> list[int]:
    found: list[int] = []
    for path in Path("/proc").glob("[0-9]*/cmdline"):
        try:
            if naming in path.read_bytes().decode(errors="replace"):
                found.append(int(path.parent.name))
        except (FileNotFoundError, ProcessLookupError):
            continue
    return found


def _gone(folder: str) -> bool:
    deadline = time.monotonic() + 5
    while _processes(folder) and time.monotonic() < deadline:
        time.sleep(0.05)
    return not _processes(folder)


def test_stopping_the_worker_ends_its_job(imported: Database, prepared: Prepared) -> None:
    job = imported.add_job("run_models", project(prepared))
    worker = _Process(imported)
    worker.wait_for_child(job)
    worker.process.send_signal(signal.SIGTERM)
    output, _ = worker.process.communicate(timeout=30)
    assert worker.process.returncode == 0
    assert (imported.job(job)["status"], imported.job(job)["error"]) == ("failed", jobs.LOST_WORKER)
    assert _gone(str(job))
    assert _records(output, "Stopping")
    assert imported.one("select count(*) as n from procrastinate_workers")["n"] == 0


def test_killing_the_worker_ends_its_job_too(imported: Database, prepared: Prepared) -> None:
    job = imported.add_job("run_models", project(prepared))
    worker = _Process(imported)
    worker.wait_for_child(job)
    worker.process.kill()
    worker.process.communicate()
    assert _gone(str(job)), "openavmkit is still running"
    # What waiting 60 seconds does.
    imported.backend.execute(
        "update procrastinate_workers set last_heartbeat = now() - interval '61 seconds'"
    )
    _work(imported)
    assert (imported.job(job)["status"], imported.job(job)["error"]) == ("failed", jobs.LOST_WORKER)
    assert _leftovers(imported) == []
