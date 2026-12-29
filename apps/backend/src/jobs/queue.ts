/**
 * Every use of Procrastinate's tables and SQL functions. An upgrade that renames
 * one changes only this file.
 *
 * Procrastinate gets our job's ID and nothing else, because it logs what it's given.
 */
import type { JobKind, JobState } from '@model-runner/contracts'
import { sql, type SQL } from 'drizzle-orm'
import type { Database } from '../db/index.ts'

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]
type Executor = Database | Transaction

/** The worker listens to the same one (apps/worker/src/model_runner_worker/tasks.py). */
export const QUEUE = 'model-runner'
/** Workers report in every 10 seconds. */
export const LOST_AFTER_SECONDS = 60

/** Jobs with the same `lock` never run at the same time. */
export async function defer(
  tx: Transaction,
  job: { id: string; kind: JobKind; lock: string },
): Promise<number> {
  const args = JSON.stringify({ job_id: job.id })
  const { rows } = await tx.execute<{ id: string }>(sql`
    select (procrastinate_defer_jobs_v2(array[
      row(${QUEUE}, ${job.kind}, 0, ${job.lock}, null, ${args}::jsonb, null, 'ordered')
        ::procrastinate_job_to_defer_v2
    ]))[1] as id`)
  return Number(rows[0]!.id)
}

/**
 * Ends a job that's waiting, or asks the worker to stop one that's running.
 * `ended` is false for a running one, and null if it had finished already.
 */
export async function cancel(db: Executor, queueJobId: number): Promise<{ ended: boolean } | null> {
  const { rows } = await db.execute<{ id: string | null }>(
    sql`select procrastinate_cancel_job_v1(${queueJobId}, true, false) as id`,
  )
  if (rows[0]!.id === null) return null
  const now = await db.execute<{ state: JobState }>(
    sql`select ${state(sql`q`)} as state from procrastinate_jobs q where q.id = ${queueJobId}`,
  )
  return { ended: now.rows[0]!.state === 'cancelled' }
}

/** Ends a job for a worker that can't. One that was being cancelled counts as cancelled. */
export async function giveUp(
  tx: Transaction,
  queueJobId: number,
  as: 'failed' | 'aborted',
): Promise<void> {
  await tx.execute(
    sql`select procrastinate_finish_job_v1(${queueJobId}, ${as}::procrastinate_job_status, false)`,
  )
}

/** Our state for a row of `procrastinate_jobs`. */
export const state = (row: SQL): SQL<JobState> => sql<JobState>`case ${row}.status::text
  when 'todo' then 'queued'
  when 'doing' then 'running'
  when 'succeeded' then 'succeeded'
  when 'failed' then 'failed'
  else 'cancelled'
end`

export const isActive = (row: SQL): SQL => sql`${row}.status in ('todo', 'doing')`

/** Whether a job's worker has stopped reporting in. A removed worker leaves a null behind. */
export const isLost = (row: SQL): SQL => sql`(${row}.status = 'doing' and not exists (
  select from procrastinate_workers w
  where w.id = ${row}.worker_id
    and w.last_heartbeat > now() - make_interval(secs => ${LOST_AFTER_SECONDS})
))`
