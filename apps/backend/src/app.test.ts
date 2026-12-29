import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { testApp } from './test/app.ts'
import { testDatabase, type TestDatabase } from './test/database.ts'

let database: TestDatabase
beforeAll(async () => {
  database = await testDatabase()
})
afterAll(() => database.close())

describe('the server', () => {
  it('answers its health check without logging it', async () => {
    const { app, lines } = testApp(database)
    const response = await app.request('/api/health')
    expect(await response.json()).toEqual({ status: 'ok' })
    expect(lines).toEqual([])
  })

  it('answers tRPC, and shows nothing without a session', async () => {
    const { app } = testApp(database)
    const response = await app.request('/api/trpc/about')
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: { data: { code: 'UNAUTHORIZED' } } })
  })

  it('gives a 404 for an unknown API path', async () => {
    const { app } = testApp(database)
    expect((await app.request('/api/nothing')).status).toBe(404)
  })
})

describe('request logs', () => {
  const traceId = '4bf92f3577b34da6a3ce929d0e0e4736'

  it('have one record for each request', async () => {
    const { app, records } = testApp(database)
    await app.request('/api/trpc/about')
    expect(records()).toHaveLength(1)
    expect(records()[0]).toMatchObject({
      severityText: 'INFO',
      body: 'Request finished',
      eventName: 'model_runner.request.finished',
      attributes: {
        'http.request.method': 'GET',
        'http.route': '/api/trpc/*',
        'url.path': '/api/trpc/about',
        'http.response.status_code': 401,
      },
    })
  })

  it("continue the caller's trace, with a span of their own", async () => {
    const { app, records } = testApp(database)
    const headers = { traceparent: `00-${traceId}-00f067aa0ba902b7-01` }
    await app.request('/api/nothing', { headers })
    expect(records()[0]!.traceId).toBe(traceId)
    expect(records()[0]!.spanId).not.toBe('00f067aa0ba902b7')
  })

  it.each([undefined, 'nonsense', `00-${'0'.repeat(32)}-00f067aa0ba902b7-01`])(
    'start a trace when traceparent is %s',
    async (traceparent) => {
      const { app, records } = testApp(database)
      await app.request('/api/nothing', traceparent ? { headers: { traceparent } } : {})
      expect(records()[0]!.traceId).toMatch(/^(?!0+$)[0-9a-f]{32}$/)
    },
  )

  it('leave out query strings, headers and bodies', async () => {
    const { app, lines } = testApp(database)
    await app.request('/api/nothing?code=secret-code&state=secret-state', {
      method: 'POST',
      headers: { cookie: 'session=secret-cookie', authorization: 'Bearer secret-token' },
      body: 'secret-body',
    })
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toContain('secret')
  })

  it("say what went wrong in our own code, and tell the caller nothing", async () => {
    const { app, records } = testApp(database)
    app.get('/broken', () => {
      throw new TypeError('the details')
    })
    const response = await app.request('/broken')
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('the details')
    expect(records()[0]).toMatchObject({
      severityText: 'ERROR',
      attributes: { 'exception.type': 'TypeError', 'exception.message': 'the details' },
    })
  })
})
