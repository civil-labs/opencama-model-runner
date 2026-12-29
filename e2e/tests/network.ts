/** What a browser sent and was sent, from the network log that Playwright records. */
import { readFile } from 'node:fs/promises'

interface Entry {
  request: { method: string; url: string; headers: Header[]; postData?: { text?: string } }
  response: { status: number; headers: Header[]; content: { text?: string; encoding?: string } }
}
interface Header {
  name: string
  value: string
}

export interface Exchange {
  url: URL
  /** All of it, request and response, with their headers and bodies. */
  text: string
  body: string
}

export async function networkLog(path: string): Promise<Exchange[]> {
  const har = JSON.parse(await readFile(path, 'utf8')) as { log: { entries: Entry[] } }
  return har.log.entries.map(({ request, response }) => {
    const { text = '', encoding } = response.content
    const body = encoding === 'base64' ? Buffer.from(text, 'base64').toString('latin1') : text
    const headers = [...request.headers, ...response.headers].map((h) => `${h.name}: ${h.value}`)
    return {
      url: new URL(request.url),
      text: [request.url, ...headers, request.postData?.text ?? '', body].join('\n'),
      body,
    }
  })
}
