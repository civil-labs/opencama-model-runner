/** Which of a project's sales count, and why. */
import { UNASSIGNED, type SaleStatus } from '@model-runner/contracts'
import { z } from 'zod'
import { ofProject, t } from './procedures.ts'

type Counts = Partial<Record<SaleStatus, number>>

export const salesRouter = t.router({
  /**
   * How many sales each group has with each status, by the settings as they're saved.
   * The version is there so that a page asks again after each save.
   */
  counts: ofProject
    .input(z.object({ settingsVersion: z.int() }))
    .query(async ({ ctx: { properties, dataset, settings, decisions } }) => {
      const rows = await properties.salesByStatus(dataset, settings, decisions, null)
      const countsAt = (place: number): Counts =>
        Object.fromEntries(rows.filter((r) => r.place === place).map((r) => [r.status, r.sales]))
      return {
        groups: settings.groups.map(({ id, name }, place) => ({
          id,
          name,
          counts: countsAt(place),
        })),
        noGroup: countsAt(UNASSIGNED),
      }
    }),
})
