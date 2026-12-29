/** Adding, reading and cancelling jobs. */
import { randomUUID } from 'node:crypto'
import {
  jobStates,
  runnableSettings,
  type JobKind,
  type JobState,
  type Step,
} from '@model-runner/contracts'
import { and, desc, eq, sql } from 'drizzle-orm'
import type { Database } from '../db/index.ts'
import { datasets, jobs, projects, runs, salesChecks, users } from '../db/schema.ts'
import type { LogAttributes, Logger } from '../logging/logger.ts'
import { currentTrace, traceparentOf } from '../logging/trace.ts'
import { decisionsOf } from '../projects/store.ts'
import { salesCheckInputs } from './inputs.ts'
import { cancel, defer, giveUp, isActive, isLost, state, type Transaction } from './queue.ts'

export { runInputs, salesCheckInputs } from './inputs.ts'

export type NewJob = { userId: string } & (
  | { kind: 'import_dataset'; datasetId: string }
  | { kind: 'check_sales'; projectId: string }
  | { kind: 'run_models'; projectId: string; name?: string | undefined }
)

export interface Job {
  id: string
  kind: JobKind
  state: JobState
  datasetId: string | null
  projectId: string | null
  salesCheckId: string | null
  runId: string | null
  progress: { stage: string; message: string; fraction: number | null } | null
  error: string | null
  createdAt: Date
  startedAt: Date | null
  finishedAt: Date | null
}

export type Refusal = 'not_found' | 'already_active' | 'not_ready'

/** The message is for the user. */
export class JobRefused extends Error {
  readonly reason: Refusal

  constructor(reason: Refusal, message: string) {
    super(message)
    this.name = 'JobRefused'
    this.reason = reason
  }
}

export const LOST_WORKER = 'The worker stopped before this finished. You can start it again.'
const CANCELLED_IMPORT = 'The import was cancelled.'

/** The steps that must be confirmed before models are run. Evaluate can be skipped. */
const RUN_NEEDS: Step[] = ['data', 'groups', 'sales', 'variables']

interface Services {
  db: Database
  logger: Logger
}

/**
 * Saves what a job needs and queues it, all or nothing. It doesn't check who's
 * asking: the caller does.
 */
export async function addJob({ db, logger }: Services, job: NewJob): Promise<string> {
  await failLostJobs({ db, logger })
  const id = randomUUID()
  const subject = await db.transaction(async (tx) => {
    const found =
      job.kind === 'import_dataset' ? await newImport(tx, job) : await newProjectJob(tx, job)
    const queueJobId = await defer(tx, {
      id,
      kind: job.kind,
      lock: `${job.kind}:${found.projectId ?? found.datasetId}`,
    })
    const span = currentTrace()
    await tx.insert(jobs).values({
      id,
      kind: job.kind,
      queueJobId,
      queuedById: job.userId,
      traceparent: span ? traceparentOf(span) : null,
      ...found,
    })
    return found
  })
  logger.log(
    'info',
    'Job queued',
    { ...jobAttributes({ id, kind: job.kind, runId: null, projectId: null, ...subject }) },
    'model_runner.job.queued',
  )
  return id
}

interface Subject {
  datasetId: string
  projectId?: string
  salesCheckId?: string
  runId?: string
}

async function newImport(
  tx: Transaction,
  job: Extract<NewJob, { kind: 'import_dataset' }>,
): Promise<Subject> {
  // The lock makes a second request wait here, and then see the first one's job.
  const [dataset] = await tx
    .select()
    .from(datasets)
    .where(eq(datasets.id, job.datasetId))
    .for('update')
  if (!dataset) throw new JobRefused('not_found', "This dataset doesn't exist.")
  if (dataset.status === 'ready') {
    throw new JobRefused('not_ready', 'This dataset is imported already.')
  }
  await refuseSecond(tx, job.kind, sql`${jobs.datasetId} = ${job.datasetId}`)
  await tx
    .update(datasets)
    .set({ status: 'importing', error: null })
    .where(eq(datasets.id, job.datasetId))
  return { datasetId: job.datasetId }
}

async function newProjectJob(
  tx: Transaction,
  job: Exclude<NewJob, { kind: 'import_dataset' }>,
): Promise<Subject> {
  const [found] = await tx
    .select({ project: projects, dataset: datasets.status })
    .from(projects)
    .innerJoin(datasets, eq(datasets.id, projects.datasetId))
    .where(eq(projects.id, job.projectId))
    .for('update', { of: projects })
  if (!found) throw new JobRefused('not_found', "This project doesn't exist.")
  const { project } = found
  if (found.dataset !== 'ready') {
    throw new JobRefused('not_ready', "The project's dataset isn't imported yet.")
  }
  await refuseSecond(tx, job.kind, sql`${jobs.projectId} = ${project.id}`)

  const parsed = runnableSettings.safeParse(project.settings)
  if (!parsed.success) {
    throw new JobRefused('not_ready', 'Add at least one model group first.')
  }
  const settings = parsed.data
  const decisions = await decisionsOf(tx, project.id)
  const inputsHash = salesCheckInputs(settings, decisions)
  const subject = { datasetId: project.datasetId, projectId: project.id }
  const frozen = { projectId: project.id, settings, saleDecisions: decisions }

  if (job.kind === 'check_sales') {
    const salesCheckId = randomUUID()
    const folder = `sales-checks/${salesCheckId}`
    await tx.insert(salesChecks).values({ id: salesCheckId, ...frozen, inputsHash, folder })
    return { ...subject, salesCheckId }
  }

  if (RUN_NEEDS.some((step) => !project.acceptedSteps.includes(step))) {
    throw new JobRefused('not_ready', 'Confirm the Data, Model groups, Sales and Variables steps.')
  }
  const last = await lastSalesCheck(tx, project.id)
  if (last?.inputsHash !== inputsHash) {
    throw new JobRefused('not_ready', 'The sales check is out of date. Check sales again first.')
  }
  const runId = randomUUID()
  await tx.insert(runs).values({
    id: runId,
    name: job.name ?? null,
    startedById: job.userId,
    ...frozen,
    folder: `runs/${runId}`,
  })
  return { ...subject, runId }
}

async function refuseSecond(tx: Transaction, kind: JobKind, of: ReturnType<typeof sql>) {
  const { rows } = await tx.execute(sql`
    select from ${jobs} join procrastinate_jobs q on q.id = ${jobs.queueJobId}
    where ${jobs.kind} = ${kind} and ${of} and ${isActive(sql`q`)}
    limit 1`)
  if (rows.length > 0) throw new JobRefused('already_active', 'This is already queued or running.')
}

/** The last one that finished. A failed or cancelled check has no result to use. */
export async function lastSalesCheck(db: Database | Transaction, projectId: string) {
  const [last] = await db
    .select({
      id: salesChecks.id,
      inputsHash: salesChecks.inputsHash,
      folder: salesChecks.folder,
      result: salesChecks.result,
      createdAt: salesChecks.createdAt,
    })
    .from(salesChecks)
    .innerJoin(jobs, eq(jobs.salesCheckId, salesChecks.id))
    .innerJoin(sql`procrastinate_jobs q`, sql`q.id = ${jobs.queueJobId}`)
    .where(and(eq(salesChecks.projectId, projectId), sql`q.status = 'succeeded'`))
    .orderBy(desc(salesChecks.createdAt))
    .limit(1)
  return last
}

/** A run whose results can be used, or undefined. */
export async function finishedRun(db: Database, id: string) {
  const [run] = await db
    .select({
      id: runs.id,
      projectId: runs.projectId,
      name: runs.name,
      startedBy: users.name,
      settings: runs.settings,
      saleDecisions: runs.saleDecisions,
      folder: runs.folder,
      toolVersions: runs.toolVersions,
      result: runs.result,
      createdAt: runs.createdAt,
      datasetFolder: datasets.folder,
    })
    .from(runs)
    .innerJoin(users, eq(users.id, runs.startedById))
    .innerJoin(jobs, eq(jobs.runId, runs.id))
    .innerJoin(datasets, eq(datasets.id, jobs.datasetId))
    .innerJoin(sql`procrastinate_jobs q`, sql`q.id = ${jobs.queueJobId}`)
    .where(and(eq(runs.id, id), sql`q.status = 'succeeded'`))
  return run
}

const columns = {
  id: jobs.id,
  kind: jobs.kind,
  state: state(sql`q`),
  datasetId: jobs.datasetId,
  projectId: jobs.projectId,
  salesCheckId: jobs.salesCheckId,
  runId: jobs.runId,
  stage: jobs.progressStage,
  message: jobs.progressMessage,
  fraction: jobs.progressFraction,
  error: jobs.error,
  createdAt: jobs.createdAt,
  startedAt: jobs.startedAt,
  finishedAt: jobs.finishedAt,
}

type Row = Omit<Job, 'progress'> & {
  stage: string | null
  message: string | null
  fraction: number | null
}
function withProgress<T extends Row>({ stage, message, fraction, ...job }: T) {
  return { ...job, progress: stage === null ? null : { stage, message: message ?? '', fraction } }
}

async function find(db: Database, id: string): Promise<Job | undefined> {
  const [row] = await db
    .select(columns)
    .from(jobs)
    .innerJoin(sql`procrastinate_jobs q`, sql`q.id = ${jobs.queueJobId}`)
    .where(eq(jobs.id, id))
  return row && withProgress(row)
}

/** A project's runs with their jobs as they are now, the newest first. */
export async function listRuns(services: Services, projectId: string) {
  const read = () =>
    services.db
      .select({
        ...columns,
        runId: runs.id,
        name: runs.name,
        startedBy: users.name,
        settings: runs.settings,
        saleDecisions: runs.saleDecisions,
      })
      .from(runs)
      .innerJoin(users, eq(users.id, runs.startedById))
      .innerJoin(jobs, eq(jobs.runId, runs.id))
      .innerJoin(sql`procrastinate_jobs q`, sql`q.id = ${jobs.queueJobId}`)
      .where(eq(runs.projectId, projectId))
      .orderBy(desc(runs.createdAt))
  let rows = await read()
  const isActive = rows.some((row) => !isFinished(row.state))
  if (isActive && (await failLostJobs(services)).length > 0) rows = await read()
  return rows.map(withProgress)
}

/** The last one of a kind that was added for a project, as it is now. */
export async function lastJob(
  services: Services,
  { kind, projectId }: { kind: JobKind; projectId: string },
): Promise<Job | undefined> {
  const [last] = await services.db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.kind, kind), eq(jobs.projectId, projectId)))
    .orderBy(desc(jobs.createdAt))
    .limit(1)
  return last && getJob(services, last.id)
}

export const isFinished = (state: JobState): boolean =>
  jobStates.indexOf(state) >= jobStates.indexOf('succeeded')

/** A job as it is now. Reading an active one notices when its worker is gone. */
export async function getJob(services: Services, id: string): Promise<Job | undefined> {
  const job = await find(services.db, id)
  if (!job || isFinished(job.state)) return job
  const lost = await failLostJobs(services)
  return lost.includes(id) ? find(services.db, id) : job
}

/** Cancels a job that's waiting at once, and a running one within seconds. */
export async function cancelJob({ db, logger }: Services, id: string): Promise<void> {
  const cancelled = await db.transaction(async (tx) => {
    const [job] = await tx.select().from(jobs).where(eq(jobs.id, id)).for('update')
    if (!job) throw new JobRefused('not_found', "This job doesn't exist.")
    const outcome = await cancel(tx, job.queueJobId)
    // The worker finishes a running one's row.
    if (!outcome?.ended) return undefined
    await finish(tx, job, job.kind === 'import_dataset' ? CANCELLED_IMPORT : null)
    return job
  })
  if (cancelled) {
    logger.log('info', 'Job cancelled', jobAttributes(cancelled), 'model_runner.job.cancelled')
  }
}

type JobRow = typeof jobs.$inferSelect

async function finish(tx: Transaction, job: JobRow, error: string | null): Promise<void> {
  await tx.update(jobs).set({ error, finishedAt: sql`now()` }).where(eq(jobs.id, job.id))
  if (job.kind === 'import_dataset') {
    await tx
      .update(datasets)
      .set({ status: 'failed', error })
      .where(eq(datasets.id, job.datasetId!))
  }
}

/**
 * Fails the jobs of workers that stopped reporting in, and returns their IDs. The
 * workers do the same (tasks.py), but there may be none left.
 */
export async function failLostJobs({ db, logger }: Services): Promise<string[]> {
  const lost = await db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ id: string; aborting: boolean }>(sql`
      select ${jobs.id} as id, q.abort_requested as aborting
      from procrastinate_jobs q join ${jobs} on ${jobs.queueJobId} = q.id
      where ${isLost(sql`q`)}
      for update of q skip locked`)
    const found: JobRow[] = []
    for (const { id, aborting } of rows) {
      const [job] = await tx.select().from(jobs).where(eq(jobs.id, id))
      await giveUp(tx, job!.queueJobId, aborting ? 'aborted' : 'failed')
      await finish(tx, job!, LOST_WORKER)
      found.push(job!)
    }
    return found
  })
  for (const job of lost) {
    logger.log('error', "Lost a job's worker", jobAttributes(job), 'model_runner.job.lost')
  }
  return lost.map(({ id }) => id)
}

function jobAttributes(
  job: Pick<JobRow, 'id' | 'kind' | 'datasetId' | 'projectId' | 'runId'>,
): LogAttributes {
  return {
    'model_runner.job.id': job.id,
    'model_runner.job.kind': job.kind,
    ...(job.datasetId && { 'model_runner.dataset.id': job.datasetId }),
    ...(job.projectId && { 'model_runner.project.id': job.projectId }),
    ...(job.runId && { 'model_runner.run.id': job.runId }),
  }
}
