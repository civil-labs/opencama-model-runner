"""The worker's commands.

    python -m model_runner_worker work

The others run on local files, with no database: for development and tests.

python -m model_runner_worker synthetic <folder> [--parcels 2000] [--seed 1]
python -m model_runner_worker prepare <dataset> <out>
python -m model_runner_worker run <dataset> <settings.json> <out>
"""

import argparse
import json
import resource
import sys
import tempfile
import time
from pathlib import Path

from .pipeline import check_sales, run_models
from .prepare import prepare
from .project import ProjectSettings, read_settings
from .stages import Progress


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="model_runner_worker")
    commands = parser.add_subparsers(dest="command", required=True)
    make = commands.add_parser("synthetic", help="make a synthetic civil-os dataset")
    make.add_argument("folder", type=Path)
    make.add_argument("--parcels", type=int, default=2000)
    make.add_argument("--seed", type=int, default=1)
    make.add_argument("--outline-points", type=int, default=5)
    ready = commands.add_parser("prepare", help="import a dataset")
    ready.add_argument("dataset", type=Path)
    ready.add_argument("out", type=Path)
    run = commands.add_parser("run", help="import a dataset, check its sales and run models")
    run.add_argument("dataset", type=Path)
    run.add_argument("settings", type=Path)
    run.add_argument("out", type=Path)
    commands.add_parser("work", help="take jobs from the queue until told to stop")
    given = parser.parse_args(arguments)

    if given.command == "work":
        from .worker import work

        return work()

    if given.command == "synthetic":
        from .synthetic import generate

        generate(
            given.folder,
            parcels=given.parcels,
            seed=given.seed,
            outline_points=given.outline_points,
        )
        return 0
    if given.command == "prepare":
        prepare(given.dataset, given.out)
        return 0
    settings = read_settings(json.loads(given.settings.read_text()))
    seconds = run_pipeline(given.dataset, settings, given.out)
    print(json.dumps(seconds))
    return 0


def run_pipeline(dataset: Path, settings: ProjectSettings, out: Path) -> dict[str, float]:
    """Import, check and run into `out`. Returns how long each took, and the peak memory in MB."""

    def show(progress: Progress) -> None:
        print(f"{progress.stage}: {progress.message}", file=sys.stderr)

    took: dict[str, float] = {}
    started = time.monotonic()
    prepare(dataset, out / "prepared")
    took["import"] = time.monotonic() - started
    for name, job in (("check", check_sales), ("run", run_models)):
        started = time.monotonic()
        with tempfile.TemporaryDirectory(prefix="model-runner-") as work:
            job(out / "prepared", settings, {}, Path(work), out / name, show, lambda: False)
        took[name] = time.monotonic() - started
    children = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
    took["largest_process_mb"] = children / 1024
    return {k: round(v, 1) for k, v in took.items()}


if __name__ == "__main__":
    sys.exit(main())
