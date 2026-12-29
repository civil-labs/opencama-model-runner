"""One job, from its row in the database to its results. No queue: tasks.py has that.

A job works in a folder of its own on the volume. Its files are renamed into place when they're
complete, and its rows follow in one transaction, so nothing half done can be mistaken for a
result.
"""

import json
import shutil
import time
import traceback
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from . import pipeline
from .logs import Attributes, Log, exception_type
from .prepare import DatasetError
from .project import read_settings
from .stages import LOG, Progress, RunCancelled, RunFailed

LOST_AFTER_SECONDS = 60
# A dataset's own files, as the backend downloaded them, and what the import makes of them.
FILES = "files"
PREPARED = "prepared"
WORK = "work"

LOST_WORKER = "The worker stopped before this finished. You can start it again."
CANCELLED_IMPORT = "The import was cancelled."
UNEXPECTED = "Something went wrong in Model Runner. The job's log has the details."

Json = dict[str, Any]
Connection = psycopg.Connection[Json]
Stopping = Callable[[], str | None]


class JobFailed(Exception):
    """Tells the queue that a job failed. It has no message, because the queue logs it."""


class JobCancelled(Exception):
    """The user cancelled the job."""


@dataclass(frozen=True)
class Job:
    id: UUID
    kind: str
    queue_job_id: int
    dataset_id: UUID
    project_id: UUID | None
    sales_check_id: UUID | None
    run_id: UUID | None
    traceparent: str | None

    @property
    def attributes(self) -> Attributes:
        out: Attributes = {
            "model_runner.job.id": str(self.id),
            "model_runner.job.kind": self.kind,
            "model_runner.dataset.id": str(self.dataset_id),
        }
        if self.project_id:
            out["model_runner.project.id"] = str(self.project_id)
        if self.run_id:
            out["model_runner.run.id"] = str(self.run_id)
        return out


def connect(url: str) -> Connection:
    # dict_row's rows are what Connection says they are, which its type can't show.
    return psycopg.connect(url, row_factory=dict_row, autocommit=True, connect_timeout=10)  # pyright: ignore


_COLUMNS = (
    "id, kind, queue_job_id, dataset_id, project_id, sales_check_id, run_id, traceparent"  # of Job
)


def load(db: Connection, job_id: str) -> Job:
    row = db.execute(f"select {_COLUMNS} from jobs where id = %s", [job_id]).fetchone()  # pyright: ignore[reportArgumentType]
    if row is None:
        raise LookupError("The queue has a job that the app doesn't")
    return Job(**row)


class Performer:
    """Does jobs, one at a time."""

    def __init__(self, database_url: str, volume: Path, log: Log) -> None:
        self._url = database_url
        self._volume = volume
        self._log = log

    def perform(self, job: Job, stopping: Stopping) -> None:
        """Do a job. `stopping` says why it should end early: "cancel" or "shutdown"."""
        started = time.monotonic()
        self._log("info", "Job started", job.attributes, "model_runner.job.started")
        work = self._volume / WORK / str(job.id)
        with connect(self._url) as db:
            db.execute("update jobs set started_at = now() where id = %s", [job.id])
            try:
                work.mkdir(parents=True)
                self._do(db, job, work, lambda: stopping() is not None)
            except Exception as e:
                self._end(db, job, work, e, stopping(), started)
            else:
                self._log("info", "Job finished", _took(job, started), "model_runner.job.finished")
            finally:
                shutil.rmtree(work, ignore_errors=True)

    def _end(
        self,
        db: Connection,
        job: Job,
        work: Path,
        error: Exception,
        why: str | None,
        started: float,
    ) -> None:
        """Record how a job ended without a result, and tell the queue."""
        if isinstance(error, JobFailed):
            # Someone gave up on this job, and has recorded that.
            raise error
        took = _took(job, started)
        if isinstance(error, RunCancelled) and why != "shutdown":
            text = CANCELLED_IMPORT if job.kind == "import_dataset" else None
            _finish(db, job, text)
            self._log("info", "Job cancelled", took, "model_runner.job.cancelled")
            raise JobCancelled from None
        if isinstance(error, RunCancelled):
            text = LOST_WORKER
        elif isinstance(error, RunFailed | DatasetError):
            text = str(error)
            took |= exception_type(error)
        else:
            text = UNEXPECTED
            # Pandas can quote a value it couldn't convert, so only the job's log gets the message.
            took |= exception_type(error)
        self._keep_log(db, job, work, error)
        _finish(db, job, text)
        self._log("error", "Job failed", took, "model_runner.job.failed")
        raise JobFailed from None

    def _keep_log(self, db: Connection, job: Job, work: Path, error: Exception) -> None:
        """Put a failed job's log where a finished one's would be."""
        folder = self._folder(db, job)
        folder.mkdir(parents=True, exist_ok=True)
        text = "".join(traceback.format_exception(error))
        with (folder / LOG).open("ab") as kept:
            if (work / LOG).exists():
                kept.write((work / LOG).read_bytes())
            kept.write(f"=== Model Runner ===\n{text}".encode())

    def _do(self, db: Connection, job: Job, work: Path, cancelled: Callable[[], bool]) -> None:
        report = _Reporter(db, job)
        out = work / "out"
        scratch = work / "scratch"
        scratch.mkdir()
        dataset = self._volume / _dataset_folder(db, job)
        try:
            if job.kind == "import_dataset":
                summary = pipeline.import_dataset(dataset / FILES, scratch, out, report, cancelled)
                self._save(db, job, out, dataset / PREPARED, lambda: _save_import(db, job, summary))
                return
            table = "sales_checks" if job.kind == "check_sales" else "runs"
            row = db.execute(
                f"select settings, sale_decisions from {table} where id = %s",  # pyright: ignore[reportArgumentType]
                [job.sales_check_id or job.run_id],
            ).fetchone()
            assert row is not None
            do = pipeline.check_sales if job.kind == "check_sales" else pipeline.run_models
            save = _save_check if job.kind == "check_sales" else _save_run
            result = do(
                dataset / PREPARED,
                read_settings(row["settings"]),
                row["sale_decisions"],
                scratch,
                out,
                report,
                cancelled,
            )
            if cancelled():
                raise RunCancelled
            self._save(db, job, out, self._folder(db, job), lambda: save(db, job, result))
        finally:
            # Next to `out`, for _keep_log.
            if (scratch / LOG).exists():
                shutil.copyfile(scratch / LOG, work / LOG)

    def _folder(self, db: Connection, job: Job) -> Path:
        if job.kind == "import_dataset":
            return self._volume / _dataset_folder(db, job)
        table = "sales_checks" if job.kind == "check_sales" else "runs"
        row = db.execute(
            f"select folder from {table} where id = %s",  # pyright: ignore[reportArgumentType]
            [job.sales_check_id or job.run_id],
        ).fetchone()
        assert row is not None
        return self._volume / row["folder"]

    def _save(
        self, db: Connection, job: Job, out: Path, final: Path, rows: Callable[[], None]
    ) -> None:
        with db.transaction():
            # Holding the queue's row keeps anyone from giving up on this job until it's saved.
            still = db.execute(
                """select abort_requested from procrastinate_jobs
                   where id = %s and status = 'doing' for update""",
                [job.queue_job_id],
            ).fetchone()
            if still is None:
                raise JobFailed
            if still["abort_requested"]:
                raise RunCancelled
            # Left by an attempt that got this far and then couldn't save its rows.
            shutil.rmtree(final, ignore_errors=True)
            final.parent.mkdir(parents=True, exist_ok=True)
            out.rename(final)
            rows()
            db.execute(
                "update jobs set finished_at = now(), progress_fraction = 1 where id = %s",
                [job.id],
            )


class _Reporter:
    """Saves progress, at most once a second."""

    def __init__(self, db: Connection, job: Job) -> None:
        self._db = db
        self._job = job
        self._stage = ""
        self._last = float("-inf")

    def __call__(self, progress: Progress) -> None:
        now = time.monotonic()
        if progress.stage == self._stage and now - self._last < 1:
            return
        self._stage, self._last = progress.stage, now
        fraction = progress.fraction
        self._db.execute(
            """update jobs set progress_stage = %s, progress_message = %s, progress_fraction = %s
               where id = %s""",
            [
                progress.stage,
                progress.message,
                None if fraction is None else min(max(fraction, 0.0), 1.0),
                self._job.id,
            ],
        )


def _dataset_folder(db: Connection, job: Job) -> str:
    row = db.execute("select folder from datasets where id = %s", [job.dataset_id]).fetchone()
    assert row is not None
    return row["folder"]


def _took(job: Job, started: float) -> Attributes:
    out = job.attributes
    out["model_runner.duration_ms"] = round((time.monotonic() - started) * 1000)
    return out


def _finish(db: Connection, job: Job, error: str | None) -> None:
    with db.transaction():
        db.execute("update jobs set error = %s, finished_at = now() where id = %s", [error, job.id])
        if job.kind == "import_dataset":
            db.execute(
                "update datasets set status = 'failed', error = %s where id = %s",
                [error, job.dataset_id],
            )


# Results


def _save_import(db: Connection, job: Job, summary: Json) -> None:
    db.execute(
        """update datasets set status = 'ready', error = null, ready_at = now(),
             schema_version = %s, summary = %s
           where id = %s""",
        [summary["schema_version"], _jsonb(summary), job.dataset_id],
    )


def _save_check(db: Connection, job: Job, result: Json) -> None:
    db.execute(
        "update sales_checks set result = %s where id = %s", [_jsonb(result), job.sales_check_id]
    )


def _save_run(db: Connection, job: Job, result: Json) -> None:
    kept = {k: result[k] for k in ("final_model", "valued_parcels", "contribution_checks")}
    db.execute(
        "update runs set result = %s, tool_versions = %s where id = %s",
        [_jsonb(kept), _jsonb(result["versions"]), job.run_id],
    )
    for group, models in result["figures"].items():
        for model, figures in (models or {}).items():
            row: Json = {"run": job.run_id, "group": group, "model": model}
            row["sales"] = figures["sales"]
            for name in ("median", "cod", "prd", "prb"):
                figure = figures[name] or {}
                row |= {f"{name}_{end}": figure.get(end) for end in ("value", "low", "high")}
            db.execute(
                """insert into run_metrics
                     (run_id, model_group, model, sales_set, sales,
                      median, median_low, median_high, cod, cod_low, cod_high,
                      prd, prd_low, prd_high, prb, prb_low, prb_high)
                   values
                     (%(run)s, %(group)s, %(model)s, 'holdout', %(sales)s,
                      %(median_value)s, %(median_low)s, %(median_high)s,
                      %(cod_value)s, %(cod_low)s, %(cod_high)s,
                      %(prd_value)s, %(prd_low)s, %(prd_high)s,
                      %(prb_value)s, %(prb_low)s, %(prb_high)s)""",
                row,
            )


def _jsonb(value: Json) -> Jsonb:
    # Postgres has no NaN in JSON. Refusing it here says so more clearly.
    return Jsonb(value, dumps=lambda v: json.dumps(v, allow_nan=False))


# Other workers' jobs


def fail_lost_jobs(db: Connection, log: Log) -> list[UUID]:
    """End the jobs of workers that stopped reporting in, as the backend does too."""
    with db.transaction():
        rows = db.execute(
            """select j.id, q.abort_requested
               from procrastinate_jobs q join jobs j on j.queue_job_id = q.id
               where q.status = 'doing' and not exists (
                 select from procrastinate_workers w
                 where w.id = q.worker_id
                   and w.last_heartbeat > now() - make_interval(secs => %s))
               for update of q skip locked""",
            [LOST_AFTER_SECONDS],
        ).fetchall()
        lost = [(load(db, str(r["id"])), r["abort_requested"]) for r in rows]
        for job, aborting in lost:
            db.execute(
                "select procrastinate_finish_job_v1(%s, %s::procrastinate_job_status, false)",
                [job.queue_job_id, "aborted" if aborting else "failed"],
            )
            _finish(db, job, LOST_WORKER)
    for job, _ in lost:
        log("error", "Lost a job's worker", job.attributes, "model_runner.job.lost")
    return [job.id for job, _ in lost]


def remove_leftovers(db: Connection, volume: Path) -> None:
    """Delete the working folders of jobs that aren't running any more."""
    folders = {p.name: p for p in (volume / WORK).glob("*") if p.is_dir()}
    if not folders:
        return
    running = db.execute(
        """select j.id::text from jobs j join procrastinate_jobs q on q.id = j.queue_job_id
           where q.status = 'doing' and j.id::text = any(%s)""",
        [list(folders)],
    ).fetchall()
    for name in folders.keys() - {r["id"] for r in running}:
        shutil.rmtree(folders[name], ignore_errors=True)
