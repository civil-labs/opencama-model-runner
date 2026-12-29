/** Bringing a civil-os dataset into Model Runner: once, however many projects use it. */
import { join } from 'node:path'
import { timestampDate } from '@bufbuild/protobuf/wkt'
import { ConnectError } from '@connectrpc/connect'
import { and, eq, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { Services } from '../app.ts'
import type { CivilOs } from '../civil-os/client.ts'
import { tables } from '../db/index.ts'
import { exceptionAttributes } from '../logging/logger.ts'
import { DownloadFailed, downloadDataset } from './download.ts'

const { datasets } = tables

/** Where the worker looks for a dataset's own files, in its folder. */
const FILES = 'files'
export const INTERRUPTED = 'The download was interrupted. Try again.'

/**
 * Starts a download, unless the dataset is here or on its way. It returns our own
 * ID at once, and goes on in the background.
 */
export async function bringIn(
  services: Services,
  civilOs: CivilOs,
  civilOsDatasetId: string,
  userId: string,
): Promise<{ id: string; finished: Promise<void> }> {
  const { db } = services
  const { dataset } = await civilOs.datasets.getModelingDataset({ id: civilOsDatasetId })
  if (!dataset?.legalAsOf || !dataset.salesSince) {
    throw new Error('civil-os sent a dataset without its dates')
  }
  const id = randomUUID()
  const [added] = await db
    .insert(datasets)
    .values({
      id,
      civilOsDatasetId,
      legalAsOf: timestampDate(dataset.legalAsOf),
      salesSince: timestampDate(dataset.salesSince).toISOString().slice(0, 10),
      schemaVersion: dataset.schemaVersion,
      folder: `datasets/${id}`,
    })
    .onConflictDoNothing({ target: datasets.civilOsDatasetId })
    .returning()
  // Only one request can move a failed one back, so only one starts it again.
  const [retried] = added
    ? []
    : await db
        .update(datasets)
        .set({ status: 'downloading', error: null })
        .where(and(eq(datasets.civilOsDatasetId, civilOsDatasetId), eq(datasets.status, 'failed')))
        .returning()
  const mine = added ?? retried
  if (!mine) {
    const [there] = await db
      .select({ id: datasets.id })
      .from(datasets)
      .where(eq(datasets.civilOsDatasetId, civilOsDatasetId))
    return { id: there!.id, finished: Promise.resolve() }
  }

  const download = async () => {
    const attributes = { 'model_runner.dataset.id': mine.id }
    const started = performance.now()
    try {
      const folder = join(services.config.VOLUME_PATH, mine.folder, FILES)
      await downloadDataset(civilOs, civilOsDatasetId, dataset.files, folder)
      services.logger.log(
        'info',
        'Dataset downloaded',
        { ...attributes, 'model_runner.duration_ms': Math.round(performance.now() - started) },
        'model_runner.dataset.downloaded',
      )
      await services.importDataset(mine.id, userId)
    } catch (error) {
      services.logger.log('error', 'Dataset download failed', {
        ...attributes,
        ...exceptionAttributes(error),
      })
      await db
        .update(datasets)
        .set({ status: 'failed', error: messageFor(error) })
        .where(eq(datasets.id, mine.id))
    }
  }
  return { id: mine.id, finished: download() }
}

function messageFor(error: unknown): string {
  if (error instanceof DownloadFailed) return error.message
  if (error instanceof ConnectError) {
    return 'civil-os stopped answering partway through the download. Try again.'
  }
  return "The dataset couldn't be saved. Try again, or ask an administrator to check the logs."
}

/** At startup: a download doesn't outlive the backend that was doing it. */
export async function failInterrupted({ db }: Pick<Services, 'db'>): Promise<void> {
  await db
    .update(datasets)
    .set({ status: 'failed', error: INTERRUPTED })
    .where(sql`${datasets.status} = 'downloading'`)
}
