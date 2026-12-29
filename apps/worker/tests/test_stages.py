import os
import subprocess
import sys
import time
from pathlib import Path

import pytest

from model_runner_worker.stages import (
    LOG,
    OUT_OF_MEMORY,
    Progress,
    RunCancelled,
    RunFailed,
    run_stages,
)

SEND = """
import json, os, signal, subprocess, sys, time
pipe = os.fdopen(int(os.environ["MODEL_RUNNER_PROGRESS_FD"]), "w", buffering=1)
def send(**message): pipe.write(json.dumps(message) + "\\n")
def report(step): send(stage="model", step=step, message=step, fraction=None)
"""


def _run(folder: Path, script: str, **options: object) -> list[Progress]:
    seen: list[Progress] = []
    options.setdefault("cancelled", lambda: False)
    run_stages(folder, [], seen.append, command=[sys.executable, "-c", SEND + script], **options)  # pyright: ignore[reportArgumentType]
    return seen


def _running(pid: int) -> bool:
    try:
        state = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
    except (FileNotFoundError, ProcessLookupError):
        # The second is when it goes between opening the file and reading it.
        return False
    return state != "Z"


def _ends(pid: int) -> bool:
    """Whether it's gone within a few seconds: a killed process takes a moment to go."""
    deadline = time.monotonic() + 3
    while _running(pid) and time.monotonic() < deadline:
        time.sleep(0.02)
    return not _running(pid)


def test_progress_and_output_are_kept_apart(tmp_path: Path) -> None:
    script = 'report("one"); print(\'{"error": "printed, not sent"}\'); report("two")'
    seen = _run(tmp_path, script)
    assert [p.step for p in seen] == ["one", "two"]
    assert "printed, not sent" in (tmp_path / LOG).read_text()


@pytest.mark.parametrize("listens", [True, False])
def test_cancelling_ends_everything_the_child_started(tmp_path: Path, listens: bool) -> None:
    """One child stops when asked. The other ignores it, and is killed after the wait."""
    how = "sys.exit(3)" if listens else "None"
    script = f"""
signal.signal(signal.SIGTERM, lambda *_: {how})
other = subprocess.Popen([sys.executable, "-c",
    "import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(60)"])
report(f"{{os.getpid()}} {{other.pid}}")
while True: time.sleep(0.05)
"""
    seen: list[Progress] = []
    started = time.monotonic()
    with pytest.raises(RunCancelled):
        run_stages(
            tmp_path,
            [],
            seen.append,
            lambda: bool(seen),
            command=[sys.executable, "-c", SEND + script],
            grace_seconds=1.0,
        )
    assert time.monotonic() - started < 5
    for pid in seen[0].step.split():
        assert _ends(int(pid))


@pytest.mark.parametrize(
    ("script", "message"),
    [
        ('send(error="ValueError: no sales"); sys.exit(4)', "ValueError: no sales"),
        ('send(error="MemoryError: "); sys.exit(4)', OUT_OF_MEMORY),
        ('send(error="X: Unable to allocate 9 GiB"); sys.exit(4)', OUT_OF_MEMORY),
        ("os.kill(os.getpid(), signal.SIGKILL)", OUT_OF_MEMORY),
        ("sys.exit(7)", "It stopped without saying why (code 7)"),
    ],
)
def test_each_way_of_failing_has_its_message(tmp_path: Path, script: str, message: str) -> None:
    with pytest.raises(RunFailed) as failure:
        _run(tmp_path, script)
    assert str(failure.value).startswith(message)


def test_the_child_does_not_get_the_workers_settings(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATABASE_URL", "postgres://secret")
    seen = _run(tmp_path, 'report(" ".join(os.environ))')
    names = seen[0].step.split()
    assert "PATH" in names
    assert "DATABASE_URL" not in names


def test_openavmkits_own_errors_reach_the_user(tmp_path: Path) -> None:
    (tmp_path / "in").mkdir()
    (tmp_path / "in" / "settings.json").write_text("{}")
    with pytest.raises(RunFailed):
        run_stages(tmp_path, ["assemble"], lambda _: None, lambda: False)
    assert "Traceback" in (tmp_path / LOG).read_text()


def test_the_child_ends_when_the_worker_is_killed(tmp_path: Path) -> None:
    worker = """
import sys
from pathlib import Path
from model_runner_worker.stages import run_stages
run_stages(Path(sys.argv[1]), ["assemble"], lambda p: print(p.step, flush=True), lambda: False,
           command=[sys.executable, "-c", sys.argv[2]])
"""
    child = """
import os, time
from model_runner_worker.child import _end_with_parent
_end_with_parent()
pipe = os.fdopen(int(os.environ["MODEL_RUNNER_PROGRESS_FD"]), "w", buffering=1)
pipe.write('{"stage": "", "message": "", "fraction": null, "step": "%d"}\\n' % os.getpid())
time.sleep(60)
"""
    process = subprocess.Popen(
        [sys.executable, "-c", worker, str(tmp_path), child],
        stdout=subprocess.PIPE,
        text=True,
        env=os.environ,
    )
    assert process.stdout is not None
    pid = int(process.stdout.readline())
    assert _running(pid)
    process.kill()
    process.wait()
    assert _ends(pid)
