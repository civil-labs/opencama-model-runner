import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

/**
 * Encrypts JSON with AES-256-GCM. `purpose` must be the same to open it, so a value
 * can't be moved to another session's row or used as another kind of value.
 */
export function seal(key: Buffer, purpose: string, value: unknown): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(purpose))
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url')
}

/** Undefined if it was changed, or sealed with another key or for something else. */
export function open<T>(key: Buffer, purpose: string, sealed: string): T | undefined {
  const bytes = Buffer.from(sealed, 'base64url')
  if (bytes.length < 28) return undefined
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      .setAAD(Buffer.from(purpose))
      .setAuthTag(bytes.subarray(12, 28))
    const data = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])
    return JSON.parse(data.toString('utf8')) as T
  } catch {
    return undefined
  }
}

export const hash = (text: string): string => createHash('sha256').update(text).digest('hex')
