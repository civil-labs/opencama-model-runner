"""The process that runs openavmkit. `stages` starts it."""

import json
import os
import signal
import sys
import threading
import traceback
from pathlib import Path
from typing import Any

from .stages import CANCELLED_EXIT, FAILED_EXIT


def _end_with_parent() -> None:
    """End this process's group when the worker goes, even if it was killed."""

    def watch() -> None:
        sys.stdin.buffer.read()
        os.killpg(os.getpgrp(), signal.SIGKILL)

    threading.Thread(target=watch, daemon=True).start()


def main(folder: Path, stages: list[str]) -> int:
    pipe = os.fdopen(int(os.environ["MODEL_RUNNER_PROGRESS_FD"]), "w", buffering=1)
    os.set_inheritable(pipe.fileno(), False)
    asked_to_stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: asked_to_stop.set())
    _end_with_parent()

    def send(message: dict[str, Any]) -> None:
        pipe.write(json.dumps(message) + "\n")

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
            run_stage(folder, stage, on_progress, asked_to_stop.is_set)
    except Cancelled:
        return CANCELLED_EXIT
    except Exception as e:
        traceback.print_exc()
        send({"error": f"{type(e).__name__}: {e}"})
        return FAILED_EXIT
    return 0


if __name__ == "__main__":
    code = main(Path(sys.argv[1]), sys.argv[2:])
    sys.stdout.flush()
    sys.stderr.flush()
    # Straight out: openavmkit's helper processes can hold up a normal exit.
    os._exit(code)
