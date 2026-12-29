/** Signed-in sessions. The browser has only a random ID, and the table only its hash. */
import { randomBytes } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import type { Config } from '../config.ts'
import { tables, type Database } from '../db/index.ts'
import type { Logger } from '../logging/logger.ts'
import { RefreshRefused, type Identity, type IdentityProvider, type Tokens } from './oidc.ts'
import { hash, open, seal } from './seal.ts'

const { sessions, users } = tables

/** Everyone signs in again after this long, however active they are. */
export const SESSION_SECONDS = 7 * 24 * 60 * 60
/** A token this close to expiring is refreshed first. */
const REFRESH_BEFORE_MS = 60_000

export interface Session {
  idHash: string
  user: { id: string; name: string | null; email: string | null }
}

interface Sealed {
  accessToken: string
  refreshToken?: string
}

type Row = typeof sessions.$inferSelect

export class Sessions {
  readonly #config: Config
  readonly #db: Database
  readonly #logger: Logger
  readonly #idp: IdentityProvider
  readonly #refreshing = new Map<string, Promise<string | undefined>>()

  constructor(services: { config: Config; db: Database; logger: Logger }, idp: IdentityProvider) {
    this.#config = services.config
    this.#db = services.db
    this.#logger = services.logger
    this.#idp = idp
  }

  /** Finds or adds the user, and starts a session. Null if they're disabled. */
  async start(identity: Identity, tokens: Tokens): Promise<string | null> {
    const { issuer, subject, name, email } = identity
    const [user] = await this.#db
      .insert(users)
      .values({ issuer, subject, name, email, lastSignInAt: sql`now()` })
      .onConflictDoUpdate({
        target: [users.issuer, users.subject],
        set: { name, email, lastSignInAt: sql`now()` },
      })
      .returning()
    if (user!.status !== 'active') {
      this.#signedOut('warn', 'Sign-in refused', user!.id, 'disabled', 'refused')
      return null
    }
    // Nothing else removes sessions that nobody came back to.
    await this.#db.delete(sessions).where(sql`${sessions.expiresAt} < now()`)
    const id = randomBytes(32).toString('base64url')
    const idHash = hash(id)
    await this.#db.insert(sessions).values({
      idHash,
      userId: user!.id,
      ...this.#sealed(idHash, tokens),
      expiresAt: new Date(Date.now() + SESSION_SECONDS * 1000),
    })
    this.#logger.log('info', 'Signed in', { 'user.id': user!.id }, 'model_runner.session.started')
    return id
  }

  /** The session for a cookie's ID, with a token that's good for a while yet. */
  async find(id: string): Promise<Session | undefined> {
    const idHash = hash(id)
    const [found] = await this.#db
      .select({ session: sessions, user: users })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.idHash, idHash))
    if (!found) return undefined
    const { session, user } = found
    if (session.expiresAt <= new Date()) {
      await this.#end(session, 'expired')
      return undefined
    }
    if (user.status !== 'active') {
      await this.#end(session, 'disabled')
      return undefined
    }
    if (needsRefresh(session) && !(await this.accessToken(idHash))) return undefined
    return { idHash, user: { id: user.id, name: user.name, email: user.email } }
  }

  /** Undefined once the session is over. */
  async accessToken(idHash: string): Promise<string | undefined> {
    const [session] = await this.#db.select().from(sessions).where(eq(sessions.idHash, idHash))
    if (!session) return undefined
    if (!needsRefresh(session)) return this.#open(session)?.accessToken
    // A page asks for a lot at once. They wait here, not each on a database connection.
    let refreshing = this.#refreshing.get(idHash)
    if (!refreshing) {
      refreshing = this.#refresh(idHash).finally(() => this.#refreshing.delete(idHash))
      this.#refreshing.set(idHash, refreshing)
    }
    return refreshing
  }

  async #refresh(idHash: string): Promise<string | undefined> {
    return this.#db.transaction(async (tx) => {
      // Another backend may be doing this too, and a refresh token can work only once.
      const [session] = await tx
        .select()
        .from(sessions)
        .where(eq(sessions.idHash, idHash))
        .for('update')
      if (!session) return undefined
      const old = this.#open(session)
      if (!needsRefresh(session)) return old?.accessToken
      const stillGood = session.accessTokenExpiresAt > new Date()
      if (old && !old.refreshToken && stillGood) return old.accessToken
      try {
        if (!old?.refreshToken) throw new RefreshRefused('no refresh token')
        const tokens = await this.#idp.refresh(old.refreshToken)
        await tx
          .update(sessions)
          .set(this.#sealed(idHash, tokens))
          .where(eq(sessions.idHash, idHash))
        return tokens.accessToken
      } catch (error) {
        if (error instanceof RefreshRefused) {
          await tx.delete(sessions).where(eq(sessions.idHash, idHash))
          this.#signedOut('info', 'Session ended', session.userId, 'refresh_refused', 'ended')
          return undefined
        }
        // The IdP can't be reached. That isn't a reason to sign anyone out.
        if (old && stillGood) return old.accessToken
        throw error
      }
    })
  }

  async signOut(id: string): Promise<void> {
    const [gone] = await this.#db
      .delete(sessions)
      .where(eq(sessions.idHash, hash(id)))
      .returning()
    if (gone) this.#signedOut('info', 'Signed out', gone.userId, 'signed_out', 'ended')
  }

  async #end(session: Row, reason: string): Promise<void> {
    await this.#db.delete(sessions).where(eq(sessions.idHash, session.idHash))
    this.#signedOut('info', 'Session ended', session.userId, reason, 'ended')
  }

  #signedOut(
    level: 'info' | 'warn',
    message: string,
    userId: string,
    reason: string,
    event: string,
  ): void {
    this.#logger.log(
      level,
      message,
      { 'user.id': userId, 'model_runner.reason': reason },
      `model_runner.session.${event}`,
    )
  }

  #sealed(idHash: string, { accessToken, refreshToken, expiresAt }: Tokens) {
    const value: Sealed = { accessToken, ...(refreshToken && { refreshToken }) }
    return {
      encryptedTokens: seal(this.#config.SESSION_KEY, `session:${idHash}`, value),
      accessTokenExpiresAt: expiresAt,
    }
  }

  #open(session: Row): Sealed | undefined {
    const purpose = `session:${session.idHash}`
    return open<Sealed>(this.#config.SESSION_KEY, purpose, session.encryptedTokens)
  }
}

const needsRefresh = (session: Row): boolean =>
  session.accessTokenExpiresAt.getTime() - REFRESH_BEFORE_MS < Date.now()
