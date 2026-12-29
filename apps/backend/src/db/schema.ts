/**
 * Every table in the app's database, except the job queue's: a migration adds
 * those from Procrastinate's own SQL. After a change here, run
 * `pnpm --filter @model-runner/backend db:generate`.
 */
import { jobKinds, steps, type ProjectSettings, type Step } from '@model-runner/contracts'
import { sql, type SQL } from 'drizzle-orm'
import {
  bigint,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'

const id = () => uuid().primaryKey().defaultRandom()
const at = () => timestamp({ withTimezone: true })
const createdAt = () => at().notNull().defaultNow()

/** `column in ('a', 'b')`, written out, since a constraint can't have parameters. */
function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(', '))})`
}

export const userStatuses = ['active', 'disabled'] as const

export const users = pgTable(
  'users',
  {
    // Everything else refers to this ID. The issuer and subject only find the
    // user at sign-in, so they can change.
    id: id(),
    issuer: text().notNull(),
    subject: text().notNull(),
    status: text({ enum: userStatuses }).notNull().default('active'),
    name: text(),
    email: text(),
    createdAt: createdAt(),
    lastSignInAt: at(),
  },
  (t) => [
    unique('users_issuer_subject').on(t.issuer, t.subject),
    check('users_status', oneOf(t.status, userStatuses)),
  ],
)

export const sessions = pgTable(
  'sessions',
  {
    // SHA-256 of the ID in the cookie, so the table alone can't be used to sign in.
    idHash: text().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    encryptedTokens: text().notNull(),
    accessTokenExpiresAt: at().notNull(),
    expiresAt: at().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.userId), index().on(t.expiresAt)],
)

export const datasetStatuses = ['downloading', 'importing', 'ready', 'failed'] as const

export const datasets = pgTable(
  'datasets',
  {
    id: id(),
    civilOsDatasetId: uuid().notNull().unique('datasets_civil_os_dataset_id'),
    legalAsOf: at().notNull(),
    salesSince: date().notNull(),
    schemaVersion: text(),
    status: text({ enum: datasetStatuses }).notNull().default('downloading'),
    error: text(),
    // A folder on the volume, relative to its root.
    folder: text().notNull(),
    // What the worker found (src/datasets/summary.ts reads it).
    summary: jsonb().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    readyAt: at(),
  },
  (t) => [
    check('datasets_status', oneOf(t.status, datasetStatuses)),
    check('datasets_ready', sql`${t.status} <> 'ready' or ${t.summary} is not null`),
  ],
)

export const projects = pgTable(
  'projects',
  {
    id: id(),
    name: text().notNull(),
    ownerId: uuid()
      .notNull()
      .references(() => users.id),
    datasetId: uuid()
      .notNull()
      .references(() => datasets.id),
    settings: jsonb().$type<ProjectSettings>().notNull(),
    // Goes up with every save. A save that started from an older one is refused.
    settingsVersion: integer().notNull().default(1),
    acceptedSteps: text().array().$type<Step[]>().notNull().default([]),
    duplicatedFromId: uuid().references((): AnyPgColumn => projects.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: createdAt(),
  },
  (t) => [
    index().on(t.ownerId),
    index().on(t.datasetId),
    check('projects_name', sql`length(trim(${t.name})) between 1 and 120`),
    check(
      'projects_accepted_steps',
      sql`${t.acceptedSteps} <@ array[${sql.raw(steps.map((s) => `'${s}'`).join(', '))}]`,
    ),
  ],
)

export const saleChoices = ['keep', 'exclude'] as const
export type SaleDecisions = Record<string, (typeof saleChoices)[number]>

export const saleDecisions = pgTable(
  'sale_decisions',
  {
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // The sale's ID in civil-os.
    saleId: uuid().notNull(),
    choice: text({ enum: saleChoices }).notNull(),
    note: text(),
    updatedAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.saleId] }),
    check('sale_decisions_choice', oneOf(t.choice, saleChoices)),
  ],
)

/** What a job works from, copied when it's queued, so later edits don't reach it. */
const frozen = () => ({
  settings: jsonb().$type<ProjectSettings>().notNull(),
  saleDecisions: jsonb().$type<SaleDecisions>().notNull(),
})

export const salesChecks = pgTable(
  'sales_checks',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    ...frozen(),
    // Of everything a check depends on. When the project's differs, it's out of date.
    inputsHash: text().notNull(),
    folder: text().notNull(),
    // The funnel, time indexes and the existing values' ratio studies.
    result: jsonb().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.projectId, t.createdAt)],
)

export const runs = pgTable(
  'runs',
  {
    id: id(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text(),
    startedById: uuid()
      .notNull()
      .references(() => users.id),
    ...frozen(),
    folder: text().notNull(),
    toolVersions: jsonb().$type<Record<string, string>>(),
    // The final model of each group, and how many parcels got a value.
    result: jsonb().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.projectId, t.createdAt)],
)

export const salesSets = ['holdout'] as const

export const runMetrics = pgTable(
  'run_metrics',
  {
    runId: uuid()
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    modelGroup: text().notNull(),
    // A model, "ensemble", or "existing" for the office's values.
    model: text().notNull(),
    salesSet: text({ enum: salesSets }).notNull(),
    sales: integer().notNull(),
    median: doublePrecision(),
    medianLow: doublePrecision(),
    medianHigh: doublePrecision(),
    cod: doublePrecision(),
    codLow: doublePrecision(),
    codHigh: doublePrecision(),
    prd: doublePrecision(),
    prdLow: doublePrecision(),
    prdHigh: doublePrecision(),
    prb: doublePrecision(),
    prbLow: doublePrecision(),
    prbHigh: doublePrecision(),
  },
  (t) => [
    primaryKey({ columns: [t.runId, t.modelGroup, t.model, t.salesSet] }),
    check('run_metrics_sales_set', oneOf(t.salesSet, salesSets)),
  ],
)

export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    kind: text({ enum: jobKinds }).notNull(),
    // The job's ID in Procrastinate, which holds its state. It's never copied here.
    queueJobId: bigint({ mode: 'number' }).notNull().unique('jobs_queue_job_id'),
    datasetId: uuid().references(() => datasets.id, { onDelete: 'cascade' }),
    projectId: uuid().references(() => projects.id, { onDelete: 'cascade' }),
    salesCheckId: uuid().references(() => salesChecks.id, { onDelete: 'cascade' }),
    runId: uuid().references(() => runs.id, { onDelete: 'cascade' }),
    queuedById: uuid()
      .notNull()
      .references(() => users.id),
    // The W3C trace of the request that queued it. The worker logs under it.
    traceparent: text(),
    progressStage: text(),
    progressMessage: text(),
    progressFraction: doublePrecision(),
    // For the user. The traceback is in the job's log file.
    error: text(),
    createdAt: createdAt(),
    startedAt: at(),
    finishedAt: at(),
  },
  (t) => [
    index().on(t.projectId, t.createdAt),
    index().on(t.datasetId),
    index().on(t.salesCheckId),
    index().on(t.runId),
    check('jobs_kind', oneOf(t.kind, jobKinds)),
    check(
      'jobs_subject',
      sql`case ${t.kind}
        when 'import_dataset' then ${t.datasetId} is not null and num_nonnulls(${t.salesCheckId}, ${t.runId}) = 0
        when 'check_sales' then ${t.projectId} is not null and ${t.salesCheckId} is not null and ${t.runId} is null
        when 'run_models' then ${t.projectId} is not null and ${t.runId} is not null and ${t.salesCheckId} is null
      end`,
    ),
    check('jobs_progress', sql`${t.progressFraction} between 0 and 1`),
  ],
)
