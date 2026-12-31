import { mkdtempSync, rmSync } from "node:fs"
import { type AddressInfo, createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js"
import type { CallToolResult, ClientCapabilities } from "@modelcontextprotocol/sdk/types.js"
import { onTestFinished } from "vitest"
import { createApp } from "../src/app.ts"
import type { Spec } from "../src/connections.ts"
import { readSettings } from "../src/settings.ts"

export async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}

export function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "blindfold-"))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  return home
}

interface Options {
  env?: Record<string, string>
  servers?: Record<string, Spec>
}

/** A running Blindfold with its own data folder, and a user who is signed in to it. */
export async function startBlindfold({ env = {}, servers = {} }: Options = {}) {
  const settings = readSettings({ PORT: String(await freePort()), BLINDFOLD_HOME: tempHome(), ...env })
  const blindfold = await createApp(settings)
  const http = blindfold.app.listen(settings.port, "127.0.0.1")
  await new Promise<void>((resolve) => http.once("listening", resolve))
  onTestFinished(async () => {
    await blindfold.close()
    http.closeAllConnections()
    http.close()
  })
  if (Object.keys(servers).length) {
    blindfold.connections.add(servers)
    await blindfold.connections.start()
  }

  const url = settings.publicUrl
  const login = await fetch(`${url}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: blindfold.store.userKey }),
  })
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]
  /** Calls the API as the user. */
  const user = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${url}/api${path}`, {
      method,
      headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: response.status, body: await response.json() }
  }
  return { ...blindfold, settings, url, user, cookie }
}

export type Blindfold = Awaited<ReturnType<typeof startBlindfold>>

/** What a client that supports MCP Apps declares. */
export const UI: ClientCapabilities = {
  extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
}

export const textOf = (result: CallToolResult): string =>
  result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n")

/** An agent, and everything it ever heard. */
export async function connectAgent(transport: Transport, capabilities: ClientCapabilities = {}) {
  const client = new Client({ name: "test-agent", version: "1" }, { capabilities })
  await client.connect(transport)
  onTestFinished(() => client.close())
  const heard: string[] = []
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = (await client.callTool({ name, arguments: args })) as CallToolResult
    heard.push(JSON.stringify(result))
    return result
  }
  return {
    client,
    heard,
    call,
    tools: async () => {
      const { tools } = await client.listTools()
      heard.push(JSON.stringify(tools))
      return tools
    },
    ask: async (name: string, args: Record<string, unknown>) => textOf(await call(name, args)),
  }
}

export const httpAgent = (blindfold: Blindfold, capabilities?: ClientCapabilities) =>
  connectAgent(
    new StreamableHTTPClientTransport(new URL(`${blindfold.url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${blindfold.store.agentKey}` } },
    }),
    capabilities,
  )

export const runId = (text: string) => /run_[0-9a-f]{16}/.exec(text)?.[0]
