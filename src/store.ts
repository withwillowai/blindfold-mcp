// Two JSON files in the data folder, readable only by the user who runs Blindfold.
//   config.json   your MCP servers. You can edit it by hand.
//   secrets.json  keys and OAuth tokens.
// Results are never written to disk.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js"
import type { AiConfig } from "./ai.ts"
import type { Spec } from "./connections.ts"
import type { Settings } from "./settings.ts"
import type { SavedSignIn } from "./upstream-auth.ts"

export interface Config {
  mcpServers: Record<string, Spec>
  ai?: AiConfig
}

export interface IssuedToken {
  type: "access" | "refresh"
  clientId: string
  expiresAt: number
}

export interface Secrets {
  userKey?: string
  agentKey?: string
  /** Sign-ins to your servers, by connection. */
  upstream: Record<string, SavedSignIn>
  /** Agents that you approved, by client ID. */
  clients: Record<string, OAuthClientInformationFull>
  /** Tokens those agents got, by hash. */
  tokens: Record<string, IssuedToken>
}

export const secret = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex")

/** Compares two secrets without leaking, through timing, how much of them matches. */
export const sameSecret = (a: unknown, b: unknown) =>
  timingSafeEqual(Buffer.from(sha256(String(a)), "hex"), Buffer.from(sha256(String(b)), "hex"))

function read<T extends object>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback
  try {
    return { ...fallback, ...JSON.parse(readFileSync(path, "utf8")) }
  } catch (e) {
    throw new Error(`${path} isn't valid JSON: ${(e as Error).message}`)
  }
}

function write(path: string, value: unknown) {
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  renameSync(temporary, path)
}

export class Store {
  readonly configPath: string
  readonly secretsPath: string
  readonly config: Config
  readonly secrets: Secrets
  readonly #fromEnv: { userKey?: string; agentKey?: string }

  constructor({ home, userKey, agentKey }: Pick<Settings, "home" | "userKey" | "agentKey">) {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    this.configPath = join(home, "config.json")
    this.secretsPath = join(home, "secrets.json")
    this.config = read<Config>(this.configPath, { mcpServers: {} })
    this.secrets = read<Secrets>(this.secretsPath, { upstream: {}, clients: {}, tokens: {} })
    this.#fromEnv = { userKey, agentKey }
    for (const path of [this.configPath, this.secretsPath]) if (existsSync(path)) chmodSync(path, 0o600)
    if (!this.secrets.userKey || !this.secrets.agentKey) {
      this.secrets.userKey ??= secret("bfu")
      this.secrets.agentKey ??= secret("bfa")
      this.saveSecrets()
    }
  }

  /** Opens the web page and the results. For people only. */
  get userKey(): string {
    return this.#fromEnv.userKey ?? (this.secrets.userKey as string)
  }

  /** Opens /mcp and nothing else. This is the one that goes in an agent's configuration. */
  get agentKey(): string {
    return this.#fromEnv.agentKey ?? (this.secrets.agentKey as string)
  }

  rotateAgentKey() {
    if (this.#fromEnv.agentKey)
      throw new Error("The agent key comes from BLINDFOLD_AGENT_KEY. Change it there.")
    this.secrets.agentKey = secret("bfa")
    this.saveSecrets()
  }

  saveConfig() {
    write(this.configPath, this.config)
  }

  saveSecrets() {
    write(this.secretsPath, this.secrets)
  }
}
