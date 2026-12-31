// OAuth for the agents that connect to Blindfold: clients register themselves, the user approves each one in
// the browser, and the client gets a token that opens /mcp and nothing else. The MCP SDK handles the protocol.
import { randomBytes } from "node:crypto"
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js"
import {
  InvalidGrantError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js"
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from "@modelcontextprotocol/sdk/server/auth/provider.js"
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js"
import type {
  OAuthClientInformationFull as OAuthClient,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js"
import type { Response } from "express"
import { type Store, sameSecret, secret, sha256 } from "./store.ts"

const HOUR = 3600
const ACCESS_SECONDS = HOUR
const REFRESH_SECONDS = 90 * 24 * HOUR
const APPROVAL_MS = 10 * 60_000
const CODE_MS = 60_000
/** Anyone can register a client, so those that nobody approved stay in memory and the oldest go first. */
const MAX_WAITING = 200

const now = () => Math.floor(Date.now() / 1000)
const newId = () => randomBytes(24).toString("base64url")

interface Approval {
  client: OAuthClient
  params: AuthorizationParams
  expires: number
}

interface Code {
  clientId: string
  params: AuthorizationParams
  expires: number
}

export class AgentAuth implements OAuthServerProvider {
  readonly clientsStore: OAuthRegisteredClientsStore
  readonly #store: Store
  readonly #resource: string
  readonly #waiting = new Map<string, OAuthClient>()
  readonly #approvals = new Map<string, Approval>()
  readonly #codes = new Map<string, Code>()

  /** `resource` is the address of /mcp. Tokens are good for this address only. */
  constructor(store: Store, resource: string) {
    this.#store = store
    this.#resource = resource
    this.clientsStore = {
      getClient: (id) => store.secrets.clients[id] ?? this.#waiting.get(id),
      registerClient: (registered) => {
        // The SDK has added the ID by now.
        const client = registered as OAuthClient
        this.#remember(this.#waiting, client.client_id, client)
        return client
      },
    }
  }

  #remember<T>(map: Map<string, T>, key: string, value: T) {
    map.set(key, value)
    const [oldest] = map.keys()
    if (map.size > MAX_WAITING) map.delete(oldest)
  }

  #checkResource(resource?: URL) {
    if (resource && resource.href.replace(/\/$/, "") !== this.#resource) {
      throw new InvalidTargetError("This server issues tokens for its own /mcp address only.")
    }
  }

  // ── Approval: a page where the signed-in user says yes or no ──────────────

  async authorize(client: OAuthClient, params: AuthorizationParams, res: Response) {
    this.#checkResource(params.resource)
    const id = newId()
    this.#remember(this.#approvals, id, { client, params, expires: Date.now() + APPROVAL_MS })
    res.redirect(302, `/approve/${id}`)
  }

  #approval(id: string): Approval {
    const found = this.#approvals.get(id)
    if (!found || found.expires < Date.now())
      throw new Error("This request has expired. Connect again from your agent.")
    return found
  }

  describeApproval(id: string) {
    const { client, params } = this.#approval(id)
    const target = new URL(params.redirectUri)
    return { client: client.client_name || "An unnamed client", returnsTo: target.host || target.protocol }
  }

  /** Returns the address that takes the user back to the client. */
  decide(id: string, allowed: boolean): string {
    const { client, params } = this.#approval(id)
    this.#approvals.delete(id)
    const back = new URL(params.redirectUri)
    if (params.state) back.searchParams.set("state", params.state)
    if (allowed) {
      const code = newId()
      this.#remember(this.#codes, code, { clientId: client.client_id, params, expires: Date.now() + CODE_MS })
      this.#store.secrets.clients[client.client_id] = client
      this.#store.saveSecrets()
      this.#waiting.delete(client.client_id)
      back.searchParams.set("code", code)
    } else {
      back.searchParams.set("error", "access_denied")
    }
    return back.href
  }

  // ── Tokens: only their hashes are stored ──────────────────────────────────

  #code(client: OAuthClient, code: string): Code {
    const found = this.#codes.get(code)
    if (!found || found.clientId !== client.client_id || found.expires < Date.now()) {
      throw new InvalidGrantError("The code is invalid or has expired.")
    }
    return found
  }

  async challengeForAuthorizationCode(client: OAuthClient, code: string) {
    return this.#code(client, code).params.codeChallenge
  }

  async exchangeAuthorizationCode(
    client: OAuthClient,
    code: string,
    _verifier?: string,
    redirectUri?: string,
    resource?: URL,
  ) {
    const { params } = this.#code(client, code)
    this.#codes.delete(code)
    this.#checkResource(resource)
    if (redirectUri && redirectUri !== params.redirectUri)
      throw new InvalidGrantError("The redirect_uri has changed.")
    return this.#issue(client.client_id)
  }

  async exchangeRefreshToken(client: OAuthClient, refreshToken: string, _scopes?: string[], resource?: URL) {
    this.#checkResource(resource)
    const key = sha256(refreshToken)
    const found = this.#store.secrets.tokens[key]
    if (found?.type !== "refresh" || found.clientId !== client.client_id || found.expiresAt < now()) {
      throw new InvalidGrantError("The refresh token is invalid or has expired.")
    }
    delete this.#store.secrets.tokens[key]
    return this.#issue(client.client_id)
  }

  #issue(clientId: string): OAuthTokens {
    const { tokens } = this.#store.secrets
    for (const [key, t] of Object.entries(tokens)) if (t.expiresAt < now()) delete tokens[key]
    const access = secret("bfo")
    const refresh = secret("bfr")
    tokens[sha256(access)] = { type: "access", clientId, expiresAt: now() + ACCESS_SECONDS }
    tokens[sha256(refresh)] = { type: "refresh", clientId, expiresAt: now() + REFRESH_SECONDS }
    this.#store.saveSecrets()
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS_SECONDS, refresh_token: refresh }
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    if (sameSecret(token, this.#store.agentKey)) {
      return { token, clientId: "agent-key", scopes: [], expiresAt: now() + HOUR }
    }
    const found = this.#store.secrets.tokens[sha256(token)]
    if (found?.type !== "access") throw new InvalidTokenError("Unknown token")
    return { token, clientId: found.clientId, scopes: [], expiresAt: found.expiresAt }
  }

  async revokeToken(client: OAuthClient, { token }: OAuthTokenRevocationRequest) {
    const key = sha256(token)
    if (this.#store.secrets.tokens[key]?.clientId !== client.client_id) return
    delete this.#store.secrets.tokens[key]
    this.#store.saveSecrets()
  }

  // ── The Agents page ───────────────────────────────────────────────────────

  approved() {
    return Object.values(this.#store.secrets.clients).map((c) => ({
      id: c.client_id,
      name: c.client_name || "An unnamed client",
    }))
  }

  /** Forgets a client and everything it was given. */
  forget(clientId: string) {
    const { clients, tokens } = this.#store.secrets
    delete clients[clientId]
    for (const [key, t] of Object.entries(tokens)) if (t.clientId === clientId) delete tokens[key]
    this.#store.saveSecrets()
  }
}
