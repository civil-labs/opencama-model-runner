/**
 * Measures the spec's speed target: 10,000 parcels with detailed outlines, and six
 * tiles asked for at once with a group preview. 95% of previews have to take under
 * 200 ms, and 95% of tiles under 300 ms.
 *
 *   pnpm perf:tiles
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { TILES_TO_ZOOM, type ModelGroup, type ProjectSettings } from '@model-runner/contracts'
import { datasetSummary } from '../datasets/summary.ts'
import { newSettings } from '../projects/settings.ts'
import { installSpatial, makeCounty } from '../test/county.ts'
import { Properties } from './index.ts'
import type { Tile } from './tiles.ts'

const PARCELS = 10_000
const OUTLINE_POINTS = 41
const AT_ONCE = 6
const LIMIT_MS = { tiles: 300, previews: 200 }

/** The tiles that cover the middle of the county at each zoom, as a map would ask for them. */
function views([west, south, east, north]: [number, number, number, number]): Tile[][] {
  const zooms = Array.from({ length: TILES_TO_ZOOM - 8 }, (_, i) => i + 9)
  return zooms.flatMap((z) => {
    const across = 2 ** z
    const column = (longitude: number) => Math.floor(((longitude + 180) / 360) * across)
    const row = (latitude: number) => {
      const angle = (latitude * Math.PI) / 180
      return Math.floor(((1 - Math.asinh(Math.tan(angle)) / Math.PI) / 2) * across)
    }
    // Several places at each zoom, so the results aren't about one of them.
    return [0.25, 0.5, 0.75].map((part) => {
      const x = column(west + (east - west) * part) - 1
      const y = row(south + (north - south) * part)
      return Array.from({ length: AT_ONCE }, (_, i) => ({ z, x: x + (i % 3), y: y + Math.floor(i / 3) }))
    })
  })
}

async function timed(work: () => Promise<unknown>): Promise<number> {
  const started = performance.now()
  await work()
  return performance.now() - started
}

const folder = await mkdtemp(join(tmpdir(), 'model-runner-perf-'))
try {
  await Promise.all([makeCounty(folder, PARCELS, OUTLINE_POINTS), installSpatial()])
  const written = await readFile(join(folder, 'prepared', 'dataset.json'), 'utf8')
  const summary = datasetSummary.parse(JSON.parse(written))
  const properties = new Properties({
    volume: dirname(folder),
    extensions: process.env.DUCKDB_EXTENSIONS,
  })
  const dataset = { folder: basename(folder), summary }
  const bounds = (await properties.bounds(dataset))!

  const group = (id: string, conditions: ModelGroup['conditions']) =>
    ({ id, match: 'all', conditions }) as ModelGroup
  const settings: ProjectSettings = {
    ...newSettings({ legalAsOf: new Date(summary.legal_as_of), summary }, 'America/New_York'),
    groups: [
      group('old', [
        { field: 'land_use', op: 'is_one_of', values: ['Single family residential'] },
        { field: 'bldg_year_built', op: 'at_most', value: 1960 },
      ]),
      group('houses', [{ field: 'land_use', op: 'is_one_of', values: ['Single family residential'] }]),
      group('large', [{ field: 'land_area_sq_m', op: 'at_least', value: 20_000 }]),
      group('rest', [{ field: 'land_use', op: 'is_not_one_of', values: ['Retail'] }]),
    ],
  }

  const tiles: number[] = []
  const previews: number[] = []
  let bytes = 0
  for (let round = 0; round < 5; round += 1) {
    for (const view of views(bounds)) {
      const drawn = view.map((tile) =>
        timed(async () => void (bytes += (await properties.tile(dataset.folder, tile)).length)),
      )
      const previewed = timed(() => properties.preview(dataset, settings, {}))
      tiles.push(...(await Promise.all(drawn)))
      previews.push(await previewed)
    }
  }

  let missed = false
  const report = (name: keyof typeof LIMIT_MS, times: number[]) => {
    times.sort((a, b) => a - b)
    const at = (part: number) => Math.round(times[Math.ceil(times.length * part) - 1]!)
    const met = at(0.95) < LIMIT_MS[name]
    missed ||= !met
    console.log(
      `${name}: ${times.length} measured, median ${at(0.5)} ms, 95% under ${at(0.95)} ms, ` +
        `slowest ${at(1)} ms. The target is ${LIMIT_MS[name]} ms: ${met ? 'met' : 'MISSED'}`,
    )
  }
  console.log(`${PARCELS} parcels with ${OUTLINE_POINTS} points each, ${AT_ONCE} tiles at once`)
  report('tiles', tiles)
  report('previews', previews)
  console.log(`An average tile is ${Math.round(bytes / tiles.length / 1024)} kB`)
  process.exitCode = missed ? 1 : 0
} finally {
  await rm(folder, { recursive: true })
}
