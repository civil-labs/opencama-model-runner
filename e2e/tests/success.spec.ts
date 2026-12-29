/**
 * The spec's success test, on the demo: a modeler goes from a dataset to values, using
 * only the browser. A colleague then sees all of it, and works on a copy.
 */
import { expect, test, type Browser, type Page } from '@playwright/test'
import { networkLog } from './network.ts'
import { savedTokens } from './tokens.ts'

const APP = 'http://localhost:4320'
const IDP = 'http://idp.localhost:4390'
const BASEMAP = 'https://tiles.openfreemap.org'
/** The spec's limit. */
const CANCEL_MS = 15_000
const CHECK_MS = 3 * 60_000
const RUN_MS = 10 * 60_000

const STEPS = ['Data', 'Model groups', 'Sales', 'Evaluate', 'Variables', 'Models', 'Results']

/** A browser of someone's own, signed in, with a log of its network. */
async function signIn(browser: Browser, email: string, har: string) {
  const context = await browser.newContext({ recordHar: { path: har, content: 'embed' } })
  // The test doesn't depend on another site.
  await context.route(`${BASEMAP}/**`, (route) =>
    route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  )
  const blocked: string[] = []
  await context.exposeFunction('reportBlocked', (what: string) => blocked.push(what))
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const { reportBlocked } = window as unknown as { reportBlocked: (what: string) => void }
      reportBlocked(`${event.effectiveDirective} ${event.blockedURI}`)
    })
  })
  const page = await context.newPage()
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await page.locator('input[name=login]').fill(email)
  await page.locator('input[name=password]').fill('demo-password')
  await page.locator('button[type=submit]').click()
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible()
  const finish = async () => {
    await context.close()
    expect(errors, 'errors in the page').toEqual([])
    expect(blocked, 'what the content security policy blocked').toEqual([])
    return networkLog(har)
  }
  return { page, finish }
}

const steps = (page: Page) => page.getByRole('navigation', { name: 'Steps' })
async function go(page: Page, step: string) {
  await steps(page).getByRole('link', { name: step, exact: true }).click()
  await expect(page.getByRole('heading', { name: step, level: 1 })).toBeVisible()
}
async function confirm(page: Page) {
  await page.getByRole('button', { name: 'Confirm', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Confirmed' })).toBeVisible()
}
async function checkSales(page: Page) {
  await page.getByRole('button', { name: 'Check sales' }).click()
  await expect(page.getByRole('progressbar', { name: 'Sales check' })).toBeVisible()
  await expect(page.getByText(/^Up to date/)).toBeVisible({ timeout: CHECK_MS })
}

/** Clicks around the middle of the map until it hits a parcel. */
async function chooseParcel(page: Page) {
  const box = (await page.locator('canvas.maplibregl-canvas').boundingBox())!
  const chosen = page.getByRole('region', { name: 'Chosen parcel' })
  const around = [0, 20, -30, 45, -60]
  const places = around.flatMap((x) => around.map((y) => [x, y] as const))
  await expect(async () => {
    for (const [x, y] of places) {
      await page.mouse.click(box.x + box.width / 2 + x, box.y + box.height / 2 + y)
      if (await chosen.isVisible({ timeout: 0 })) return
      await page.waitForTimeout(150)
    }
    await expect(chosen).toBeVisible({ timeout: 500 })
  }).toPass({ timeout: 60_000 })
  return chosen
}

/** An API call from the page itself, with its session. */
const mutate = (page: Page, name: string, input: unknown) =>
  page.evaluate(
    async ([path, body]) => {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      })
      return response.status
    },
    [`/api/trpc/${name}`, JSON.stringify(input)] as const,
  )

test('a modeler values a county, and a colleague sees it and copies it', async ({
  browser,
}, info) => {
  const alex = await signIn(browser, 'alex@example.com', info.outputPath('alex.har'))
  const { page } = alex

  await test.step('make a project from a civil-os dataset', async () => {
    await page.getByRole('link', { name: 'New project' }).click()
    await page.getByRole('button', { name: 'Choose', exact: true }).first().click()
    await expect(page.getByRole('heading', { name: '2. Start the project' })).toBeVisible({
      timeout: 60_000,
    })
    // Its form is there once the dataset has been imported.
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Demo county')
    await page.getByRole('button', { name: 'Create project' }).click()
    await expect(page.getByRole('heading', { name: 'Data', level: 1 })).toBeVisible()
    await confirm(page)
  })
  const projectId = /projects\/([0-9a-f-]+)\//.exec(page.url())![1]!

  await test.step('define model groups, and see them on a map', async () => {
    await go(page, 'Model groups')
    await page.getByRole('button', { name: 'Suggest groups' }).click()
    await expect(page.getByRole('list', { name: 'Legend' })).toContainText(/Single-family \([\d,]+\)/)
    await expect(await chooseParcel(page)).toContainText('Land use')
    await confirm(page)
  })

  await test.step('choose which sales count, and review a flagged one', async () => {
    await go(page, 'Sales')
    await page.getByRole('combobox', { name: 'Meaning of Family' }).selectOption('Invalid')
    await checkSales(page)
    await page.getByRole('combobox', { name: 'Outcome' }).selectOption('Flagged by the sales check')
    await page
      .getByRole('region', { name: 'Sales' })
      .getByRole('button', { name: 'Keep', exact: true })
      .first()
      .click()
    await expect(page.getByText(/Out of date/)).toBeVisible()
    await checkSales(page)
    await confirm(page)
  })

  await test.step('compare the existing values with sales', async () => {
    await go(page, 'Evaluate')
    const table = page.getByRole('table', { name: 'Existing values against prices' })
    await expect(table.getByRole('rowheader', { name: /Single-family/ })).toBeVisible()
    await confirm(page)
  })

  const runs = page.getByRole('table', { name: 'Runs' })
  const run = (name: string) => runs.getByRole('row').filter({ hasText: name })
  const start = async (name: string) => {
    await page.getByLabel('Name (optional)').fill(name)
    await page.getByRole('button', { name: 'Run models' }).click()
    await expect(run(name).getByRole('progressbar')).toBeVisible()
  }

  await test.step('cancel a run within 15 seconds', async () => {
    await go(page, 'Variables')
    await confirm(page)
    await go(page, 'Models')
    await start('Cancelled')
    // Well into its work, not just waiting.
    await expect(run('Cancelled')).toContainText(/\d:\d\d/)
    await page.waitForTimeout(5000)
    await run('Cancelled').getByRole('button', { name: 'Cancel' }).click()
    await expect(run('Cancelled').getByRole('cell', { name: 'Cancelled', exact: true })).toBeVisible({
      timeout: CANCEL_MS,
    })
    // The project is as it was, and can run again.
    await expect(steps(page).getByRole('img', { name: 'Confirmed' })).toHaveCount(5)
  })

  await test.step('run the models, leaving the page meanwhile', async () => {
    await start('Finished')
    await go(page, 'Data')
    await go(page, 'Models')
    await expect(run('Finished').getByRole('progressbar')).toBeVisible()
    await expect(run('Finished').getByRole('link')).toBeVisible({ timeout: RUN_MS })
    await confirm(page)
  })

  const figures = /How the models did on Single-family/
  await test.step("see each model's figures, and the values on a map", async () => {
    await run('Finished').getByRole('link').click()
    const table = page.getByRole('table', { name: figures })
    for (const model of ['LightGBM', 'MRA', 'Multi-MRA', 'Ensemble', 'Existing values']) {
      await expect(table.getByRole('rowheader', { name: new RegExp(`^${model}`) })).toBeVisible()
    }
    await expect(page.getByRole('list', { name: 'Legend' })).toContainText(/\$[\d,]+ or more/)
    await expect(await chooseParcel(page)).toContainText(/Existing value\$[\d,]+/)
    const downloading = page.waitForEvent('download')
    await page.getByRole('link', { name: 'CSV' }).click()
    expect((await downloading).suggestedFilename()).toMatch(/^values-.+\.csv$/)
    await confirm(page)
    await expect(steps(page).getByRole('img', { name: 'Confirmed' })).toHaveCount(STEPS.length)
  })
  const results = page.url()

  const sam = await signIn(browser, 'sam@example.com', info.outputPath('sam.har'))
  await test.step('a colleague sees all of it, and can change none of it', async () => {
    await sam.page.goto(results)
    await expect(sam.page.getByRole('table', { name: figures })).toBeVisible()
    for (const step of STEPS) {
      await go(sam.page, step)
      await expect(sam.page.getByText(/you can look but not change it/)).toBeVisible()
      await expect(sam.page.getByRole('button', { name: 'Confirm', exact: true })).toHaveCount(0)
    }
    // Nor by going around the page.
    const change = { projectId, settingsVersion: 1 }
    expect(await mutate(sam.page, 'projects.confirm', { ...change, step: 'data' })).toBe(403)
    expect(await mutate(sam.page, 'runs.start', { ...change, name: null })).toBe(403)
    expect(await mutate(sam.page, 'sales.startCheck', { projectId })).toBe(403)
  })

  await test.step('and works on a copy', async () => {
    await sam.page.getByText('Duplicate', { exact: true }).click()
    await sam.page.getByRole('textbox', { name: 'Name', exact: true }).fill("Sam's county")
    await sam.page.getByRole('button', { name: 'Make a copy' }).click()
    await expect(steps(sam.page).getByText("Sam's county")).toBeVisible()
    await confirm(sam.page)
    await go(sam.page, 'Model groups')
    await expect(sam.page.getByRole('list', { name: 'Legend' })).toContainText(/Single-family \([\d,]+\)/)
    await go(sam.page, 'Models')
    await expect(sam.page.getByText('There are no runs yet.')).toBeVisible()
    await page.reload()
    await expect(steps(page).getByRole('img', { name: 'Confirmed' })).toHaveCount(STEPS.length)
  })

  await test.step('no token reached either browser', async () => {
    const tokens = await savedTokens()
    expect(tokens).toHaveLength(2)
    const secrets = tokens.flatMap(({ accessToken, refreshToken }) => [accessToken, refreshToken!])
    for (const secret of secrets) expect(secret.length).toBeGreaterThan(20)
    const exchanges = [...(await alex.finish()), ...(await sam.finish())]
    // The log has the answers in it, or finding nothing would mean nothing.
    const api = exchanges.filter(({ url }) => url.pathname.startsWith('/api/trpc/'))
    expect(api.some(({ body }) => body.includes('Demo county'))).toBe(true)

    const JWT = /eyJ[\w-]{10,}\.eyJ[\w-]{10,}\./
    const leaking = exchanges.filter(
      ({ text }) => JWT.test(text) || secrets.some((secret) => text.includes(secret)),
    )
    expect(leaking.map(({ url }) => url.origin + url.pathname)).toEqual([])
    const hosts = new Set(exchanges.map(({ url }) => url.origin))
    hosts.delete('null')
    expect([...hosts].sort()).toEqual([IDP, APP, BASEMAP].sort())
  })
})
