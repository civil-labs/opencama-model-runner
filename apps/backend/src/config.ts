/** The backend's settings, from environment variables. Each is checked at startup. */
import { z } from 'zod'

export const DEFAULT_PORT = 4320

const setting = z.string().trim().min(1)
const url = z.url({ protocol: /^https?$/ })

const logging = z.object({
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  LOG_FORMAT: z.enum(['otlp', 'pretty']).default('otlp'),
  // OpenTelemetry's own names. The SDK reads the endpoint and its other settings itself.
  OTEL_LOGS_EXPORTER: z.enum(['otlp/stdout', 'otlp', 'none']).default('otlp/stdout'),
  MODEL_RUNNER_VERSION: setting.default('dev'),
})
export type LoggingConfig = z.infer<typeof logging>

const config = logging.extend({
  PORT: z.coerce.number().int().min(1).max(65535).default(DEFAULT_PORT),
  // Where people reach the app, such as https://model-runner.example.com.
  APP_URL: url.transform((value) => new URL(value).origin),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  // Shared with the workers.
  VOLUME_PATH: setting,
  // Where DuckDB's extensions are. The image sets it.
  DUCKDB_EXTENSIONS: setting.optional(),
  // Encrypts tokens in the database: 32 random bytes in base64.
  SESSION_KEY: z
    .base64()
    .transform((value) => Buffer.from(value, 'base64'))
    .refine((key) => key.length === 32),
  CIVIL_OS_URL: url,
  OIDC_CLIENT_ID: setting,
  OIDC_CLIENT_SECRET: setting,
  OIDC_SCOPE: setting.default('openid profile email offline_access'),
  BASEMAP_STYLE_URL: url,
  // Other places its tiles, fonts and icons come from, separated by commas. Browsers
  // are told to allow only these and the style's own.
  BASEMAP_ORIGINS: z
    .string()
    .default('')
    .transform((value) => value.split(',').filter((part) => part.trim()))
    .pipe(z.array(z.string().trim().pipe(url).transform((value) => new URL(value).origin))),
})
export type Config = z.infer<typeof config>

type Environment = Record<string, string | undefined>

/** The message has the settings' names and never their values, which can be secrets. */
export class ConfigError extends Error {
  readonly settings: string[]

  constructor(missing: string[], invalid: string[]) {
    const parts = [
      missing.length > 0 && `missing: ${missing.join(', ')}`,
      invalid.length > 0 && `not valid: ${invalid.join(', ')}`,
    ]
    super(`Settings ${parts.filter(Boolean).join('; ')}`)
    this.name = 'ConfigError'
    this.settings = [...missing, ...invalid]
  }
}

function read<T>(schema: z.ZodType<T>, environment: Environment): T {
  // An empty variable is the same as none: Compose passes unset ones as "".
  const given = Object.fromEntries(Object.entries(environment).filter(([, value]) => value))
  const result = schema.safeParse(given)
  if (result.success) return result.data
  const names = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))]
  throw new ConfigError(
    names.filter((name) => !(name in given)),
    names.filter((name) => name in given),
  )
}

export const readConfig = (environment: Environment): Config => read(config, environment)

/** Logging has to work even when other settings are wrong, to say so. */
export function readLoggingConfig(environment: Environment): LoggingConfig {
  try {
    return read(logging, environment)
  } catch {
    return logging.parse({})
  }
}
