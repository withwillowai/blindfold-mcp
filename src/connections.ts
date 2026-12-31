// The MCP servers behind the blindfold: connecting, signing in, and deciding which tools a query may use.
import { EventEmitter } from "node:events"
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js"
import {
  type CallToolResult,
  type Tool as McpTool,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { aiTools } from "./ai.ts"
import { functionName } from "./core/check.ts"
import type { ToolInfo } from "./core/query.ts"
import { type Schema, schemaNames } from "./core/structure.ts"
import { createDemoServer } from "./demo.ts"
import type { Settings } from "./settings.ts"
import type { Store } from "./store.ts"
import { type OAuthOptions, UpstreamAuth } from "./upstream-auth.ts"
import { VERSION } from "./version.ts"

const CONNECT_TIMEOUT = 30_000

/** One entry of `mcpServers` in config.json. */
export interface Spec {
  url?: string
  headers?: Record<string, string>
  oauth?: OAuthOptions
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  demo?: boolean
  /** Tools that are on although they aren't marked read-only. */
  allow?: string[]
  /** Tools that are off although they are marked read-only. */
  deny?: string[]
  /** `fixed`: arguments must be written out in the query, so data can't travel to this server. */
  arguments?: "fixed" | "any"
  /** The field names that the agent may see. */
  names?: "all" | "documented" | string[]
}

type Status = "connecting" | "ready" | "sign-in" | "error"

interface Connection {
  name: string
  spec: Spec
  status: Status
  error?: string
  client?: Client
  auth?: UpstreamAuth
  tools: McpTool[]
  opening: Promise<void> | null
}

/** A tool as a function in a query. */
export interface Tool extends ToolInfo {
  about: string
  outputSchema?: Schema
  /** The only field names the agent may see, or null for all of them. */
  names: Set<string> | null
  call: (args: Record<string, unknown>) => Promise<unknown>
}

/** What the web page shows. Headers, variables and tokens stay on the server. */
export interface ConnectionView {
  name: string
  status: Status
  error?: string
  target: string
  arguments: "fixed" | "any"
  names: "all" | "documented" | string[]
  tools: { name: string; description: string; readOnly: boolean; on: boolean }[]
}

/** `${NAME}` in the configuration stands for an environment variable, so secrets can stay out of the file. */
export function expand<T>(value: T, env?: Record<string, string | undefined>): T
export function expand(value: unknown, env: Record<string, string | undefined> = process.env): unknown {
  if (typeof value === "string") {
    return value.replace(/\$\{(\w+)\}/g, (_, name: string) => {
      const found = env[name]
      if (found === undefined) throw new Error(`The environment variable ${name} isn't set.`)
      return found
    })
  }
  if (Array.isArray(value)) return value.map((x) => expand(x, env))
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v, env)]))
  return value
}

/** Only tools that read. Anything else could carry data out of a query. */
export const isOn = (spec: Spec, tool: McpTool): boolean =>
  !!spec.allow?.includes(tool.name) ||
  (tool.annotations?.readOnlyHint === true && !spec.deny?.includes(tool.name))

const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string")
const stringMap = (v: unknown) =>
  !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string")

/** Checks one entry of `mcpServers` and keeps only the fields Blindfold knows. */
export function checkSpec(name: string, input: unknown): Spec {
  const fail = (text: string) => {
    throw new Error(`${name}: ${text}`)
  }
  if (!/^[A-Za-z0-9][\w-]{0,39}$/.test(name))
    fail("a name has letters, digits, - and _, and at most 40 characters.")
  if (name.toLowerCase() === "ai") fail("this name is taken by the AI functions.")
  if (!input || typeof input !== "object") fail("the entry must be an object.")
  const {
    url,
    headers,
    oauth,
    command,
    args,
    env,
    cwd,
    demo,
    allow,
    deny,
    arguments: args_,
    names,
  } = input as Record<string, unknown>
  if ([url, command, demo].filter(Boolean).length !== 1) fail("give either a url or a command.")
  if (url && !(typeof url === "string" && /^https?:\/\//.test(url)))
    fail("the url must start with https:// or http://.")
  if (command && typeof command !== "string") fail("the command must be text.")
  if (cwd !== undefined && typeof cwd !== "string") fail("`cwd` must be text.")
  for (const [key, v] of Object.entries({ args, allow, deny }))
    if (v !== undefined && !strings(v)) fail(`\`${key}\` must be a list of texts.`)
  for (const [key, v] of Object.entries({ headers, env, oauth }))
    if (v !== undefined && !stringMap(v)) fail(`\`${key}\` must be an object of texts.`)
  if (args_ !== undefined && !["fixed", "any"].includes(args_ as string))
    fail('`arguments` must be "fixed" or "any".')
  if (names !== undefined && !["all", "documented"].includes(names as string) && !strings(names))
    fail('`names` must be "all", "documented" or a list.')
  return /** @type {Spec} */ (
    JSON.parse(
      JSON.stringify({
        url,
        headers,
        oauth,
        command,
        args,
        env,
        cwd,
        demo,
        allow,
        deny,
        arguments: args_,
        names,
      }),
    )
  )
}

export class Connections extends EventEmitter<{ change: [] }> {
  readonly #store: Store
  readonly #publicUrl: string
  readonly #all = new Map<string, Connection>()
  readonly #ai: Tool[]

  constructor(store: Store, { publicUrl }: Pick<Settings, "publicUrl">) {
    super()
    this.#store = store
    this.#publicUrl = publicUrl
    this.#ai = store.config.ai ? aiTools(store.config.ai) : []
    for (const [name, spec] of Object.entries(store.config.mcpServers)) this.#put(name, checkSpec(name, spec))
  }

  /** Connects everything at once. One slow or broken server doesn't hold up the others. */
  async start() {
    await Promise.all([...this.#all.keys()].map((name) => this.connect(name)))
  }

  async stop() {
    await Promise.all([...this.#all.values()].map((c) => this.#drop(c)))
  }

  #put(name: string, spec: Spec) {
    for (const other of this.#all.keys()) {
      if (other !== name && functionName(other) === functionName(name))
        throw new Error(`${name}: too close to the name "${other}".`)
    }
    this.#all.set(name, { name, spec, status: "connecting", tools: [], opening: null })
  }

  #get(name: string): Connection {
    const connection = this.#all.get(name)
    if (!connection) throw new Error(`There is no connection called "${name}".`)
    return connection
  }

  #save() {
    this.#store.config.mcpServers = Object.fromEntries([...this.#all].map(([name, c]) => [name, c.spec]))
    this.#store.saveConfig()
    this.emit("change")
  }

  async #drop(c: Connection) {
    const { client } = c
    c.client = undefined
    if (!client) return
    client.onclose = undefined
    await client.close().catch(() => {})
  }

  /** Takes entries in the usual `mcpServers` form. Returns their names. */
  add(servers: Record<string, unknown>): string[] {
    const checked = Object.entries(servers).map(([name, spec]) => [name, checkSpec(name, spec)] as const)
    if (!checked.length) throw new Error("There is no server in this configuration.")
    for (const [name] of checked)
      if (this.#all.has(name)) throw new Error(`There is already a connection called "${name}".`)
    const added: string[] = []
    try {
      for (const [name, spec] of checked) {
        this.#put(name, spec)
        added.push(name)
      }
    } catch (e) {
      for (const name of added) this.#all.delete(name)
      throw e
    }
    for (const name of added) delete this.#store.secrets.upstream[name]
    this.#save()
    return added
  }

  async remove(name: string) {
    const c = this.#get(name)
    this.#all.delete(name)
    delete this.#store.secrets.upstream[name]
    this.#store.saveSecrets()
    this.#save()
    await this.#drop(c)
  }

  update(name: string, patch: { tool?: string; on?: boolean; arguments?: unknown; names?: unknown }) {
    const c = this.#get(name)
    const spec: Omit<Spec, "arguments" | "names"> & { arguments?: unknown; names?: unknown } =
      structuredClone(c.spec)
    if (patch.tool !== undefined) {
      const tool = c.tools.find((t) => t.name === patch.tool)
      if (!tool) throw new Error("There is no such tool.")
      const without = (list?: string[]) => (list ?? []).filter((x) => x !== tool.name)
      const allow = without(spec.allow)
      const deny = without(spec.deny)
      const readOnly = tool.annotations?.readOnlyHint === true
      if (patch.on && !readOnly) allow.push(tool.name)
      if (!patch.on && readOnly) deny.push(tool.name)
      spec.allow = allow.length ? allow : undefined
      spec.deny = deny.length ? deny : undefined
    }
    if (patch.arguments !== undefined) spec.arguments = patch.arguments
    if (patch.names !== undefined) spec.names = patch.names
    c.spec = checkSpec(name, spec)
    this.#save()
  }

  /** Never rejects: the outcome is in the connection's `status` and `error`. */
  connect(name: string): Promise<void> {
    const c = this.#get(name)
    c.opening ??= this.#open(c).finally(() => {
      c.opening = null
      this.emit("change")
    })
    return c.opening
  }

  async #open(c: Connection) {
    await this.#drop(c)
    c.status = "connecting"
    c.error = undefined
    this.emit("change")
    let stderr = ""
    const client = new Client({ name: "blindfold", version: VERSION })
    try {
      const transport = await this.#transport(c)
      if (transport instanceof StdioClientTransport) {
        transport.stderr?.on("data", (chunk) => {
          stderr = (stderr + chunk).slice(-600)
        })
      }
      await client.connect(transport, { timeout: CONNECT_TIMEOUT })
      const tools = await listTools(client)
      if (this.#all.get(c.name) !== c) return void (await client.close())
      c.tools = tools
      c.client = client
      c.status = "ready"
      client.onclose = () => {
        c.client = undefined
        c.status = "error"
        c.error = "The server closed the connection."
        this.emit("change")
      }
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        c.tools = await listTools(client).catch(() => c.tools)
        this.emit("change")
      })
    } catch (e) {
      await client.close().catch(() => {})
      const signIn = e instanceof UnauthorizedError && c.auth?.authorizationUrl
      c.status = signIn ? "sign-in" : "error"
      c.error = signIn ? undefined : [(e as Error).message, stderr.trim()].filter(Boolean).join("\n")
    }
  }

  async #transport(c: Connection): Promise<Transport> {
    if (c.spec.demo) {
      const [ours, theirs] = InMemoryTransport.createLinkedPair()
      await createDemoServer().connect(theirs)
      return ours
    }
    const spec = expand(c.spec)
    if (spec.command) {
      // The child gets a short list of safe variables plus its own, not Blindfold's keys.
      return new StdioClientTransport({
        command: spec.command,
        args: spec.args,
        cwd: spec.cwd,
        env: { ...getDefaultEnvironment(), ...spec.env },
        stderr: "pipe",
      })
    }
    const signsItself = Object.keys(spec.headers ?? {}).some((h) => h.toLowerCase() === "authorization")
    c.auth = signsItself
      ? undefined
      : new UpstreamAuth(this.#store, c.name, { url: String(spec.url), oauth: spec.oauth }, this.#publicUrl)
    return new StreamableHTTPClientTransport(new URL(String(spec.url)), {
      requestInit: { headers: spec.headers },
      fetch: c.auth?.fetch,
    })
  }

  /** Starts a sign-in. Returns the address to send the user to, or nothing when none is needed. */
  async signIn(name: string): Promise<string | undefined> {
    const c = this.#get(name)
    await this.connect(name)
    return c.status === "sign-in" ? c.auth?.authorizationUrl : undefined
  }

  /** Finishes the sign-in that `state` belongs to. */
  async finishSignIn(state: string, code: string) {
    const c = [...this.#all.values()].find((x) => x.auth?.pendingState && x.auth.pendingState === state)
    if (!c?.auth) throw new Error("This sign-in has expired. Start it again from the Connections page.")
    await c.auth.finish(code)
    await this.connect(c.name)
    return c.name
  }

  /** Every function a query can use. */
  tools(): Tool[] {
    const out: Tool[] = []
    for (const c of this.#all.values()) {
      if (c.status !== "ready") continue
      for (const t of c.tools) {
        if (!isOn(c.spec, t)) continue
        const { names } = c.spec
        const limited = names === "documented" || Array.isArray(names)
        out.push({
          name: `${c.name}__${t.name}`,
          about: t.description ?? "",
          inputSchema: t.inputSchema as Schema,
          outputSchema: t.outputSchema as Schema | undefined,
          fixed: c.spec.arguments ? c.spec.arguments === "fixed" : !!c.spec.url,
          names: limited
            ? new Set([
                ...schemaNames(t.outputSchema as Schema | undefined),
                ...(Array.isArray(names) ? names : []),
              ])
            : null,
          call: (args) => this.#call(c, t.name, args),
        })
      }
    }
    return [...out, ...this.#ai]
  }

  async #call(c: Connection, tool: string, args: Record<string, unknown>) {
    const once = async () => {
      if (!c.client) await this.connect(c.name)
      if (!c.client)
        throw new Error(
          c.status === "sign-in" ? `${c.name} needs you to sign in again.` : (c.error ?? "Not connected."),
        )
      return (await c.client.callTool({ name: tool, arguments: args })) as CallToolResult
    }
    let result: CallToolResult
    try {
      result = await once()
    } catch (e) {
      if (e instanceof UnauthorizedError) {
        c.status = "sign-in"
        this.emit("change")
        throw new Error(`${c.name} needs you to sign in again.`)
      }
      // The server restarted and forgot this session. These tools only read, so a second try is safe.
      if ((e as { code?: unknown }).code !== 404 && c.client) throw e
      await this.connect(c.name)
      result = await once()
    }
    return dataOf(result)
  }

  view(): ConnectionView[] {
    return [...this.#all.values()].map((c) => ({
      name: c.name,
      status: c.status,
      error: c.error,
      target: c.spec.demo
        ? "Built-in demo data"
        : (c.spec.url ?? [c.spec.command, ...(c.spec.args ?? [])].join(" ")),
      arguments: c.spec.arguments ?? (c.spec.url ? "fixed" : "any"),
      names: c.spec.names ?? "all",
      tools: c.tools.map((t) => ({
        name: t.name,
        description: t.description ?? "",
        readOnly: t.annotations?.readOnlyHint === true,
        on: isOn(c.spec, t),
      })),
    }))
  }
}

async function listTools(client: Client): Promise<McpTool[]> {
  const tools: McpTool[] = []
  let cursor: string | undefined
  do {
    const page = await client.listTools({ cursor })
    tools.push(...page.tools)
    cursor = page.nextCursor
  } while (cursor)
  return tools
}

/** The data in a tool result: its structured content, or its text, parsed when it is JSON. */
function dataOf(result: CallToolResult): unknown {
  const texts = (result.content ?? []).filter((x) => x.type === "text").map((x) => x.text)
  if (result.isError) throw new Error(texts.join("\n") || "The tool reported an error without a message.")
  if (result.structuredContent) return result.structuredContent
  const values = texts.map((text) => {
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  })
  return values.length === 1 ? values[0] : values
}
