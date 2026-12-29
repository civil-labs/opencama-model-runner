import { randomUUID } from 'node:crypto'
import type { AnyRouter, TRPCError } from '@trpc/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { CivilOs } from '../civil-os/client.ts'
import { tables } from '../db/index.ts'
import { testApp } from '../test/app.ts'
import { testDatabase, type TestDatabase } from '../test/database.ts'
import { projectOwner, signedIn, t } from './procedures.ts'
import { appRouter } from './router.ts'

/** Changes that anyone signed in may make. Adding one here is a decision, so say why. */
const FOR_EVERYONE: Record<string, string> = {
  'datasets.request': 'civil-os applies its own policy to it',
  'datasets.import': 'a dataset is shared by every project that uses it',
  'projects.create': 'the new project is their own',
  'projects.duplicate': 'the copy is their own, and the original is only read',
}

interface Definition {
  type: string
  meta?: { access?: string }
  inputs: z.ZodType[]
}

/** The changes that nothing restricts and nobody has allowed for everyone. */
function unguarded(router: AnyRouter, allowed: Record<string, string>): string[] {
  const procedures = router._def.procedures as Record<string, { _def: Definition }>
  return Object.entries(procedures)
    .filter(([name, { _def }]) => {
      if (_def.type !== 'mutation' || _def.meta?.access === 'owner') return false
      return !(name in allowed) || touchesProject(_def)
    })
    .map(([name]) => name)
}

const touchesProject = ({ inputs }: Definition) =>
  inputs.some((input) => JSON.stringify(z.toJSONSchema(input, { unrepresentable: 'any' })).includes('"projectId"'))

it('every change is for owners, or listed as for everyone', () => {
  expect(unguarded(appRouter, FOR_EVERYONE)).toEqual([])
})

it('notices one that forgot', () => {
  const input = z.object({ projectId: z.uuid() })
  const router = t.router({
    rename: signedIn.input(input).mutation(() => null),
    fine: projectOwner.mutation(() => null),
    listed: signedIn.mutation(() => null),
    listedByMistake: signedIn.input(input).mutation(() => null),
    read: signedIn.input(input).query(() => null),
  })
  expect(unguarded(router, { listed: '', listedByMistake: '' })).toEqual(['rename', 'listedByMistake'])
})

describe("changing a project", () => {
  let database: TestDatabase
  beforeAll(async () => {
    database = await testDatabase()
  })
  afterAll(() => database.close())

  it('works for its owner alone', async () => {
    const { db } = database
    const [owner, other] = await db
      .insert(tables.users)
      .values([
        { issuer: 'i', subject: 'owner' },
        { issuer: 'i', subject: 'other' },
      ])
      .returning()
    const [dataset] = await db
      .insert(tables.datasets)
      .values({
        civilOsDatasetId: randomUUID(),
        legalAsOf: new Date(),
        salesSince: '2021-01-01',
        folder: 'd',
      })
      .returning()
    const [project] = await db
      .insert(tables.projects)
      .values({ name: 'P', ownerId: owner!.id, datasetId: dataset!.id, settings: {} as never })
      .returning()
    const router = t.router({ rename: projectOwner.mutation(({ ctx }) => ctx.project.name) })
    const { services } = testApp(database)
    const as = (user: typeof owner) =>
      router.createCaller({
        ...services,
        civilOs: {} as CivilOs,
        session: user && { idHash: 'h', user: { id: user.id, name: null, email: null } },
      })
    const input = { projectId: project!.id }
    expect(await as(owner).rename(input)).toBe('P')
    const code = (error: unknown) => (error as TRPCError).code
    expect(await as(other).rename(input).catch(code)).toBe('FORBIDDEN')
    expect(await as(undefined).rename(input).catch(code)).toBe('UNAUTHORIZED')
    expect(await as(owner).rename({ projectId: randomUUID() }).catch(code)).toBe('NOT_FOUND')
  })
})
