// The HTTP side: /mcp for agents, and the web page with its API for the user. The two have separate keys.
import { createHmac, randomUUID } from "node:crypto"
import { extname } from "node:path"
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js"
import { mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js"
import express, { type NextFunction, type Request, type Response } from "express"
import { rateLimit } from "express-rate-limit"
import { AgentAuth } from "./agent-auth.ts"
import { Connections, type ConnectionView } from "./connections.ts"
import { createGateway } from "./gateway.ts"
import { type Result, Results } from "./results.ts"
import type { Settings } from "./settings.ts"
import { Store, sameSecret } from "./store.ts"
import { uiFiles } from "./ui-files.ts"
import { VERSION } from "./version.ts"

const COOKIE = "blindfold_session"
const SESSION_DAYS = 30
const MCP_IDLE_MS = 12 * 3600_000

const PAGE_HEADERS = {
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
}

/** What the web page knows. */
export interface State {
  version: string
  hosted: boolean
  allowCommands: boolean
  results: Result[]
  connections: ConnectionView[]
  agents: { url: string; key: string; connected: number; approved: { id: string; name: string }[] }
}

interface Session {
  transport: StreamableHTTPServerTransport
  server: ReturnType<typeof createGateway>
  owner: string
  used: number
}

export async function createApp(settings: Settings) {
  const ui = await uiFiles()
  const resultPage = String(ui.get("result.html"))
  const store = new Store(settings)
  const results = new Results()
  const connections = new Connections(store, settings)
  const agentAuth = new AgentAuth(store, `${settings.publicUrl}/mcp`)
  const app = express()
  app.disable("x-powered-by")
  // Behind a proxy, the address of the visitor is in a header. The OAuth rate limits need it.
  if (settings.hosted) app.set("trust proxy", 1)

  app.get(
    "/healthz",
    (_req, res) => void res.json({ name: "blindfold-mcp", version: VERSION, pid: process.pid }),
  )

  // Other names for this address mean that a web page is trying to reach it through DNS rebinding.
  const publicHost = new URL(settings.publicUrl).hostname
  app.use((req, res, next) => {
    const allowed =
      req.hostname === publicHost || (!settings.hosted && ["localhost", "127.0.0.1"].includes(req.hostname))
    if (allowed) next()
    else
      res
        .status(421)
        .json({ error: `This server answers to ${publicHost} only. Check BLINDFOLD_PUBLIC_URL.` })
  })

  // ── Agents ────────────────────────────────────────────────────────────────

  app.use(
    mcpAuthRouter({
      provider: agentAuth,
      issuerUrl: new URL(settings.publicUrl),
      resourceServerUrl: new URL(`${settings.publicUrl}/mcp`),
      resourceName: "Blindfold",
    }),
  )

  const sessions = new Map<string, Session>()
  const bearer = requireBearerAuth({
    verifier: agentAuth,
    resourceMetadataUrl: `${settings.publicUrl}/.well-known/oauth-protected-resource/mcp`,
  })

  app.all("/mcp", bearer, express.json({ limit: "1mb" }), async (req, res) => {
    const owner = String(req.auth?.clientId)
    const id = req.headers["mcp-session-id"]
    const session = typeof id === "string" ? sessions.get(id) : undefined
    if (session && session.owner === owner) {
      session.used = Date.now()
      return session.transport.handleRequest(req, res, req.body)
    }
    if (id || req.method !== "POST" || !isInitializeRequest(req.body)) {
      // Newer clients first ask in a way this revision doesn't know (server/discover). They fall back to
      // initialize when the error carries the id of their request.
      const error = id
        ? { code: -32001, message: "Session not found" }
        : { code: -32601, message: "Method not found: start with initialize" }
      return void res.status(id ? 404 : 400).json({ jsonrpc: "2.0", error, id: req.body?.id ?? null })
    }
    const server = createGateway({ connections, results, settings, resultPage })
    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (newId) => {
        sessions.set(newId, { transport, server, owner, used: Date.now() })
        notify()
      },
    })
    transport.onclose = () => {
      if (transport.sessionId && sessions.delete(transport.sessionId)) notify()
    }
    await server.connect(transport)
    return transport.handleRequest(req, res, req.body)
  })

  const sweep = setInterval(() => {
    for (const s of sessions.values()) if (Date.now() - s.used > MCP_IDLE_MS) s.transport.close()
  }, 60_000).unref()

  // ── The user's session: a signed cookie that scripts can't read ───────────

  const sign = (expires: number | string) =>
    createHmac("sha256", store.userKey).update(`session:${expires}`).digest("base64url")
  const signedIn = (req: Request) => {
    const cookie = (req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))
    const [expires, signature] = (cookie ?? "").slice(COOKIE.length + 1).split(".")
    return Number(expires) > Date.now() && sameSecret(signature ?? "", sign(expires))
  }
  const cookieOptions = {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: settings.publicUrl.startsWith("https:"),
    path: "/",
  }

  const api = express.Router()
  api.use((req, res, next) => {
    res.set("cache-control", "no-store")
    // SameSite covers this already. The check also stops other pages on the same site.
    const { origin } = req.headers
    if (origin && ![settings.publicUrl, `${req.protocol}://${req.headers.host}`].includes(origin)) {
      return void res.status(403).json({ error: "This request came from another site." })
    }
    next()
  })
  api.use(express.json({ limit: "1mb" }))

  const loginLimit = rateLimit({
    windowMs: 60_000,
    limit: 10,
    skipSuccessfulRequests: true,
    message: { error: "Too many tries. Wait a minute." },
  })
  api.post("/login", loginLimit, (req, res) => {
    if (!sameSecret(req.body?.key ?? "", store.userKey)) {
      return void res.status(401).json({ error: "That isn't the right key." })
    }
    const expires = Date.now() + SESSION_DAYS * 86_400_000
    res.cookie(COOKIE, `${expires}.${sign(expires)}`, { ...cookieOptions, maxAge: SESSION_DAYS * 86_400_000 })
    res.json({ ok: true })
  })

  api.use((req, res, next) => {
    if (signedIn(req)) next()
    else res.status(401).json({ error: "Sign in first." })
  })

  api.post("/logout", (_req, res) => {
    res.clearCookie(COOKIE, cookieOptions)
    res.json({ ok: true })
  })

  // ── What the web page reads ───────────────────────────────────────────────

  api.get("/state", (_req, res) => {
    const state: State = {
      version: VERSION,
      hosted: settings.hosted,
      allowCommands: settings.allowCommands,
      results: results.list,
      connections: connections.view(),
      agents: {
        url: `${settings.publicUrl}/mcp`,
        key: store.agentKey,
        connected: sessions.size,
        approved: agentAuth.approved(),
      },
    }
    res.json(state)
  })

  const watchers = new Set<Response>()
  let queued = false
  /** Tells open pages to read the state again. Several changes at once become one message. */
  function notify() {
    if (queued) return
    queued = true
    setTimeout(() => {
      queued = false
      for (const res of watchers) res.write("data: change\n\n")
    }, 30).unref()
  }
  results.on("change", notify)
  connections.on("change", () => {
    notify()
    for (const { server } of sessions.values()) server.sendToolListChanged().catch(() => {})
  })

  api.get("/events", (req, res) => {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    })
    res.write("retry: 2000\n\n")
    watchers.add(res)
    const beat = setInterval(() => res.write(": still here\n\n"), 25_000)
    req.on("close", () => {
      clearInterval(beat)
      watchers.delete(res)
    })
  })

  // ── What the web page changes ─────────────────────────────────────────────

  const done = (res: Response, more = {}) => void res.json({ ok: true, ...more })

  api.post("/connections", (req, res) => {
    const servers: Record<string, { command?: unknown } | null> = req.body?.mcpServers ?? {}
    if (!settings.allowCommands && Object.values(servers).some((s) => s?.command)) {
      throw new Error("Commands are off on this server. Set BLINDFOLD_ALLOW_COMMANDS=true to allow them.")
    }
    const added = connections.add(servers)
    for (const name of added) connections.connect(name)
    done(res, { added })
  })
  api.patch("/connections/:name", (req, res) => {
    const { tool, on, arguments: args, names } = req.body ?? {}
    connections.update(req.params.name, { tool, on, arguments: args, names })
    done(res)
  })
  api.delete("/connections/:name", async (req, res) => {
    await connections.remove(req.params.name)
    done(res)
  })
  api.post("/connections/:name/connect", async (req, res) => {
    done(res, { signIn: await connections.signIn(req.params.name) })
  })

  api.delete("/results", (_req, res) => {
    results.remove()
    done(res)
  })
  api.delete("/results/:id", (req, res) => {
    results.remove(req.params.id)
    done(res)
  })

  api.get("/approvals/:id", (req, res) => void res.json(agentAuth.describeApproval(req.params.id)))
  api.post("/approvals/:id", (req, res) => {
    done(res, { redirect: agentAuth.decide(req.params.id, req.body?.allow === true) })
    notify()
  })
  api.post("/agents/key", (_req, res) => {
    store.rotateAgentKey()
    for (const s of [...sessions.values()]) if (s.owner === "agent-key") s.transport.close()
    done(res)
    notify()
  })
  api.delete("/agents/:id", (req, res) => {
    agentAuth.forget(req.params.id)
    for (const s of [...sessions.values()]) if (s.owner === req.params.id) s.transport.close()
    done(res)
    notify()
  })

  api.use((_req, res) => void res.status(404).json({ error: "There is no such address." }))
  app.use("/api", api)

  // ── Pages ─────────────────────────────────────────────────────────────────

  // The service sends the user back here after a sign-in. `state` ties it to the one the user started.
  app.get("/oauth/callback", async (req, res) => {
    const { state, code, error, error_description } = req.query
    const back = (problem: string) =>
      res.redirect(302, problem ? `/connections?problem=${encodeURIComponent(problem)}` : "/connections")
    if (error) return back(`The service answered: ${error_description || error}`)
    try {
      await connections.finishSignIn(String(state ?? ""), String(code ?? ""))
      back("")
    } catch (e) {
      back((e as Error).message)
    }
  })

  app.use((_req, res, next) => {
    res.set(PAGE_HEADERS)
    next()
  })
  app.get("/ui/:file", (req, res, next) => {
    const content = ui.get(req.params.file)
    if (content) res.type(extname(req.params.file)).send(content)
    else next()
  })
  app.get(
    ["/", "/connections", "/agents", "/r/:id", "/approve/:id"],
    (_req, res) => void res.type("html").send(ui.get("index.html")),
  )

  app.use((_req, res) => void res.status(404).type("text").send("Not found"))
  app.use((error: Error & { status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error)
    res.status(error.status ?? 400).json({ error: error.message })
  })

  return {
    app,
    store,
    connections,
    results,
    /** Nobody is connected: no agent and no open page. */
    isIdle: () => !sessions.size && !watchers.size,
    async close() {
      clearInterval(sweep)
      for (const res of watchers) res.end()
      await Promise.all([...sessions.values()].map((s) => s.transport.close()))
      await connections.stop()
    },
  }
}
