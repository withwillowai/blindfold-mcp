// For agents that start their MCP servers as a command. This process only passes messages on to the Blindfold
// server on this computer, and starts it when it isn't running. That way every agent, and every view an agent
// opens, shares the same connections and results.
import { spawn } from "node:child_process"
import { openSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import type { JSONRPCMessage, JSONRPCRequest } from "@modelcontextprotocol/sdk/types.js"
import type { Settings } from "./settings.ts"
import { Store } from "./store.ts"

const START_MS = 20_000

export async function probe(address: string): Promise<"running" | "stopped" | "other"> {
  try {
    const response = await fetch(`${address}/healthz`, { signal: AbortSignal.timeout(2000) })
    const body = await response.json().catch(() => null)
    return body?.name === "blindfold-mcp" ? "running" : "other"
  } catch {
    return "stopped"
  }
}

async function ensureRunning(settings: Settings, address: string, cli: string) {
  const taken = () => new Error(`Port ${settings.port} is used by another program. Set PORT to a free one.`)
  const state = await probe(address)
  if (state === "running") return
  if (state === "other") throw taken()
  const log = openSync(join(settings.home, "server.log"), "a", 0o600)
  spawn(process.execPath, [cli, "start", "--no-open", "--stop-when-idle"], {
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, PORT: String(settings.port) },
  }).unref()
  for (const end = Date.now() + START_MS; Date.now() < end; await sleep(100)) {
    if ((await probe(address)) === "running") return
  }
  throw new Error(`Blindfold didn't start. See ${join(settings.home, "server.log")}`)
}

/** `cli` is the file to run when the server has to be started. */
export async function bridge(settings: Settings, cli: string) {
  const address = `http://127.0.0.1:${settings.port}`
  const store = new Store(settings)
  const agent = new StdioServerTransport()
  let server: StreamableHTTPClientTransport
  let initialize: JSONRPCRequest | undefined
  /** Set while this process repeats the handshake by itself. The agent mustn't see that answer. */
  let repeating = false

  async function open() {
    await ensureRunning(settings, address, cli)
    server = new StreamableHTTPClientTransport(new URL(`${address}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${store.agentKey}` } },
    })
    server.onmessage = (message) => {
      if (initialize && "id" in message && message.id === initialize.id && "result" in message) {
        server.setProtocolVersion?.(String(message.result.protocolVersion))
        if (repeating) return
      }
      agent.send(message)
    }
    await server.start()
  }

  async function reopen() {
    await server.close().catch(() => {})
    await open()
    if (!initialize) return
    repeating = true
    try {
      await server.send(initialize)
      while (!server.protocolVersion) await sleep(10)
      await server.send({ jsonrpc: "2.0", method: "notifications/initialized" })
    } finally {
      repeating = false
    }
  }

  let reopening: Promise<void> | null = null
  async function forward(message: JSONRPCMessage) {
    try {
      await server.send(message)
    } catch (first) {
      // The server was restarted (the session is gone) or stopped (nobody answers).
      const lost = (first as { code?: unknown }).code === 404 || first instanceof TypeError
      try {
        if (!lost || message === initialize) throw first
        reopening ??= reopen().finally(() => {
          reopening = null
        })
        await reopening
        await server.send(message)
      } catch (e) {
        console.error("[blindfold]", (e as Error).message)
        if ("id" in message && "method" in message) {
          agent.send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32000, message: "Blindfold isn't reachable." },
          })
        }
      }
    }
  }

  const stop = async () => {
    await Promise.race([server?.terminateSession().catch(() => {}), sleep(1000)])
    process.exit(0)
  }
  await open()
  agent.onmessage = (message) => {
    if ("method" in message && message.method === "initialize") initialize = message as JSONRPCRequest
    if (!initialize && "method" in message && "id" in message) {
      // Newer clients try server/discover first, and fall back to initialize after this answer.
      const error = { code: -32601, message: `Method not found: ${message.method}` }
      return void agent.send({ jsonrpc: "2.0", id: message.id, error })
    }
    forward(message)
  }
  process.stdin.on("end", stop)
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)
  await agent.start()
}
