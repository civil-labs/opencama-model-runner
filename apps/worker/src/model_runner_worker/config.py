"""The worker's settings, from environment variables. Each is checked at startup."""

from pathlib import Path
from typing import Literal

from pydantic import Field, ValidationError
from pydantic_settings import BaseSettings, SettingsConfigDict


class ConfigError(Exception):
    """Names the settings at fault, and never their values, which can be secrets."""

    def __init__(self, missing: list[str], invalid: list[str]) -> None:
        parts = [f"missing: {', '.join(missing)}"] if missing else []
        parts += [f"not valid: {', '.join(invalid)}"] if invalid else []
        super().__init__(f"Settings {'; '.join(parts)}")
        self.settings = [*missing, *invalid]


class LoggingConfig(BaseSettings):
    # An empty variable is the same as none: Compose passes unset ones as "".
    model_config = SettingsConfigDict(env_ignore_empty=True, extra="ignore")

    log_level: Literal["debug", "info", "warn", "error"] = "info"
    log_format: Literal["otlp", "pretty"] = "otlp"
    # OpenTelemetry's own names. The SDK reads the endpoint and its other settings itself.
    otel_logs_exporter: Literal["otlp/stdout", "otlp", "none"] = "otlp/stdout"
    model_runner_version: str = "dev"


class Config(LoggingConfig):
    database_url: str = Field(pattern=r"^postgres(ql)?://")
    # Shared with the backend.
    volume_path: Path


def read_config() -> Config:
    try:
        return Config()  # pyright: ignore[reportCallIssue]
    except ValidationError as e:
        found = [(str(p["loc"][0]).upper(), p["type"]) for p in e.errors()]
        raise ConfigError(
            [name for name, kind in found if kind == "missing"],
            [name for name, kind in found if kind != "missing"],
        ) from None


def read_logging_config() -> LoggingConfig:
    """Logging has to work even when settings are wrong, to say so."""
    try:
        return LoggingConfig()
    except ValidationError:
        return LoggingConfig.model_construct()
