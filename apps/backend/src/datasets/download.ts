/** Fetches a civil-os dataset's files to the volume, checking each one. */
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  ChecksumAlgorithm,
  ModelingDatasetFileName as FileName,
  type ModelingDatasetDownload,
  type ModelingDatasetFile,
} from '@civil-labs/civil-os-api'
import type { CivilOs } from '../civil-os/client.ts'

const AT_ONCE = 4
/** Each round asks for new URLs, for the files that the last one couldn't get. */
const ROUNDS = 3
const FILE_TIMEOUT_MS = 10 * 60_000

/** The message is for the user, and never has a URL in it. */
export class DownloadFailed extends Error {
  override readonly name = 'DownloadFailed'
}

/** The URL didn't work. A new one might. */
class TryAgain extends Error {}

/**
 * Puts the files in `folder`, all or nothing. A name this version doesn't know is
 * skipped: the worker reads what it needs, and says if a file is missing.
 */
export async function downloadDataset(
  civilOs: CivilOs,
  datasetId: string,
  files: ModelingDatasetFile[],
  folder: string,
): Promise<void> {
  const partial = `${folder}.part`
  await rm(partial, { recursive: true, force: true })
  await mkdir(partial, { recursive: true })
  try {
    let missing = files.filter(({ name }) => name !== FileName.UNSPECIFIED && name in FileName)
    for (let round = 0; missing.length > 0; round += 1) {
      if (round === ROUNDS) {
        throw new DownloadFailed("civil-os's file storage didn't answer. Try again later.")
      }
      const names = missing.map(({ name }) => name)
      const { downloads } = await civilOs.datasets.getModelingDatasetDownloadUrls({
        id: datasetId,
        names,
      })
      missing = await fetchAll(missing, downloads, partial)
    }
    await rm(folder, { recursive: true, force: true })
    await rename(partial, folder)
  } finally {
    await rm(partial, { recursive: true, force: true })
  }
}

/** Returns the files whose URLs didn't work. */
async function fetchAll(
  files: ModelingDatasetFile[],
  downloads: ModelingDatasetDownload[],
  folder: string,
): Promise<ModelingDatasetFile[]> {
  const byName = new Map(downloads.map((download) => [download.name, download]))
  const again: ModelingDatasetFile[] = []
  const waiting = [...files]
  const stop = new AbortController()
  const worker = async () => {
    for (let file = waiting.shift(); file; file = waiting.shift()) {
      try {
        await fetchOne(file, byName.get(file.name), folder, stop.signal)
      } catch (error) {
        if (!(error instanceof TryAgain)) {
          stop.abort()
          throw error
        }
        again.push(file)
      }
    }
  }
  const results = await Promise.allSettled(Array.from({ length: AT_ONCE }, worker))
  // The first to fail stopped the others, so its reason is the one that matters.
  const failures = results.filter((r) => r.status === 'rejected').map((r) => r.reason as unknown)
  const cause = failures.find((reason) => reason instanceof DownloadFailed) ?? failures[0]
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- it's whatever was thrown
  if (cause !== undefined) throw cause
  return again
}

async function fetchOne(
  file: ModelingDatasetFile,
  download: ModelingDatasetDownload | undefined,
  folder: string,
  stopped: AbortSignal,
): Promise<void> {
  const name = FileName[file.name].toLowerCase()
  const request = download?.target?.request
  const checksum = download?.target?.checksum
  if (!request || checksum?.algorithm !== ChecksumAlgorithm.SHA256) {
    throw new DownloadFailed(`civil-os gave no way to download and check the ${name} file.`)
  }
  let response: Response
  try {
    response = await fetch(request.url, {
      method: request.method,
      headers: request.requiredHeaders,
      redirect: 'error',
      signal: AbortSignal.any([stopped, AbortSignal.timeout(FILE_TIMEOUT_MS)]),
    })
  } catch {
    stopped.throwIfAborted()
    // The error can have the signed URL in it, so it goes no further.
    throw new TryAgain()
  }
  if (!response.ok || !response.body) throw new TryAgain()

  const expected = Number(file.sizeBytes)
  const digest = createHash('sha256')
  let size = 0
  const check = new Transform({
    transform(chunk: Buffer, _, done) {
      size += chunk.length
      digest.update(chunk)
      // Don't fill the volume with something that's already wrong.
      done(size > expected ? wrong(name) : null, chunk)
    },
  })
  const extension = file.name === FileName.MANIFEST ? 'json' : 'parquet'
  const path = join(folder, `${name}.${extension}`)
  try {
    const body = Readable.fromWeb(response.body)
    await pipeline(body, check, createWriteStream(path))
  } catch (error) {
    if (error instanceof DownloadFailed) throw error
    // The volume is full or can't be written to, which trying again won't fix.
    if (error instanceof Error && 'syscall' in error && 'path' in error) throw error
    if (isDiskFull(error)) throw error
    stopped.throwIfAborted()
    throw new TryAgain()
  }
  if (size !== expected || digest.digest('hex') !== checksum.value) throw wrong(name)
}

const wrong = (name: string) =>
  new DownloadFailed(`The ${name} file didn't arrive as civil-os described it. Try again.`)

const isDiskFull = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'ENOSPC' || error.code === 'EDQUOT')
