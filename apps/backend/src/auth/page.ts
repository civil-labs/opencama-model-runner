import { html } from 'hono/html'

/** The few pages the backend writes itself, for when there's no session to load the app with. */
export const page = (title: string, text: string, retry?: string) => html`<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width" />
      <title>${title} · Model Runner</title>
    </head>
    <body>
      <main>
        <h1>${title}</h1>
        <p>${text}</p>
        ${retry ? html`<p><a href="/api/auth/login">${retry}</a></p>` : ''}
      </main>
    </body>
  </html>`
