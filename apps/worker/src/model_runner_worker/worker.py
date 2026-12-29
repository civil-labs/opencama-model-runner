"""The long-running worker."""

import asyncio
import os

import psycopg

from .config import ConfigError, read_config, read_logging_config
from .logs import Log, exception_attributes
from .tasks import queue_app, run_worker, send_queue_logs_to


def work() -> int:
    log = Log(read_logging_config())
    try:
        config = read_config()
        with psycopg.connect(config.database_url, connect_timeout=10) as connection:
            connection.execute("select 1 from jobs limit 1")
        if not os.access(config.volume_path, os.W_OK):
            raise PermissionError("The worker can't write to VOLUME_PATH")
    except Exception as e:
        attributes = exception_attributes(e)
        if isinstance(e, ConfigError):
            attributes["model_runner.settings"] = e.settings
        log("fatal", "Could not start", attributes)
        log.close()
        return 1
    send_queue_logs_to(log)
    app = queue_app(config.database_url, config.volume_path, log)
    log("info", "Started", event="model_runner.started")
    try:
        # Procrastinate handles SIGTERM and SIGINT.
        asyncio.run(run_worker(app, config.database_url, config.volume_path, log))
    except Exception as e:
        log("fatal", "The worker stopped by itself", exception_attributes(e))
        return 1
    finally:
        log("info", "Stopping", event="model_runner.stopping")
        log.close()
    return 0
