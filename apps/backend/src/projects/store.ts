/** Changing a project's row. */
import type { ProjectSettings, Step } from '@model-runner/contracts'
import { TRPCError } from '@trpc/server'
import { and, eq, sql } from 'drizzle-orm'
import { tables, type Database } from '../db/index.ts'
import type { SaleDecisions } from '../db/schema.ts'

const { projects, saleDecisions } = tables
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

/** What a change returns: enough to make the next one. */
export const projectState = {
  settings: projects.settings,
  settingsVersion: projects.settingsVersion,
  acceptedSteps: projects.acceptedSteps,
}

/**
 * Every change raises the version, so of two that started from the same one, only
 * the first is saved.
 */
export async function changeProject(
  db: Database | Transaction,
  id: string,
  from: number,
  changes: { settings?: ProjectSettings; acceptedSteps?: Step[] },
) {
  const [saved] = await db
    .update(projects)
    .set({
      ...changes,
      settingsVersion: sql`${projects.settingsVersion} + 1`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(projects.id, id), eq(projects.settingsVersion, from)))
    .returning(projectState)
  if (!saved) throw changedElsewhere()
  return saved
}

export const changedElsewhere = () =>
  new TRPCError({
    code: 'CONFLICT',
    message: 'This project was changed somewhere else, such as in another tab. Reload the page.',
  })

export async function decisionsOf(
  db: Database | Transaction,
  projectId: string,
): Promise<SaleDecisions> {
  const rows = await db.select().from(saleDecisions).where(eq(saleDecisions.projectId, projectId))
  return Object.fromEntries(rows.map(({ saleId, choice }) => [saleId, choice]))
}
