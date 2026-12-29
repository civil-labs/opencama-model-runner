"""Runs models as the worker does, without a database or a queue.

A test in the backend runs this as a command, to read what the worker really writes:

    python tests/ran.py <prepared> <settings.json> <out>
"""

import json
import sys
import tempfile
from pathlib import Path

from model_runner_worker.pipeline import run_models
from model_runner_worker.project import read_settings


def main(prepared: str, settings_file: str, out: str) -> None:
    settings = read_settings(json.loads(Path(settings_file).read_text()))
    with tempfile.TemporaryDirectory(prefix="model-runner-") as work:
        run_models(
            Path(prepared),
            settings,
            {},
            Path(work),
            Path(out),
            lambda _: None,
            lambda: False,
        )


if __name__ == "__main__":
    main(*sys.argv[1:])
