import io
import json
import re
import signal
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from model_runner_worker.config import ConfigError, LoggingConfig, read_config
from model_runner_worker.logs import Log, exception_attributes, exception_type, trace
from model_runner_worker.stages import RunFailed

TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736"


def _config(**changes: Any) -> LoggingConfig:
    return LoggingConfig.model_validate({"model_runner_version": "1.2.3"} | changes)


def _records(text: str) -> list[dict[str, Any]]:
    """Each line's one record, checking that it's OTLP JSON."""
    out: list[dict[str, Any]] = []
    for line in text.splitlines():
        (resource,) = json.loads(line)["resourceLogs"]
        (scope,) = resource["scopeLogs"]
        (record,) = scope["logRecords"]
        record["resource"] = {a["key"]: a["value"] for a in resource["resource"]["attributes"]}
        record["attributes"] = {a["key"]: a["value"] for a in record.get("attributes", [])}
        out.append(record)
    return out


def test_one_line_of_otlp_json_for_each_record() -> None:
    stream = io.StringIO()
    log = Log(_config(), stream)
    log("warn", "First", {"model_runner.job.id": "j"}, "model_runner.first")
    log("info", "Second\nline")
    first, second = _records(stream.getvalue())
    assert first["severityNumber"] == 13
    assert first["severityText"] == "WARN"
    assert first["body"] == {"stringValue": "First"}
    assert first["eventName"] == "model_runner.first"
    assert first["attributes"] == {"model_runner.job.id": {"stringValue": "j"}}
    assert first["resource"]["service.name"] == {"stringValue": "model-runner-worker"}
    assert first["resource"]["service.version"] == {"stringValue": "1.2.3"}
    assert second["body"] == {"stringValue": "Second\nline"}


def test_a_job_logs_under_the_trace_that_queued_it() -> None:
    stream = io.StringIO()
    log = Log(_config(), stream)
    with trace(f"00-{TRACE_ID}-00f067aa0ba902b7-01"):
        log("info", "Job started")
    (record,) = _records(stream.getvalue())
    assert record["traceId"] == TRACE_ID
    assert re.fullmatch("[0-9a-f]{16}", record["spanId"])
    assert record["spanId"] != "00f067aa0ba902b7"


@pytest.mark.parametrize("bad", [None, "nonsense", f"00-{'0' * 32}-00f067aa0ba902b7-01"])
def test_a_job_with_no_valid_trace_starts_one(bad: str | None) -> None:
    stream = io.StringIO()
    log = Log(_config(), stream)
    with trace(bad):
        log("info", "Job started")
    (record,) = _records(stream.getvalue())
    assert re.fullmatch("(?!0+$)[0-9a-f]{32}", record["traceId"])


def test_levels() -> None:
    stream = io.StringIO()
    log = Log(_config(log_level="warn"), stream)
    log("info", "Quiet")
    log("error", "Loud")
    assert [r["body"]["stringValue"] for r in _records(stream.getvalue())] == ["Loud"]


def test_readable_lines_for_development() -> None:
    stream = io.StringIO()
    log = Log(_config(log_format="pretty"), stream)
    log("info", "Job started", {"model_runner.job.kind": "run_models"})
    assert re.fullmatch(
        r'\d\d:\d\d:\d\d INFO  Job started model_runner\.job\.kind="run_models"\n',
        stream.getvalue(),
    )


def test_an_openavmkit_failure_logs_its_type_and_not_its_message() -> None:
    stream = io.StringIO()
    log = Log(_config(), stream)
    log("error", "Job failed", exception_type(RunFailed("bad price at 12 Example Street")))
    assert "RunFailed" in stream.getvalue()
    assert "Example Street" not in stream.getvalue()


def test_our_own_errors_are_logged_in_full() -> None:
    try:
        raise KeyError("the details")
    except KeyError as e:
        attributes = exception_attributes(e)
    assert attributes.get("exception.type") == "KeyError"
    assert "the details" in attributes.get("exception.message", "")
    assert "Traceback" in attributes.get("exception.stacktrace", "")


def test_a_crash_does_not_lose_the_last_line() -> None:
    script = """
import os, signal
from model_runner_worker.config import LoggingConfig
from model_runner_worker.logs import Log
Log(LoggingConfig())("info", "Last words")
os.kill(os.getpid(), signal.SIGKILL)
"""
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True)
    assert done.returncode == -signal.SIGKILL
    assert [r["body"]["stringValue"] for r in _records(done.stdout)] == ["Last words"]


def test_settings_at_fault_are_named_without_their_values(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("DATABASE_URL", "mysql://user:secret@host/db")
    monkeypatch.setenv("VOLUME_PATH", "")
    with pytest.raises(ConfigError) as failure:
        read_config()
    assert str(failure.value) == "Settings missing: VOLUME_PATH; not valid: DATABASE_URL"
    monkeypatch.setenv("DATABASE_URL", "postgres://user:secret@host/db")
    monkeypatch.setenv("VOLUME_PATH", str(tmp_path))
    assert read_config().volume_path == tmp_path
