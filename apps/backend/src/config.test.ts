import { randomBytes } from 'node:crypto'
import { expect, it } from 'vitest'
import { ConfigError, readConfig } from './config.ts'
import { testEnvironment } from './test/app.ts'

it('reads settings, with defaults', () => {
  const config = readConfig({ ...testEnvironment, LOG_LEVEL: '' })
  expect(config).toMatchObject({ PORT: 4320, LOG_LEVEL: 'info', OTEL_LOGS_EXPORTER: 'otlp/stdout' })
  expect(config.SESSION_KEY).toHaveLength(32)
})

it.each([
  ['DATABASE_URL', undefined, 'missing: DATABASE_URL'],
  ['OIDC_CLIENT_SECRET', '', 'missing: OIDC_CLIENT_SECRET'],
  ['SESSION_KEY', randomBytes(8).toString('base64'), 'not valid: SESSION_KEY'],
  ['APP_URL', 'model runner', 'not valid: APP_URL'],
  ['PORT', 'http', 'not valid: PORT'],
])('names %s when it is %j, without its value', (name, value, message) => {
  const attempt = () => readConfig({ ...testEnvironment, [name]: value })
  expect(attempt).toThrow(ConfigError)
  expect(attempt).toThrow(message)
  if (value) expect(attempt).not.toThrow(value)
})
