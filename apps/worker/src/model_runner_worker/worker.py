"""The long-running worker. It doesn't take jobs yet: it checks what it needs, then waits."""

import os
import signal
import threading

import psycopg

from .config import ConfigError, read_config, read_logging_config
from .logs import Log, exception_attributes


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
    stopping = threading.Event()
    for name in (signal.SIGTERM, signal.SIGINT):
        signal.signal(name, lambda *_: stopping.set())
    log("info", "Started", event="model_runner.started")
    stopping.wait()
    log("info", "Stopping", event="model_runner.stopping")
    log.close()
    return 0
