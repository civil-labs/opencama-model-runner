import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { testApp } from './test/app.ts'
import { testDatabase, type TestDatabase } from './test/database.ts'

const PAGE = '<!doctype html><title>Model Runner</title>'
let database: TestDatabase
let folder: string
beforeAll(async () => {
  database = await testDatabase()
  const parent = await mkdtemp(join(tmpdir(), 'frontend-'))
  folder = join(parent, 'public')
  await mkdir(join(folder, 'assets'), { recursive: true })
  await writeFile(join(parent, 'secret.txt'), 'secret')
  await writeFile(join(folder, 'index.html'), PAGE)
  await writeFile(join(folder, 'assets', 'index-abc123.js'), 'let a = 1\n'.repeat(500))
})
afterAll(async () => {
  await database.close()
  await rm(join(folder, '..'), { recursive: true })
})

const get = (path: string, init?: RequestInit) => testApp(database, {}, folder).app.request(path, init)

describe('the frontend', () => {
  it.each(['/', '/index.html', '/projects/1/sales'])('has the page at %s', async (path) => {
    const response = await get(path)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(PAGE)
    expect(response.headers.get('content-type')).toMatch(/^text\/html/)
    expect(response.headers.get('cache-control')).toBe('no-cache')
  })

  it('has its files, compressed and kept for a year', async () => {
    const headers = { 'accept-encoding': 'gzip' }
    const response = await get('/assets/index-abc123.js', { headers })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toMatch(/javascript/)
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(response.headers.get('content-encoding')).toBe('gzip')
  })

  it('has neither the page nor a year of caching for a file that is missing', async () => {
    const response = await get('/assets/index-old.js')
    expect(response.status).toBe(404)
    expect(await response.text()).not.toBe(PAGE)
    expect(response.headers.get('cache-control')).toBeNull()
  })

  it("doesn't answer for the API", async () => {
    const response = await get('/api/nothing')
    expect(response.status).toBe(404)
    expect(response.headers.get('content-type')).toMatch(/json/)
  })

  it('refuses anything but reading', async () => {
    expect((await get('/', { method: 'POST' })).status).toBe(404)
  })

  it.each(['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt'])(
    'stays in its folder for %s',
    async (path) => {
      expect(await (await get(path)).text()).not.toContain('secret')
    },
  )
})

describe('security headers', () => {
  it.each(['/', '/assets/index-abc123.js', '/assets/none.js', '/api/health', '/api/nothing'])(
    'are on %s',
    async (path) => {
      const { headers } = await get(path)
      expect(headers.get('x-content-type-options')).toBe('nosniff')
      const policy = headers.get('content-security-policy')!
      expect(policy).toContain("default-src 'none'; script-src 'self'")
      expect(policy).toContain("connect-src 'self' https://tiles.example.com;")
      expect(policy).toContain("frame-ancestors 'none'")
      expect(policy).not.toContain('unsafe')
    },
  )

  it("allow the basemap's other hosts, when there are some", async () => {
    const settings = { BASEMAP_ORIGINS: 'https://glyphs.example.com, https://a.example.com/x' }
    const { app } = testApp(database, settings, folder)
    const policy = (await app.request('/')).headers.get('content-security-policy')
    expect(policy).toContain(
      "connect-src 'self' https://tiles.example.com https://glyphs.example.com https://a.example.com;",
    )
  })
})
