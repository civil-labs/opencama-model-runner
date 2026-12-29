"""openavmkit is installed from the commit this worker was written against."""

import json
from importlib.metadata import distribution
from pathlib import Path

from openavmkit import headless

PINNED = "f49c61892f69d9d6d3fa061510d4871fa16cc694"


def test_openavmkit_is_the_pinned_commit() -> None:
    url = distribution("openavmkit").read_text("direct_url.json")
    assert url is not None
    assert json.loads(url)["vcs_info"]["commit_id"] == PINNED


def test_the_image_says_where_its_source_is() -> None:
    assert PINNED in (Path(__file__).parents[1] / "NOTICE").read_text()


def test_openavmkit_has_the_stages_we_run() -> None:
    assert headless.STAGES == ("assemble", "clean", "model")
