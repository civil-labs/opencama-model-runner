"""OpenTelemetry logs, with the same fields as the backend's (apps/backend/src/logging).

A message is short and fixed, and whatever varies is an attribute. `Attributes` is the whole list
of what a record may hold, so logging anything else fails the type check. openavmkit's errors can
quote property data: for those, log `exception_type` alone.
"""

import json
import re
import secrets
import sys
import traceback
import uuid
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, datetime
from typing import IO, Literal, TypedDict

from opentelemetry.exporter.otlp.json.file.log_exporter import FileLogExporter
from opentelemetry.exporter.otlp.proto.http.log_exporter import OTLPLogExporter
from opentelemetry.logs import LogRecord, SeverityNumber
from opentelemetry.sdk.logs import LoggerProvider, ReadableLogRecord
from opentelemetry.sdk.logs.export import (
    BatchLogRecordProcessor,
    LogRecordExporter,
    LogRecordExportResult,
    SimpleLogRecordProcessor,
)
from opentelemetry.sdk.resources import Resource
from opentelemetry.trace import NonRecordingSpan, SpanContext, TraceFlags, set_span_in_context

from .config import LoggingConfig

Level = Literal["debug", "info", "warn", "error", "fatal"]

Attributes = TypedDict(
    "Attributes",
    {
        "exception.type": str,
        "exception.message": str,
        "exception.stacktrace": str,
        "model_runner.duration_ms": int,
        "model_runner.reason": str,
        # Names only. A value can be a secret.
        "model_runner.settings": list[str],
        "model_runner.job.id": str,
        "model_runner.job.kind": str,
        "model_runner.project.id": str,
        "model_runner.run.id": str,
        "model_runner.dataset.id": str,
    },
    total=False,
)

_LEVELS = {
    "debug": SeverityNumber.DEBUG,
    "info": SeverityNumber.INFO,
    "warn": SeverityNumber.WARN,
    "error": SeverityNumber.ERROR,
    "fatal": SeverityNumber.FATAL,
}
_TRACEPARENT = re.compile(r"00-(?!0{32})([0-9a-f]{32})-(?!0{16})([0-9a-f]{16})-([0-9a-f]{2})")
_span: ContextVar[SpanContext | None] = ContextVar("span", default=None)


@contextmanager
def trace(traceparent: str | None) -> Iterator[None]:
    """Log under the trace that queued a job, or a new one if it has none."""
    parent = _TRACEPARENT.fullmatch(traceparent or "")
    span = SpanContext(
        trace_id=int(parent[1], 16) if parent else secrets.randbits(128) or 1,
        span_id=secrets.randbits(64) or 1,
        is_remote=False,
        trace_flags=TraceFlags(int(parent[3], 16) if parent else 0),
    )
    token = _span.set(span)
    try:
        yield
    finally:
        _span.reset(token)


class Log:
    def __init__(self, config: LoggingConfig, stream: IO[str] | None = None) -> None:
        self._lowest = _LEVELS[config.log_level].value
        self._provider = LoggerProvider(
            Resource(
                {
                    "service.name": "model-runner-worker",
                    "service.version": config.model_runner_version,
                    "service.instance.id": str(uuid.uuid4()),
                }
            )
        )
        to: IO[str] = sys.stdout if stream is None else stream
        match config.otel_logs_exporter:
            case "otlp":
                self._provider.add_log_record_processor(BatchLogRecordProcessor(OTLPLogExporter()))
            case "otlp/stdout":
                pretty = config.log_format == "pretty"
                exporter = _PrettyExporter(to) if pretty else FileLogExporter(stream=to)
                self._provider.add_log_record_processor(SimpleLogRecordProcessor(exporter))
            case "none":
                pass
        self._logger = self._provider.get_logger("model-runner")

    def __call__(
        self,
        level: Level,
        message: str,
        attributes: Attributes | None = None,
        event: str | None = None,
    ) -> None:
        """`event` names a kind of record that something might look for."""
        severity = _LEVELS[level]
        if severity.value < self._lowest:
            return
        span = _span.get()
        self._logger.emit(
            LogRecord(
                timestamp=int(datetime.now(UTC).timestamp() * 1e9),
                severity_number=severity,
                severity_text=level.upper(),
                body=message,
                attributes=dict(attributes or {}),  # pyright: ignore[reportArgumentType]
                event_name=event,
                context=set_span_in_context(NonRecordingSpan(span)) if span else None,
            )
        )

    def close(self) -> None:
        """Send what's waiting."""
        self._provider.shutdown()


class _PrettyExporter(LogRecordExporter):
    """For reading in a terminal."""

    def __init__(self, stream: IO[str]) -> None:
        self._stream = stream

    def export(self, batch: Sequence[ReadableLogRecord]) -> LogRecordExportResult:
        for item in batch:
            record = item.log_record
            attributes = dict(record.attributes or {})
            stack = attributes.pop("exception.stacktrace", None)
            time = datetime.fromtimestamp((record.timestamp or 0) / 1e9, UTC).strftime("%H:%M:%S")
            details = [f"{k}={json.dumps(v, default=list)}" for k, v in attributes.items()]
            line = " ".join([time, f"{record.severity_text:<5}", str(record.body), *details])
            print(line if stack is None else f"{line}\n{stack}", file=self._stream, flush=True)
        return LogRecordExportResult.SUCCESS

    def force_flush(self, timeout_millis: int = 10_000) -> bool:
        return True

    def shutdown(self, timeout_millis: float = 30_000, **_: object) -> None:
        pass


def exception_attributes(error: BaseException) -> Attributes:
    """An error of our own code, in full."""
    return {
        "exception.type": type(error).__name__,
        "exception.message": str(error),
        "exception.stacktrace": "".join(traceback.format_exception(error)),
    }


def exception_type(error: BaseException) -> Attributes:
    """An error whose text can quote property data. The rest is in the job's log.txt."""
    return {"exception.type": type(error).__name__}
