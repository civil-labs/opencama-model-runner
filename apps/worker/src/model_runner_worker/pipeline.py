"""What each kind of job does, on files alone."""

import json
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pandas as pd

from .openavmkit_inputs import write_inputs
from .prepare import Prepared
from .project import Decisions, ProjectSettings
from .results import collect_check, collect_run
from .sale_rules import left_out, used_sales
from .stages import IMPORT, Progress, RunFailed, run_stages

OnProgress = Callable[[Progress], None]
Cancelled = Callable[[], bool]


def import_dataset(
    dataset: Path, work: Path, out: Path, on_progress: OnProgress, cancelled: Cancelled
) -> dict[str, Any]:
    """Write the prepared files. Returns what the Data step shows."""
    command = [sys.executable, "-m", "model_runner_worker.child", IMPORT, str(dataset), str(out)]
    # Stopping partway does no harm: only `out` is written.
    run_stages(work, [], on_progress, cancelled, command=command, grace_seconds=0)
    return json.loads((out / "dataset.json").read_text())


def check_sales(
    prepared_folder: Path,
    settings: ProjectSettings,
    decisions: Decisions,
    work: Path,
    out: Path,
    on_progress: OnProgress,
    cancelled: Cancelled,
) -> dict[str, Any]:
    """Time-adjust and scrutinize the sales. `work` is scratch space, for the caller to delete."""
    prepared = Prepared.load(prepared_folder)
    reasons = left_out(prepared, settings, decisions)
    write_inputs(work, prepared, settings, _some_sales(prepared, reasons), decisions)
    run_stages(work, ["assemble", "clean"], on_progress, cancelled)
    return collect_check(work, prepared, settings, reasons, out)


def run_models(
    prepared_folder: Path,
    settings: ProjectSettings,
    decisions: Decisions,
    work: Path,
    out: Path,
    on_progress: OnProgress,
    cancelled: Cancelled,
) -> dict[str, Any]:
    """Value every parcel in the modeled groups, from the settings alone."""
    prepared = Prepared.load(prepared_folder)
    reasons = left_out(prepared, settings, decisions)
    write_inputs(work, prepared, settings, _some_sales(prepared, reasons), decisions)
    run_stages(work, ["assemble", "clean", "model"], on_progress, cancelled)
    on_progress(Progress("collect", "collect", "Saving results", None))
    return collect_run(work, prepared, settings, decisions, out)


def _some_sales(prepared: Prepared, reasons: pd.Series) -> pd.DataFrame:
    used = used_sales(prepared, reasons)
    if used.empty:
        # openavmkit stops too, but blames the model groups.
        raise RunFailed("No sales count. Look at the sale codes and the dates to use sales from.")
    return used
