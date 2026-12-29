/** Model Runner as an OIDC client. The issuer comes from civil-os, not from a setting. */
import * as oidc from 'openid-client'
import type { Config } from '../config.ts'
import { civilOs } from '../civil-os/client.ts'
import type { Logger } from '../logging/logger.ts'

const KEEP_MS = 10 * 60_000

export interface Tokens {
  accessToken: string
  refreshToken: string | undefined
  expiresAt: Date
}

export interface Identity {
  issuer: string
  subject: string
  name: string | null
  email: string | null
}

/** What a sign-in must come back with. */
export interface Attempt {
  state: string
  nonce: string
  verifier: string
}

/** The IdP refused a refresh token: the user has to sign in again. */
export class RefreshRefused extends Error {}

export class IdentityProvider {
  readonly #config: Config
  readonly #logger: Logger
  #found: { client: Promise<oidc.Configuration>; until: number } | undefined

  constructor(config: Config, logger: Logger) {
    this.#config = config
    this.#logger = logger
  }

  get redirectUri(): string {
    return `${this.#config.APP_URL}/api/auth/callback`
  }

  #client(): Promise<oidc.Configuration> {
    if (!this.#found || this.#found.until < Date.now()) {
      const client = this.#discover()
      this.#found = { client, until: Date.now() + KEEP_MS }
      // Try again next time, not in ten minutes.
      client.catch(() => (this.#found = undefined))
    }
    return this.#found.client
  }

  async #discover(): Promise<oidc.Configuration> {
    const { CIVIL_OS_URL: url, APP_URL, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET } = this.#config
    const { authIssuerUrl } = await civilOs({ url, logger: this.#logger }).instance.getInstanceMetadata(
      {},
    )
    const issuer = new URL(authIssuerUrl)
    // Only when this app is on plain HTTP too, which is local development.
    const insecure = issuer.protocol === 'http:' && APP_URL.startsWith('http:')
    return oidc.discovery(
      issuer,
      OIDC_CLIENT_ID,
      undefined,
      oidc.ClientSecretBasic(OIDC_CLIENT_SECRET),
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- marked so to stand out
      insecure ? { execute: [oidc.allowInsecureRequests] } : {},
    )
  }

  async start(): Promise<{ url: URL; attempt: Attempt }> {
    const client = await this.#client()
    const attempt = {
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      verifier: oidc.randomPKCECodeVerifier(),
    }
    const url = oidc.buildAuthorizationUrl(client, {
      redirect_uri: this.redirectUri,
      scope: this.#config.OIDC_SCOPE,
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(attempt.verifier),
      code_challenge_method: 'S256',
    })
    return { url, attempt }
  }

  /** `query` is what the IdP sent the browser back with. */
  async finish(query: string, attempt: Attempt): Promise<{ tokens: Tokens; identity: Identity }> {
    const response = await oidc.authorizationCodeGrant(
      await this.#client(),
      new URL(`${this.redirectUri}${query}`),
      {
        pkceCodeVerifier: attempt.verifier,
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
        idTokenExpected: true,
      },
    )
    const claims = response.claims()!
    const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null)
    return {
      tokens: tokensOf(response),
      identity: {
        issuer: claims.iss,
        subject: claims.sub,
        name: text(claims.name) ?? text(claims.preferred_username),
        email: text(claims.email),
      },
    }
  }

  async refresh(refreshToken: string): Promise<Tokens> {
    const client = await this.#client()
    try {
      const tokens = tokensOf(await oidc.refreshTokenGrant(client, refreshToken))
      // An IdP that doesn't rotate them sends no new one.
      return { ...tokens, refreshToken: tokens.refreshToken ?? refreshToken }
    } catch (error) {
      if (error instanceof oidc.ResponseBodyError && error.status < 500) {
        throw new RefreshRefused(error.error)
      }
      throw error
    }
  }
}

function tokensOf(response: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers): Tokens {
  return {
    accessToken: response.access_token,
    refreshToken: response.refresh_token,
    // OAuth lets an IdP leave this out. Then the token is refreshed often instead of late.
    expiresAt: new Date(Date.now() + (response.expiresIn() ?? 300) * 1000),
  }
}
