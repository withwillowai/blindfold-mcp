#!/usr/bin/env node
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { createApp } from "./app.ts"
import { readSettings, type Settings } from "./settings.ts"
import { bridge, probe } from "./stdio.ts"
import { Store } from "./store.ts"
import { VERSION } from "./version.ts"

const HELP = `Blindfold ${VERSION}: AI agents work with your data without seeing it.

Usage
  blindfold-mcp            Start Blindfold and open it in the browser
  blindfold-mcp stdio      Connect an agent that starts its MCP servers as a command
  blindfold-mcp open       Print the link that signs you in, and open it

Options
  --port <number>          Default 4321, or PORT
  --no-open                Don't open the browser
  --help, --version

Settings are environment variables: https://github.com/withwillowai/blindfold-mcp#settings`

const IDLE_MS = 30 * 60_000

function openBrowser(url: string) {
  const [command, args]: [string, string[]] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]]
  const child = spawn(command, args, { stdio: "ignore", detached: true })
  child.on("error", () => {}) // No browser here. The link is in the terminal.
  child.unref()
}

// The key is in the fragment, so it never reaches a server log.
const signInLink = (settings: Settings, store: Store) => `${settings.publicUrl}/#key=${store.userKey}`

async function start(settings: Settings, { open, stopWhenIdle }: { open: boolean; stopWhenIdle: boolean }) {
  const blindfold = await createApp(settings)
  const link = signInLink(settings, blindfold.store)
  const http = blindfold.app.listen(settings.port, settings.host)
  await new Promise<void>((resolve, reject) => {
    http.once("listening", () => resolve())
    http.once("error", reject)
  })

  console.log(`Blindfold ${VERSION} is running at ${settings.publicUrl}`)
  // A server's logs are often kept and shared, so the key stays out of them.
  if (settings.hosted)
    console.log("Sign in with your key: BLINDFOLD_KEY, or run `blindfold-mcp open` on this server.")
  else if (!stopWhenIdle) console.log(`Open it with this link, which signs you in:\n\n  ${link}\n`)
  if (open) openBrowser(link)
  blindfold.connections.start()

  let stopping = false
  const stop = async () => {
    if (stopping) process.exit(1)
    stopping = true
    http.close()
    await blindfold.close()
    process.exit(0)
  }
  process.on("SIGINT", stop)
  process.on("SIGTERM", stop)

  if (stopWhenIdle) {
    let idleSince = Date.now()
    setInterval(() => {
      if (!blindfold.isIdle()) idleSince = Date.now()
      else if (Date.now() - idleSince > IDLE_MS) stop()
    }, 15_000)
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: "string" },
      open: { type: "boolean" },
      // Written out, because parseArgs reads --no-… by itself only from Node.js 22.4.
      "no-open": { type: "boolean" },
      "stop-when-idle": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  })
  const command = positionals[0] ?? "start"
  if (values.help) return console.log(HELP)
  if (values.version) return console.log(VERSION)

  const settings = readSettings(process.env, values.port ? { port: Number(values.port) } : {})
  if (command === "stdio") return bridge(settings, fileURLToPath(import.meta.url))
  if (command === "open") {
    const link = signInLink(settings, new Store(settings))
    console.log(link)
    if (!values["no-open"]) openBrowser(link)
    return
  }
  if (command !== "start") throw new Error(`There is no command "${command}". See blindfold-mcp --help.`)

  const open = !values["no-open"] && (values.open ?? (!settings.hosted && !!process.stdout.isTTY))
  if (settings.port && (await probe(`http://127.0.0.1:${settings.port}`)) === "running") {
    const link = signInLink(settings, new Store(settings))
    console.log(`Blindfold is already running:\n\n  ${link}\n`)
    if (open) openBrowser(link)
    return
  }
  await start(settings, { open, stopWhenIdle: !!values["stop-when-idle"] })
}

main().catch((e: Error & { code?: string; port?: number }) => {
  console.error(
    e.code === "EADDRINUSE"
      ? `Port ${e.port} is used by another program. Choose one with --port.`
      : e.message,
  )
  process.exit(1)
})
