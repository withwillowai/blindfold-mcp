import { readFileSync } from "node:fs"
import { expect, onTestFinished, test } from "vitest"
import type { State } from "../src/app.ts"
import { httpAgent, runId, startBlindfold, UI } from "./helpers.ts"

const DEMO = { demo: { demo: true } }
const OVERDUE = '$demo__list_invoices({}).data[status="overdue"]{ customer: $sum(amount_due) }'
/** Values from the demo data, and values computed from it. */
const SECRETS = ["138350", "118250", "20100", "1843200", "402118", "Fjord", "Osprey", "First Harbor", "4417"]

function heardNothing(agent: { heard: string[] }) {
  for (const secret of SECRETS) expect(agent.heard.join()).not.toContain(secret)
}

test("the user gets the numbers, the agent doesn't", async () => {
  const blindfold = await startBlindfold({ servers: DEMO })
  const agent = await httpAgent(blindfold)

  const [execute] = await agent.tools()
  expect(execute.description ?? "").toMatch(/\$demo__list_invoices\(\{\}\)/)
  expect(execute.description ?? "", "a tool that writes is never offered").not.toMatch(/send_report/)

  expect(await agent.ask("inspect", { tool: "demo__list_invoices" })).toMatch(/data: array \(5 items\) of \{/)
  const told = await agent.ask("execute", { title: "Overdue", expression: OVERDUE })
  expect(told).toMatch(/^The run finished\. The user has the result\.\n/)
  expect(await agent.ask("execute", { expression: "$error($string($demo__list_accounts({})))" })).toMatch(
    /^The query failed/,
  )
  expect(await agent.ask("execute", { expression: "$demo__list_accounts({}).accounts.saldo" })).toMatch(
    /empty[\s\S]*saldo/,
  )
  heardNothing(agent)

  const { body } = await blindfold.user("GET", "/state")
  const result = body.results.find((r: State["results"][number]) => r.id === runId(told))
  expect(result.value).toEqual({ "Fjord Lumen Ltd": 138350, "Osprey Mills": 47375.5 })
  expect(result.title).toBe("Overdue")
})

test("the agent key doesn't open the user's side", async () => {
  const blindfold = await startBlindfold({ servers: DEMO })
  const { agentKey } = blindfold.store
  const get = (headers: Record<string, string>) => fetch(`${blindfold.url}/api/state`, { headers })
  expect((await get({})).status).toBe(401)
  expect((await get({ authorization: `Bearer ${agentKey}` })).status).toBe(401)
  expect((await get({ cookie: `blindfold_session=${Date.now() + 1e6}.${agentKey}` })).status).toBe(401)
  const login = await fetch(`${blindfold.url}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: agentKey }),
  })
  expect(login.status).toBe(401)
  expect((await fetch(`${blindfold.url}/mcp`, { method: "POST" })).status).toBe(401)
})

test("requests from other sites are refused", async () => {
  const { url, cookie } = await startBlindfold()
  const response = await fetch(`${url}/api/results`, {
    method: "DELETE",
    headers: { cookie, origin: "https://evil.example" },
  })
  expect(response.status).toBe(403)
})

test("a client with MCP Apps shows the result inline", async () => {
  const blindfold = await startBlindfold({ servers: DEMO })
  const model = await httpAgent(blindfold)
  const view = await httpAgent(blindfold, UI) // A second connection, the way AgentPolyfill does it.

  const plain = await model.tools()
  expect(plain.map((x) => x.name)).toEqual(["execute", "inspect"])
  expect(await model.ask("show_result", { run: "run_0000000000000000" })).toMatch(/no such tool/)

  const told = await model.ask("execute", { expression: OVERDUE })
  const inView = await view.client.listTools()
  expect(inView.tools.find((x) => x.name === "show_result")?._meta?.ui).toEqual({ visibility: ["app"] })
  const shown = await view.client.callTool({ name: "show_result", arguments: { run: runId(told) } })
  expect(shown.structuredContent).toMatchObject({ value: { "Fjord Lumen Ltd": 138350 } })
  heardNothing(model)

  const uri = String((plain[0]._meta as { ui: { resourceUri: string } }).ui.resourceUri)
  const { contents } = await model.client.readResource({ uri })
  const html = "text" in contents[0] ? contents[0].text : ""
  expect(contents[0].mimeType).toBe("text/html;profile=mcp-app")
  const style = html.slice(0, html.indexOf("</style>"))
  expect(style, "the page loads nothing from outside").not.toMatch(/@import|url\((?!["']?data:)/)
  expect(html).not.toMatch(/<(script|link|img)[^>]+(src|href)=/)
  expect(html.length).toBeGreaterThan(50_000)
})

test("inline results can be turned off", async () => {
  const blindfold = await startBlindfold({ servers: DEMO, env: { BLINDFOLD_INLINE_RESULTS: "false" } })
  const agent = await httpAgent(blindfold, UI)
  const tools = await agent.tools()
  expect(tools.map((x) => x.name)).toEqual(["execute", "inspect"])
  expect(tools[0]._meta).toBe(undefined)
})

test("tools are turned on and off, and agents hear about it", async () => {
  const blindfold = await startBlindfold({ servers: DEMO })
  const agent = await httpAgent(blindfold)
  const describeExecute = async () => (await agent.tools())[0].description ?? ""
  await blindfold.user("PATCH", "/connections/demo", { tool: "send_report", on: true })
  await blindfold.user("PATCH", "/connections/demo", { tool: "list_accounts", on: false })
  const text = await describeExecute()
  expect(text).toMatch(/send_report/)
  expect(text).not.toMatch(/list_accounts/)
  const saved = JSON.parse(readFileSync(blindfold.store.configPath, "utf8"))
  expect(saved.mcpServers.demo).toEqual({ demo: true, allow: ["send_report"], deny: ["list_accounts"] })
})

test("results stay out of the data folder", async () => {
  const blindfold = await startBlindfold({ servers: DEMO })
  const agent = await httpAgent(blindfold)
  await agent.ask("execute", { expression: OVERDUE })
  const files =
    readFileSync(blindfold.store.configPath, "utf8") + readFileSync(blindfold.store.secretsPath, "utf8")
  for (const secret of SECRETS) expect(files).not.toContain(secret)
})

test("a hosted server doesn't take commands from the web page", async () => {
  const blindfold = await startBlindfold({ env: { BLINDFOLD_ALLOW_COMMANDS: "false" } })
  const { status, body } = await blindfold.user("POST", "/connections", {
    mcpServers: { x: { command: "ls" } },
  })
  expect(status).toBe(400)
  expect(body.error).toMatch(/BLINDFOLD_ALLOW_COMMANDS/)
})

test("the agent isn't told what a tool's error says", async () => {
  const servers = { files: { command: process.execPath, args: ["tests/fixture-server.ts"] } }
  const blindfold = await startBlindfold({ servers })
  const agent = await httpAgent(blindfold)
  const generic = /^\$files__fails failed: the tool reported an error\./
  expect(await agent.ask("inspect", { tool: "files__fails" })).toMatch(generic)
  expect(await agent.ask("execute", { expression: "$files__fails({})" })).toMatch(generic)
  expect(agent.heard.join()).not.toContain("Dana Levi")
  const details = blindfold.results.list.map((r) => r.detail)
  expect(details.length).toBe(2)
  for (const detail of details) expect(detail, "the user sees the reason").toMatch(/Dana Levi/)
})

test("a command doesn't inherit Blindfold's own variables", async () => {
  process.env.BLINDFOLD_TEST_SECRET = "x"
  onTestFinished(() => {
    delete process.env.BLINDFOLD_TEST_SECRET
  })
  const servers = {
    files: { command: process.execPath, args: ["tests/fixture-server.ts"], env: { MINE: "1" } },
  }
  const blindfold = await startBlindfold({ servers })
  const names = await blindfold.connections
    .tools()
    .find((x) => x.name === "files__environment")
    ?.call({})
  expect(names).toContain("MINE")
  expect(names).not.toContain("BLINDFOLD_TEST_SECRET")
})

test("a server that can't start says why", async () => {
  const servers = {
    broken: { command: process.execPath, args: ["-e", "console.error('no config'); process.exit(1)"] },
  }
  const blindfold = await startBlindfold({ servers })
  const [connection] = blindfold.connections.view()
  expect(connection.status).toBe("error")
  expect(String(connection.error)).toMatch(/no config/)
})

test("a client that starts with server/discover can fall back to initialize", async () => {
  const { url, store } = await startBlindfold()
  const response = await fetch(`${url}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${store.agentKey}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "server/discover", params: {} }),
  })
  expect(response.status).toBe(400)
  const { id, error } = await response.json()
  expect([id, error.code], "the error must carry the id of the request").toEqual([7, -32601])
})
