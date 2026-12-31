// OAuth towards the MCP servers you connect: discovery, registration, PKCE and refresh, using the MCP SDK.
import { randomBytes } from "node:crypto"
import {
  auth,
  extractWWWAuthenticateParams,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  UnauthorizedError,
} from "@modelcontextprotocol/sdk/client/auth.js"
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js"
import type { Store } from "./store.ts"

export interface OAuthOptions {
  clientId?: string
  clientSecret?: string
  scope?: string
}

/** What is kept of a sign-in, with the address and callback it was issued for. */
export interface SavedSignIn {
  url?: string
  redirectUrl?: string
  client?: OAuthClientInformationMixed
  tokens?: OAuthTokens
}

/** One sign-in for one connection. Tokens are kept in secrets.json, the rest only in memory. */
export class UpstreamAuth implements OAuthClientProvider {
  readonly url: string
  readonly redirectUrl: string
  /** Where to send the user, while a sign-in is needed. */
  authorizationUrl?: string
  pendingState?: string
  readonly #store: Store
  readonly #name: string
  readonly #oauth: OAuthOptions
  #verifier = ""
  #discovery?: OAuthDiscoveryState
  #running: Promise<string> | null = null

  constructor(store: Store, name: string, spec: { url: string; oauth?: OAuthOptions }, publicUrl: string) {
    this.#store = store
    this.#name = name
    this.url = spec.url
    this.#oauth = spec.oauth ?? {}
    this.redirectUrl = `${publicUrl}/oauth/callback`
  }

  /** Saved credentials count only for the address and callback they were issued for. */
  get #saved(): SavedSignIn {
    const saved = this.#store.secrets.upstream[this.#name]
    return saved?.url === this.url && saved.redirectUrl === this.redirectUrl ? saved : {}
  }

  #save(patch: SavedSignIn) {
    this.#store.secrets.upstream[this.#name] = {
      ...this.#saved,
      ...patch,
      url: this.url,
      redirectUrl: this.redirectUrl,
    }
    this.#store.saveSecrets()
  }

  // ── What the SDK asks for (OAuthClientProvider) ───────────────────────────

  get clientMetadata() {
    return {
      client_name: "Blindfold",
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: this.#oauth.clientSecret ? "client_secret_post" : "none",
      ...(this.#oauth.scope ? { scope: this.#oauth.scope } : {}),
    }
  }

  clientInformation() {
    const { client } = this.#saved
    const { clientId, clientSecret } = this.#oauth
    if (!clientId) return client
    return client?.client_id === clientId ? client : { client_id: clientId, client_secret: clientSecret }
  }

  saveClientInformation(client: OAuthClientInformationMixed) {
    this.#save({ client })
  }

  tokens() {
    return this.#saved.tokens
  }

  saveTokens(tokens: OAuthTokens) {
    this.#save({ tokens })
    this.authorizationUrl = this.pendingState = undefined
  }

  state() {
    this.pendingState = randomBytes(24).toString("base64url")
    return this.pendingState
  }

  redirectToAuthorization(url: URL) {
    if (!/^https?:$/.test(url.protocol)) throw new Error("The server's sign-in address isn't a web address.")
    this.authorizationUrl = url.href
  }

  saveCodeVerifier(verifier: string) {
    this.#verifier = verifier
  }

  codeVerifier() {
    return this.#verifier
  }

  saveDiscoveryState(state: OAuthDiscoveryState) {
    this.#discovery = state
  }

  discoveryState() {
    return this.#discovery
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery") {
    if (scope === "all" || scope === "client") this.#save({ client: undefined })
    if (scope === "all" || scope === "tokens") this.#save({ tokens: undefined })
    if (scope === "all" || scope === "discovery") this.#discovery = undefined
  }

  // ── What the rest of Blindfold uses ───────────────────────────────────────

  /**
   * A `fetch` that signs requests. When a token expires, parallel requests share one refresh: services that
   * rotate refresh tokens would treat a second one as theft and sign the user out.
   */
  fetch = async (url: string | URL, init: RequestInit = {}) => {
    const send = () => {
      const headers = new Headers(init.headers)
      const token = this.tokens()?.access_token
      if (token) headers.set("authorization", `Bearer ${token}`)
      return fetch(url, { ...init, headers })
    }
    const used = this.tokens()?.access_token
    const response = await send()
    const challenge = extractWWWAuthenticateParams(response)
    const refused =
      response.status === 401 || (response.status === 403 && challenge.error === "insufficient_scope")
    if (!refused) return response
    await response.body?.cancel()

    if (this.tokens()?.access_token === used) {
      this.#running ??= auth(this, {
        serverUrl: this.url,
        resourceMetadataUrl: challenge.resourceMetadataUrl,
        scope: challenge.scope,
      }).finally(() => {
        this.#running = null
      })
      if ((await this.#running) !== "AUTHORIZED") throw new UnauthorizedError("Sign-in needed")
    }
    return send()
  }

  /** The user came back from the service with a code. */
  async finish(code: string) {
    const result = await auth(this, { serverUrl: this.url, authorizationCode: code })
    if (result !== "AUTHORIZED") throw new UnauthorizedError("The service didn't accept the sign-in.")
  }
}
