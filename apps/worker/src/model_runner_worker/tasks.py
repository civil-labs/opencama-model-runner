"""The queue: Procrastinate's worker, and how it runs our jobs."""

import asyncio
import contextlib
import logging
from pathlib import Path

import procrastinate
from procrastinate.exceptions import JobAborted
from procrastinate.job_context import AbortReason

from . import jobs
from .jobs import JobCancelled, Performer
from .logs import Level, Log, exception_type, trace

QUEUE = "model-runner"
KINDS = ("import_dataset", "check_sales", "run_models")
HEARTBEAT_SECONDS = 10
LOST_CHECK_SECONDS = 30
# How long a running job gets to finish once the worker is told to stop. Kubernetes and Compose
# must wait longer than this and the child's own 10 seconds.
SHUTDOWN_SECONDS = 5


def queue_app(database_url: str, volume: Path, log: Log) -> procrastinate.App:
    app = procrastinate.App(
        connector=procrastinate.PsycopgConnector(conninfo=database_url, min_size=1, max_size=4)
    )
    performer = Performer(database_url, volume, log)

    async def perform(context: procrastinate.JobContext, job_id: str) -> None:
        def why() -> str | None:
            reason = context.abort_reason()
            if reason is None:
                return None
            return "shutdown" if reason == AbortReason.SHUTDOWN else "cancel"

        def work() -> None:
            with jobs.connect(database_url) as db:
                job = jobs.load(db, job_id)
            with trace(job.traceparent):
                performer.perform(job, why)

        # In a thread, so the worker keeps reporting in. Being told to stop cancels this
        # coroutine, but the thread must end first: it sees `why`, and stops its child.
        running = asyncio.ensure_future(asyncio.to_thread(work))
        try:
            while not running.done():
                with contextlib.suppress(asyncio.CancelledError):
                    await asyncio.wait({running})
            running.result()
        except JobCancelled:
            raise JobAborted from None

    for kind in KINDS:
        app.task(name=kind, queue=QUEUE, pass_context=True)(perform)
    return app


async def run_worker(
    app: procrastinate.App, database_url: str, volume: Path, log: Log, *, wait: bool = True
) -> None:
    """Take jobs until told to stop, or without `wait`, until there are none."""

    def look_after_others() -> None:
        with jobs.connect(database_url) as db:
            jobs.fail_lost_jobs(db, log)
            jobs.remove_leftovers(db, volume)

    async def keep_looking() -> None:
        while True:
            try:
                await asyncio.to_thread(look_after_others)
            except Exception as e:
                # The database may be away for a moment. The next look tries again.
                log("warn", "Could not check for lost jobs", exception_type(e))
            await asyncio.sleep(LOST_CHECK_SECONDS)

    async with app.open_async():
        looking = asyncio.create_task(keep_looking())
        try:
            await app.run_worker_async(
                queues=[QUEUE],
                concurrency=1,
                wait=wait,
                shutdown_graceful_timeout=SHUTDOWN_SECONDS,
                update_heartbeat_interval=HEARTBEAT_SECONDS,
                stalled_worker_timeout=jobs.LOST_AFTER_SECONDS,
            )
        finally:
            looking.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await looking


class QueueLogs(logging.Handler):
    """Passes Procrastinate's own logs to ours.

    What it says of a job's outcome is left out, because jobs.py logs that. Of an error, only the
    type is kept.
    """

    _OURS = frozenset({"job_success", "job_error", "job_aborted", "start_job"})

    def __init__(self, log: Log) -> None:
        super().__init__()
        self._log = log

    def emit(self, record: logging.LogRecord) -> None:
        if getattr(record, "action", None) in self._OURS:
            return
        level: Level = (
            "error"
            if record.levelno >= logging.ERROR
            else "warn"
            if record.levelno >= logging.WARNING
            else "debug"
        )
        error = record.exc_info[1] if record.exc_info else None
        text = record.getMessage() if error is None else "The job queue had an error"
        self._log(level, text, exception_type(error) if error else None)


def send_queue_logs_to(log: Log) -> None:
    for name in ("procrastinate", "psycopg"):
        logger = logging.getLogger(name)
        logger.handlers = [QueueLogs(log)]
        logger.propagate = False
        logger.setLevel(logging.DEBUG if name == "procrastinate" else logging.WARNING)
