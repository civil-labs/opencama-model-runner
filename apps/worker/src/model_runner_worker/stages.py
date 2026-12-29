"""Runs openavmkit's stages in a process of their own, which can be cancelled.

openavmkit changes the working directory, prints as it goes and starts processes itself, so it
can't share the worker's process. The child gets a session of its own, so ending its process group
ends everything it started. Progress comes over a pipe that nothing else writes to.

The messages for running out of memory are adapted from OAK box (MIT).
Copyright (c) 2026 Lars A. Doucet and Oakbox contributors
"""

import contextlib
import json
import os
import selectors
import signal
import subprocess
import sys
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

LOG = "log.txt"
GRACE_SECONDS = 10.0
_POLL_SECONDS = 0.25
CANCELLED_EXIT = 3
FAILED_EXIT = 4
# The child's first argument, to import a dataset instead of running openavmkit.
IMPORT = "import"

OUT_OF_MEMORY = (
    "It ran out of memory. Try fewer variables or models, or ask for a worker with more memory."
)
_MEMORY_SIGNS = ("MemoryError", "TerminatedWorkerError", "Unable to allocate")

# The child doesn't get the worker's settings, such as its database URL.
_PASSED_ON = ("PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "TZ", "VIRTUAL_ENV")


@dataclass(frozen=True)
class Progress:
    stage: str
    step: str
    message: str
    # How far through its stage it is, from 0 to 1, when that's known.
    fraction: float | None


class RunCancelled(Exception):
    """The run was cancelled, and nothing of it is still running."""


class RunFailed(Exception):
    """The work stopped with an error. The text is for the user, and can quote their data."""


def run_stages(
    folder: Path,
    stages: Sequence[str],
    on_progress: Callable[[Progress], None],
    cancelled: Callable[[], bool],
    *,
    command: Sequence[str] | None = None,
    grace_seconds: float = GRACE_SECONDS,
) -> None:
    """Run stages in `folder`, adding what they print to its log.txt.

    `cancelled` is called several times a second. When it says so, the child is asked to stop,
    and its whole process group is killed after `grace_seconds`. `command` replaces the one
    that runs openavmkit.
    """
    command = command or [sys.executable, "-m", "model_runner_worker.child", str(folder), *stages]
    reader, writer = os.pipe()
    environment = {k: v for k, v in os.environ.items() if k in _PASSED_ON}
    environment |= {
        "PYTHONUTF8": "1",
        "PYTHONHASHSEED": "0",
        "MPLBACKEND": "Agg",
        # A thread for each core, in each process, all waiting by spinning: two runs on one
        # machine slow each other down many times over. openavmkit's own processes do the
        # parallel work.
        "OMP_NUM_THREADS": "1",
        "OPENBLAS_NUM_THREADS": "1",
        "MKL_NUM_THREADS": "1",
        "MODEL_RUNNER_PROGRESS_FD": str(writer),
    }
    with (folder / LOG).open("ab") as log:
        try:
            child = subprocess.Popen(
                command,
                stdin=subprocess.PIPE,  # closes if this process dies, which ends the child
                stdout=log,
                stderr=subprocess.STDOUT,
                env=environment,
                pass_fds=[writer],
                start_new_session=True,
            )
        finally:
            os.close(writer)
    try:
        error, was_cancelled = _follow(child, reader, on_progress, cancelled, grace_seconds)
    finally:
        os.close(reader)
        _kill_group(child)
        if child.stdin:
            child.stdin.close()
    if was_cancelled or child.returncode == CANCELLED_EXIT:
        raise RunCancelled
    if child.returncode != 0:
        raise RunFailed(_explain(child.returncode, error))


def _follow(
    child: subprocess.Popen[bytes],
    reader: int,
    on_progress: Callable[[Progress], None],
    cancelled: Callable[[], bool],
    grace_seconds: float,
) -> tuple[str | None, bool]:
    """Pass on progress until the child ends. Returns its error, and whether it was cancelled."""
    error: str | None = None
    pending = b""
    kill_at: float | None = None
    os.set_blocking(reader, False)
    with selectors.DefaultSelector() as selector:
        selector.register(reader, selectors.EVENT_READ)
        while True:
            ended = child.poll() is not None
            if selector.get_map() and selector.select(0 if ended else _POLL_SECONDS):
                chunk = os.read(reader, 65536)
                if not chunk:
                    selector.unregister(reader)
                *lines, pending = (pending + chunk).split(b"\n")
                for line in lines:
                    message = json.loads(line)
                    if "error" in message:
                        error = message["error"]
                    else:
                        on_progress(Progress(**message))
                if chunk:
                    continue
            elif not ended and not selector.get_map():
                time.sleep(_POLL_SECONDS)
            if ended:
                return error, kill_at is not None
            if kill_at is None and cancelled():
                kill_at = time.monotonic() + grace_seconds
                child.send_signal(signal.SIGTERM)
            elif kill_at is not None and time.monotonic() >= kill_at:
                _kill_group(child)


def _kill_group(child: subprocess.Popen[bytes]) -> None:
    """End the child and all it started. Safe when they've ended already."""
    with contextlib.suppress(ProcessLookupError):
        os.killpg(child.pid, signal.SIGKILL)
    child.wait()


def _explain(code: int, error: str | None) -> str:
    if code in (-signal.SIGKILL, 128 + signal.SIGKILL):
        return OUT_OF_MEMORY
    if error is None:
        return f"It stopped without saying why (code {code}). Its log may say more."
    if any(sign in error for sign in _MEMORY_SIGNS):
        return OUT_OF_MEMORY
    return error
