// Settings from the environment. Every variable here is documented in .env.example.
import { homedir } from "node:os"
import { join } from "node:path"

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"])

const flag = (value: string | undefined, fallback: boolean) =>
  value === undefined || value === "" ? fallback : /^(1|true|on|yes)$/i.test(value)

export interface Settings {
  port: number
  host: string
  publicUrl: string
  /** Other people can reach this address, so the defaults are safer. */
  hosted: boolean
  home: string
  userKey?: string
  agentKey?: string
  /** Show results inside the agent's own window, in clients that support MCP Apps. */
  inlineResults: boolean
  /** Let the web page add servers that run as a command on this machine. */
  allowCommands: boolean
}

type Env = Record<string, string | undefined>

export function readSettings(env: Env = process.env, overrides: { port?: number } = {}): Settings {
  const port = overrides.port ?? Number(env.PORT || 4321)
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error(`PORT must be a port number, not "${env.PORT}".`)

  const hosted = !!env.BLINDFOLD_PUBLIC_URL
  const url = new URL(env.BLINDFOLD_PUBLIC_URL || `http://localhost:${port}`)
  if (url.protocol !== "https:" && !LOOPBACK.has(url.hostname)) {
    throw new Error(
      "BLINDFOLD_PUBLIC_URL must start with https:// (plain http is only allowed for localhost).",
    )
  }
  if (url.pathname !== "/") throw new Error("BLINDFOLD_PUBLIC_URL can't have a path. Use a subdomain.")

  for (const name of ["BLINDFOLD_KEY", "BLINDFOLD_AGENT_KEY"]) {
    const value = env[name]
    if (value && value.length < 24)
      throw new Error(`${name} must have at least 24 characters. Try: openssl rand -hex 32`)
  }
  if (env.BLINDFOLD_KEY && env.BLINDFOLD_KEY === env.BLINDFOLD_AGENT_KEY) {
    throw new Error("BLINDFOLD_KEY and BLINDFOLD_AGENT_KEY must differ: the first one opens your results.")
  }

  return {
    port,
    host: env.BLINDFOLD_HOST || "127.0.0.1",
    publicUrl: url.origin,
    hosted,
    home: env.BLINDFOLD_HOME || join(homedir(), ".blindfold"),
    userKey: env.BLINDFOLD_KEY || undefined,
    agentKey: env.BLINDFOLD_AGENT_KEY || undefined,
    inlineResults: flag(env.BLINDFOLD_INLINE_RESULTS, true),
    allowCommands: flag(env.BLINDFOLD_ALLOW_COMMANDS, !hosted),
  }
}
