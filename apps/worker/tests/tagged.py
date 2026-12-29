"""Which group openavmkit itself puts each parcel in.

A test in the backend runs this as a command, to compare the preview with it:

    python tests/tagged.py <prepared> <settings.json> <out.json>
"""

import json
import os
import sys
import tempfile
from pathlib import Path

import pandas as pd

from model_runner_worker.openavmkit_inputs import write_inputs
from model_runner_worker.prepare import Prepared
from model_runner_worker.project import read_settings
from model_runner_worker.sale_rules import left_out, used_sales


def tagged(folder: Path) -> pd.Series:
    """Each parcel's group, from inputs that are already in `folder`. "" is for none."""
    from openavmkit.headless import run_stage

    before = os.getcwd()
    try:
        run_stage(folder, "assemble", lambda _: None, lambda: False)
    finally:
        os.chdir(before)
    universe = pd.read_parquet(folder / "out" / "look" / "1-assemble-universe.parquet")
    groups = universe.set_index("key")["model_group"].astype("string")
    return groups.fillna("").replace("UNKNOWN", "")


def main(prepared_folder: str, settings_file: str, out: str) -> None:
    prepared = Prepared.load(Path(prepared_folder))
    settings = read_settings(json.loads(Path(settings_file).read_text()))
    used = used_sales(prepared, left_out(prepared, settings, {}))
    with tempfile.TemporaryDirectory(prefix="model-runner-") as work:
        write_inputs(Path(work), prepared, settings, used, {})
        groups = tagged(Path(work))
    sales = used.assign(group=used["parcel_id"].map(groups))
    counts = sales.groupby(["group", "is_vacant"]).size()
    result = {
        "groups": groups.to_dict(),
        "sales": [
            {"group": group, "vacant": bool(vacant), "sales": int(n)}
            for (group, vacant), n in counts.items()  # pyright: ignore[reportGeneralTypeIssues]
        ],
    }
    Path(out).write_text(json.dumps(result))


if __name__ == "__main__":
    main(*sys.argv[1:])
