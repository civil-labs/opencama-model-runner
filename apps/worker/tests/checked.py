"""Checks sales as the worker does, without a database or a queue.

A test in the backend runs this as a command, to read what the worker really writes:

    python tests/checked.py <prepared> <settings.json> <decisions.json> <out>
"""

import json
import sys
import tempfile
from pathlib import Path

from model_runner_worker.pipeline import check_sales
from model_runner_worker.project import read_settings


def main(prepared: str, settings_file: str, decisions_file: str, out: str) -> None:
    settings = read_settings(json.loads(Path(settings_file).read_text()))
    decisions = json.loads(Path(decisions_file).read_text())
    with tempfile.TemporaryDirectory(prefix="model-runner-") as work:
        check_sales(
            Path(prepared),
            settings,
            decisions,
            Path(work),
            Path(out),
            lambda _: None,
            lambda: False,
        )


if __name__ == "__main__":
    main(*sys.argv[1:])
