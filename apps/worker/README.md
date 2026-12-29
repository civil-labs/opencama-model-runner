# Worker

Runs [openavmkit](https://github.com/larsiusprime/openavmkit) on civil-os modeling datasets.

openavmkit is AGPL-3.0 or commercial. Only this app imports it.

```sh
uv sync
uv run ruff check
uv run ruff format --check
uv run pyright
uv run pytest
```

To run the whole pipeline on a made-up county, with no database:

```sh
uv run python -m model_runner_worker synthetic /tmp/county --parcels 2000
uv run python -m model_runner_worker run /tmp/county/dataset settings.json /tmp/county/out
```

`settings.json` is a `ProjectSettings` (`src/model_runner_worker/project.py`).
`tests/projects.py` has one for this county.
