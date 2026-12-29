"""The process that does a job's heavy work, so running out of memory ends it and not the worker.

`stages` starts it, to run openavmkit or to import a dataset.
"""

import json
import os
import signal
import sys
import threading
import traceback
from collections.abc import Callable
from pathlib import Path
from typing import Any

from .stages import CANCELLED_EXIT, FAILED_EXIT, IMPORT


def _end_with_parent() -> None:
    """End this process's group when the worker goes, even if it was killed."""

    def watch() -> None:
        sys.stdin.buffer.read()
        os.killpg(os.getpgrp(), signal.SIGKILL)

    threading.Thread(target=watch, daemon=True).start()


Send = Callable[[dict[str, Any]], None]


def main(arguments: list[str]) -> int:
    pipe = os.fdopen(int(os.environ["MODEL_RUNNER_PROGRESS_FD"]), "w", buffering=1)
    os.set_inheritable(pipe.fileno(), False)
    asked_to_stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: asked_to_stop.set())
    _end_with_parent()

    def send(message: dict[str, Any]) -> None:
        pipe.write(json.dumps(message) + "\n")

    if arguments[0] == IMPORT:
        return _import(Path(arguments[1]), Path(arguments[2]), send)
    return _openavmkit(Path(arguments[0]), arguments[1:], send, asked_to_stop.is_set)


def _import(dataset: Path, out: Path, send: Send) -> int:
    send({"stage": IMPORT, "step": IMPORT, "message": "Reading the dataset", "fraction": None})
    from .prepare import DatasetError, prepare

    try:
        prepare(dataset, out)
    except Exception as e:
        traceback.print_exc()
        known = isinstance(e, DatasetError)
        send({"error": str(e) if known else "This dataset's files couldn't be read."})
        return FAILED_EXIT
    return 0


def _openavmkit(
    folder: Path, stages: list[str], send: Send, asked_to_stop: Callable[[], bool]
) -> int:
    send({"stage": stages[0], "step": "start", "message": "Starting openavmkit", "fraction": 0.0})
    from openavmkit.headless import run_stage
    from openavmkit.progress import Cancelled, ProgressEvent

    def on_progress(event: ProgressEvent) -> None:
        send(
            {
                "stage": event.stage or "",
                "step": event.step,
                "message": event.message,
                "fraction": event.fraction,
            }
        )

    try:
        for stage in stages:
            print(f"=== {stage} ===", flush=True)
            run_stage(folder, stage, on_progress, asked_to_stop)
    except Cancelled:
        return CANCELLED_EXIT
    except Exception as e:
        traceback.print_exc()
        send({"error": f"{type(e).__name__}: {e}"})
        return FAILED_EXIT
    return 0


if __name__ == "__main__":
    code = main(sys.argv[1:])
    sys.stdout.flush()
    sys.stderr.flush()
    # Straight out: openavmkit's helper processes can hold up a normal exit.
    os._exit(code)
