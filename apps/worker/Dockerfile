# syntax=docker/dockerfile:1
# The Python worker. Build it from the repository's root.
#
# This image contains openavmkit, which is licensed under AGPL-3.0. NOTICE says
# where its source is.

# The Python version in mise.toml.
FROM python:3.11.18-slim-trixie AS build
COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /usr/local/bin/uv
# openavmkit is installed from git.
RUN apt-get update && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never \
    UV_PROJECT_ENVIRONMENT=/app/.venv
WORKDIR /repo/apps/worker
COPY apps/worker/pyproject.toml apps/worker/uv.lock apps/worker/README.md ./
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked --no-dev --no-install-project
COPY apps/worker/src src
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked --no-dev --no-editable

FROM python:3.11.18-slim-trixie
ARG MODEL_RUNNER_VERSION=dev
# LightGBM needs OpenMP.
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 app && useradd --uid 10001 --gid app --no-create-home app \
    && install -d -o app -g app /data
# Libraries keep caches in the home folder, and the image's own files are read-only.
ENV PATH=/app/.venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    HOME=/tmp \
    MODEL_RUNNER_VERSION=$MODEL_RUNNER_VERSION \
    VOLUME_PATH=/data
WORKDIR /app
COPY --from=build /app/.venv .venv
COPY LICENSE apps/worker/NOTICE ./
USER 10001:10001
VOLUME /data
CMD ["python", "-m", "model_runner_worker", "work"]
