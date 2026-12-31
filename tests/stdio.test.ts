import { spawn } from "node:child_process"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import type { ClientCapabilities } from "@modelcontextprotocol/sdk/types.js"
import { expect, onTestFinished, test } from "vitest"
import { Store } from "../src/store.ts"
import { connectAgent, freePort, runId, tempHome, UI } from "./helpers.ts"

test("agents over stdio share one server, and get over a restart", async () => {
  const home = tempHome()
  const port = await freePort()
  const store = new Store({ home })
  store.config.mcpServers = { demo: { demo: true } }
  store.saveConfig()

  const env = { ...(process.env as Record<string, string>), BLINDFOLD_HOME: home, PORT: String(port) }
  const agentOver = (capabilities: ClientCapabilities) =>
    connectAgent(
      new StdioClientTransport({
        command: process.execPath,
        args: ["src/cli.ts", "stdio"],
        env,
      }),
      capabilities,
    )
  const pid = async () => (await (await fetch(`http://127.0.0.1:${port}/healthz`)).json()).pid
  onTestFinished(async () => {
    process.kill(await pid())
  })

  const agent = await agentOver({})
  const view = await agentOver(UI)
  const told = await agent.ask("execute", { expression: "$count($demo__list_invoices({}).data)" })
  expect(told, readFileSync(join(home, "server.log"), "utf8")).toMatch(/^The run finished/)
  const shown = await view.client.callTool({ name: "show_result", arguments: { run: runId(told) } })
  expect(shown.structuredContent).toMatchObject({ value: 5 })

  const raw = spawn(process.execPath, ["src/cli.ts", "stdio"], { env, stdio: ["pipe", "pipe", "inherit"] })
  raw.stdin.write('{"jsonrpc":"2.0","id":7,"method":"server/discover","params":{}}\n')
  const [line] = await once(raw.stdout, "data")
  expect(JSON.parse(line).error.code, "newer clients need this answer to fall back").toBe(-32601)
  raw.stdin.end()

  process.kill(await pid())
  while (
    await fetch(`http://127.0.0.1:${port}/healthz`).then(
      () => true,
      () => false,
    )
  )
    await new Promise((r) => setTimeout(r, 50))
  expect(await agent.ask("inspect", { tool: "demo__list_accounts" })).toMatch(/accounts: array/)
})
