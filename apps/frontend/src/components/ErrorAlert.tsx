/** Shows an error as plain text. The API's messages are written to be read. */
export function ErrorAlert({ error }: { error: unknown }) {
  return <p role="alert">{error instanceof Error ? error.message : String(error)}</p>
}
