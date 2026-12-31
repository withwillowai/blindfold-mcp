// The web page: results, connections and agents. It has no framework: every page is a function that returns
// elements, and `draw` puts them on the screen again whenever the server says that something changed.
import type { State } from "../app.ts"
import type { ConnectionView } from "../connections.ts"
import type { Result } from "../results.ts"
import { type Child, flat, h, type Props, showResult, toCsv } from "./view.ts"

const root = document.getElementById("root") as HTMLElement
const bar = document.getElementById("bar") as HTMLElement
const noticeBox = document.getElementById("notice") as HTMLElement
const dialog = document.getElementById("dialog") as HTMLDialogElement

let state: State
let signedIn = false
/** Connections whose details are open, so that they stay open when the page is drawn again. */
const opened = new Set<string>()

const PRESETS = [
  { name: "notion", label: "Notion", url: "https://mcp.notion.com/mcp" },
  { name: "linear", label: "Linear", url: "https://mcp.linear.app/mcp" },
  { name: "sentry", label: "Sentry", url: "https://mcp.sentry.dev/mcp" },
  { name: "stripe", label: "Stripe", url: "https://mcp.stripe.com" },
]

// ── Talking to the server ───────────────────────────────────────────────────

class ApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await response.json().catch(() => ({ error: `The server answered ${response.status}.` }))
  if (!response.ok) throw new ApiError(data.error, response.status)
  return data
}

let noticeTimer: ReturnType<typeof setTimeout>
function notice(text: string) {
  noticeBox.textContent = text
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => {
    noticeBox.textContent = ""
  }, 6000)
}

/** Runs an action and shows its error, if any. */
const attempt = (action: () => unknown) => async () => {
  try {
    await action()
  } catch (e) {
    notice((e as Error).message)
  }
}

const button = (label: Child, action: () => unknown, kind?: string) =>
  h("button", { type: "button", class: kind, onclick: attempt(action) }, label)

function copyButton(text: string) {
  const b = button(
    "Copy",
    async () => {
      await navigator.clipboard.writeText(text)
      b.textContent = "Copied"
      setTimeout(() => {
        b.textContent = "Copy"
      }, 1500)
    },
    "quiet",
  )
  return b
}

const code = (text: string) => h("div", { class: "code" }, h("pre", null, text), copyButton(text))
const guide = () => h("img", { class: "guide", src: "/ui/guide.webp", alt: "", width: 456, height: 943 })

// ── Navigation ──────────────────────────────────────────────────────────────

function go(path: string) {
  history.pushState(null, "", path)
  draw()
  scrollTo(0, 0)
}

const link = (path: string, label: Child, props: Props = {}) =>
  h(
    "a",
    {
      href: path,
      ...props,
      onclick: (event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return
        event.preventDefault()
        go(path)
      },
    },
    label,
  )

function drawBar() {
  const { pathname } = location
  const at = pathname.startsWith("/r/") ? "/" : pathname
  const item = (path: string, label: string) =>
    link(path, label, { "aria-current": at === path ? "page" : undefined })
  const signOut = async () => {
    await api("POST", "/logout")
    location.assign("/")
  }
  const brand = [h("img", { src: "/ui/mark.webp", alt: "", width: 34, height: 34 }), "Blindfold"]
  bar.replaceChildren(
    ...flat([
      link("/", brand, { class: "brand" }),
      signedIn && [
        h(
          "nav",
          { "aria-label": "Main" },
          item("/", "Results"),
          item("/connections", "Connections"),
          item("/agents", "Agents"),
        ),
        button("Sign out", signOut, "quiet"),
      ],
    ]),
  )
}

// ── Results ─────────────────────────────────────────────────────────────────

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }))
  const file = `${name.replace(/[^\w-]+/g, "-").toLowerCase() || "result"}.csv`
  h("a", { href: url, download: file }).click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function resultCard(result: Result) {
  const csv = result.ok ? toCsv(result.value) : undefined
  const time = new Date(result.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
  const remove = async () => {
    await api("DELETE", `/results/${result.id}`)
    if (location.pathname !== "/") go("/")
  }
  return h(
    "article",
    { id: result.id },
    h(
      "header",
      null,
      h("h2", null, link(`/r/${result.id}`, result.title)),
      h("time", { datetime: result.at }, time),
      csv !== undefined && button("CSV", () => download(result.title, csv), "quiet"),
      button("Delete", remove, "quiet"),
    ),
    showResult(result),
  )
}

function firstSteps() {
  const ready = state.connections.some((c) => c.status === "ready")
  const step = (done: boolean, title: string, text: string, ...actions: Child[]) =>
    h(
      "li",
      { class: done ? "done" : undefined },
      h("div", null, h("h2", null, title), h("p", null, text)),
      !done && actions.length > 0 && h("div", { class: "row" }, actions),
    )
  return h(
    "section",
    { class: "welcome" },
    h(
      "div",
      { class: "words" },
      h("h1", null, "Your agent does the work. Only you see the data."),
      h(
        "ol",
        { class: "steps" },
        step(
          ready,
          "Connect your data",
          "Add an MCP server, or start with made-up company financials.",
          button("Use demo data", addDemo, "arrow"),
          button("Add a connection", () => addDialog(), "secondary"),
        ),
        step(
          state.agents.connected > 0,
          "Connect your agent",
          "Claude Code, Cursor, or anything else that speaks MCP.",
          link("/agents", "See how", { class: ready ? "button arrow" : "button secondary" }),
        ),
        step(
          false,
          "Ask a question",
          "Try “How much is overdue per customer?” The answer appears here, and the agent never gets it.",
        ),
      ),
    ),
    h("div", { class: "scene", "aria-hidden": "true" }, guide()),
  )
}

function resultsPage(): Child[] {
  const id = /^\/r\/(\w+)$/.exec(location.pathname)?.[1]
  if (id) {
    const result = state.results.find((r) => r.id === id)
    if (result) return [resultCard(result), h("p", null, link("/", "All results"))]
    return [
      h(
        "section",
        null,
        h("h1", null, "This result is gone"),
        h(
          "p",
          null,
          "Results live in memory only. Blindfold keeps the last 50 until it stops. Ask your agent to run the query again.",
        ),
        link("/", "All results"),
      ),
    ]
  }
  if (!state.results.length) return [firstSteps()]
  return [
    h(
      "div",
      { class: "title" },
      h("h1", null, "Results"),
      button("Delete all", () => api("DELETE", "/results"), "quiet"),
    ),
    state.results.map(resultCard),
  ]
}

// ── Connections ─────────────────────────────────────────────────────────────

const STATUS = {
  ready: "Connected",
  connecting: "Connecting…",
  "sign-in": "Sign-in needed",
  error: "Not connected",
}

const pathOf = (name: string) => `/connections/${encodeURIComponent(name)}`

async function connect(name: string) {
  const { signIn } = await api<{ signIn?: string }>("POST", `${pathOf(name)}/connect`)
  if (signIn) location.assign(signIn)
}

async function addDemo() {
  if (!state.connections.some((c) => c.name === "demo"))
    await api("POST", "/connections", { mcpServers: { demo: { demo: true } } })
  go("/connections")
}

function choice(
  label: string,
  value: string,
  options: [string, string][],
  change: (value: string) => unknown,
) {
  const select = h(
    "select",
    { onchange: () => attempt(() => change(select.value))() },
    options.map(([v, text]) => h("option", { value: v, selected: v === value }, text)),
  )
  return h("label", { class: "choice" }, label, select)
}

function toolRow(connection: string, tool: ConnectionView["tools"][number]) {
  const question = `“${tool.name}” isn't marked read-only.\n\nTurn it on only if you know that it just reads. A tool that writes or sends could carry data out of a query.`
  const change = attempt(async () => {
    if (input.checked && !tool.readOnly && !confirm(question)) {
      input.checked = false
      return
    }
    await api("PATCH", pathOf(connection), { tool: tool.name, on: input.checked })
  })
  const input = h("input", { type: "checkbox", role: "switch", checked: tool.on, onchange: change })
  return h(
    "li",
    null,
    h(
      "label",
      null,
      input,
      h(
        "span",
        { class: "tool" },
        h("code", null, tool.name),
        !tool.readOnly && h("span", { class: "tag" }, "not marked read-only"),
        h("small", null, tool.description.split("\n")[0]),
      ),
    ),
  )
}

function connectionRow(c: ConnectionView) {
  const on = c.tools.filter((t) => t.on).length
  const custom = Array.isArray(c.names)
  const change = (patch: object) => api("PATCH", pathOf(c.name), patch)
  const remove = async () => {
    if (confirm(`Remove ${c.name}? This also deletes its saved sign-in.`)) await api("DELETE", pathOf(c.name))
  }
  const row = h(
    "details",
    {
      class: "connection",
      open: opened.has(c.name),
      ontoggle: () => (row.open ? opened.add(c.name) : opened.delete(c.name)),
    },
    h(
      "summary",
      null,
      h("span", { class: `dot ${c.status}`, "aria-hidden": "true" }),
      h("span", { class: "who" }, h("strong", null, c.name), h("small", null, c.target)),
      h(
        "span",
        { class: "status" },
        c.status === "ready" ? `${on} of ${c.tools.length} tools on` : STATUS[c.status],
      ),
      c.status === "sign-in" && button("Sign in", () => connect(c.name)),
      c.status === "error" && button("Try again", () => connect(c.name), "secondary"),
    ),
    h(
      "div",
      { class: "inside" },
      c.error && h("pre", { class: "failure" }, c.error),
      c.tools.length > 0 &&
        h(
          "ul",
          { class: "tools" },
          c.tools.map((t) => toolRow(c.name, t)),
        ),
      h(
        "div",
        { class: "row" },
        choice(
          "Arguments",
          c.arguments,
          [
            ["fixed", "Fixed values only"],
            ["any", "Any value"],
          ],
          (v) => change({ arguments: v }),
        ),
        choice(
          "Field names",
          custom ? "list" : String(c.names),
          [
            ["all", "Agent sees all"],
            ["documented", "Only documented ones"],
            ...(custom ? [["list", "The list in config.json"] as [string, string]] : []),
          ],
          (v) => v !== "list" && change({ names: v }),
        ),
        button("Reconnect", () => connect(c.name), "quiet"),
        button("Remove", remove, "quiet danger"),
      ),
      h(
        "p",
        { class: "hint" },
        "“Fixed values only” stops a query from sending data from one service to another in the arguments of a call.",
      ),
    ),
  )
  return row
}

function connectionsPage(): Child[] {
  const { connections } = state
  return [
    h(
      "div",
      { class: "title" },
      h("h1", null, "Connections"),
      connections.length > 0 && button("Add a connection", () => addDialog()),
    ),
    connections.length > 0
      ? h("div", { class: "list" }, connections.map(connectionRow))
      : h(
          "section",
          null,
          h("p", null, "Add the MCP servers that your agent should use without seeing their data."),
          h(
            "div",
            { class: "row" },
            button("Add a connection", () => addDialog(), "arrow"),
            button("Use demo data", addDemo, "secondary"),
          ),
        ),
  ]
}

// ── Adding a connection ─────────────────────────────────────────────────────

function field(label: string, props: Props, hint?: string) {
  const control = props.rows ? h("textarea", { spellcheck: "false", ...props }) : h("input", props)
  return h("label", { class: "field" }, label, control, hint && h("small", null, hint))
}

/** Splits a command line into words. Quotes keep spaces together. */
const words = (line: string) =>
  [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3])

function pairs(text: string, separator: string): Record<string, string> | undefined {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
  if (!lines.length) return undefined
  return Object.fromEntries(
    lines.map((line) => {
      const at = line.indexOf(separator)
      if (at < 1) throw new Error(`“${line}” should look like NAME${separator} value.`)
      return [line.slice(0, at).trim(), line.slice(at + 1).trim()]
    }),
  )
}

type Kind = "url" | "command" | "json"

/** Turns the form into entries of `mcpServers`. The server checks them. */
function readForm(kind: Kind, form: HTMLFormElement): unknown {
  const data = new FormData(form)
  const text = (name: string) => String(data.get(name) ?? "").trim()
  if (kind === "json") {
    const parsed = JSON.parse(text("json"))
    return parsed.mcpServers ?? parsed.servers ?? parsed
  }
  if (kind === "command") {
    const [command, ...args] = words(text("command"))
    return { [text("name")]: { command, args, env: pairs(text("env"), "=") } }
  }
  const oauth = Object.fromEntries(
    ["clientId", "clientSecret", "scope"].map((k) => [k, text(k)]).filter(([, v]) => v),
  )
  return {
    [text("name")]: {
      url: text("url"),
      headers: pairs(text("headers"), ":"),
      oauth: Object.keys(oauth).length ? oauth : undefined,
    },
  }
}

function formFields(kind: Kind): Child[] {
  const name = field("Name", {
    name: "name",
    required: true,
    pattern: "[A-Za-z0-9][A-Za-z0-9_\\-]*",
    placeholder: "crm",
  })
  if (kind === "json")
    return [
      field(
        "Configuration",
        {
          name: "json",
          rows: 10,
          required: true,
          placeholder: '{ "mcpServers": { "crm": { "url": "https://example.com/mcp" } } }',
        },
        "Paste the mcpServers block that your agent has now.",
      ),
    ]
  if (kind === "command")
    return [
      field(
        "Command",
        { name: "command", required: true, placeholder: "npx -y @example/mcp-server" },
        "Runs on the computer where Blindfold runs.",
      ),
      name,
      field(
        "Environment variables",
        { name: "env", rows: 2, placeholder: "API_KEY=${CRM_API_KEY}" },
        "One per line. ${NAME} stands for a variable of Blindfold itself.",
      ),
    ]
  const address = field(
    "Address",
    { name: "url", type: "url", required: true, placeholder: "https://example.com/mcp" },
    "If the server wants a sign-in, you do that in the next step.",
  )
  const fill = (preset: (typeof PRESETS)[number]) => {
    for (const [label, value] of [
      [name, preset.name],
      [address, preset.url],
    ] as const)
      (label.querySelector("input") as HTMLInputElement).value = value
  }
  return [
    h(
      "div",
      { class: "row presets" },
      PRESETS.map((p) => button(p.label, () => fill(p), "secondary")),
    ),
    address,
    name,
    h(
      "details",
      null,
      h("summary", null, "Advanced"),
      field(
        "Headers",
        { name: "headers", rows: 2, placeholder: "Authorization: Bearer ${CRM_TOKEN}" },
        "One per line. ${NAME} stands for an environment variable.",
      ),
      field(
        "OAuth client ID",
        { name: "clientId" },
        `Only for services without automatic registration. Callback: ${new URL(state.agents.url).origin}/oauth/callback`,
      ),
      field("OAuth client secret", { name: "clientSecret", type: "password", autocomplete: "off" }),
      field("OAuth scopes", { name: "scope" }),
    ),
  ]
}

function addDialog(kind: Kind = "url") {
  const kinds: [Kind, string][] = [
    ["url", "Web address"],
    ...(state.allowCommands ? [["command", "Command"] as [Kind, string]] : []),
    ["json", "JSON"],
  ]
  const error = h("p", { class: "failure", role: "alert", hidden: true })
  const submit = async () => {
    error.hidden = true
    try {
      const { added } = await api<{ added: string[] }>("POST", "/connections", {
        mcpServers: readForm(kind, form),
      })
      dialog.close()
      for (const name of added) opened.add(name)
      go("/connections")
    } catch (e) {
      error.textContent = (e as Error).message
      error.hidden = false
    }
  }
  const form = h(
    "form",
    {
      onsubmit: (event) => {
        event.preventDefault()
        submit()
      },
    },
    h("h2", { id: "dialog-title" }, "Add a connection"),
    h(
      "div",
      { class: "tabs" },
      kinds.map(([k, label]) =>
        h(
          "button",
          { type: "button", "aria-pressed": String(k === kind), onclick: () => addDialog(k) },
          label,
        ),
      ),
    ),
    formFields(kind),
    error,
    h(
      "div",
      { class: "row end" },
      button("Cancel", () => dialog.close(), "quiet"),
      h("button", null, "Add"),
    ),
  )
  dialog.replaceChildren(form)
  if (!dialog.open) dialog.showModal()
}

// ── Agents ──────────────────────────────────────────────────────────────────

function agentsPage(): Child[] {
  const { url, key, approved, connected } = state.agents
  const { hosted } = state
  const json = (server: unknown) => JSON.stringify({ mcpServers: { blindfold: server } }, null, 2)
  const claude = hosted
    ? `claude mcp add --transport http blindfold ${url} \\\n  --header "Authorization: Bearer ${key}"`
    : "claude mcp add blindfold -- npx -y blindfold-mcp stdio"
  const others = hosted
    ? json({ url, headers: { Authorization: `Bearer ${key}` } })
    : json({ command: "npx", args: ["-y", "blindfold-mcp", "stdio"] })
  const forget = async (agent: { id: string; name: string }) => {
    if (confirm(`Remove access for ${agent.name}?`))
      await api("DELETE", `/agents/${encodeURIComponent(agent.id)}`)
  }
  const replaceKey = async () => {
    const question =
      "Replace the agent key? Agents that use the current one stop working until you update them."
    if (confirm(question)) await api("POST", "/agents/key")
  }

  return [
    h(
      "div",
      { class: "title" },
      h("h1", null, "Agents"),
      h("span", { class: "status" }, connected ? `${connected} connected now` : "None connected now"),
    ),
    h(
      "section",
      { class: "note" },
      h("h2", null, "Take away the direct route"),
      h(
        "p",
        null,
        "Remove your original MCP servers from the agent. As long as they're there, it can call them directly and see everything.",
      ),
    ),
    h("section", null, h("h2", null, "Claude Code"), code(claude)),
    h("section", null, h("h2", null, "Cursor, Claude Desktop and others"), code(others)),
    h(
      "section",
      null,
      h("h2", null, "Agents that sign in"),
      h(
        "p",
        null,
        hosted
          ? "In Claude on the web, ChatGPT and similar, add a custom connector with this address. You approve it here."
          : "Clients on this computer can use this address. You approve each one here.",
      ),
      code(url),
      approved.length > 0 &&
        h(
          "ul",
          { class: "approved" },
          approved.map((a) =>
            h(
              "li",
              null,
              a.name,
              button("Remove access", () => forget(a), "quiet danger"),
            ),
          ),
        ),
    ),
    h(
      "section",
      null,
      h("h2", null, "The agent key"),
      h("p", null, "It lets an agent run queries. It doesn't open your results."),
      code(key),
      button("Replace the key", replaceKey, "quiet danger"),
    ),
  ]
}

// ── Signing in and approving ────────────────────────────────────────────────

const gate = (...children: Child[]) =>
  h(
    "section",
    { class: "gate" },
    h("img", { src: "/ui/mark.webp", alt: "", width: 72, height: 72 }),
    children,
  )

function signInPage() {
  const error = h("p", { class: "failure", role: "alert", hidden: true })
  const input = h("input", {
    name: "key",
    type: "password",
    required: true,
    autofocus: true,
    autocomplete: "current-password",
  })
  const submit = async () => {
    try {
      await api("POST", "/login", { key: input.value.trim() })
      await begin()
    } catch (e) {
      error.textContent = (e as Error).message
      error.hidden = false
    }
  }
  return gate(
    h("h1", null, "Sign in"),
    h(
      "p",
      null,
      "Your results are behind this key. To get a link that signs you in, run ",
      h("code", null, "npx blindfold-mcp open"),
      " where Blindfold runs.",
    ),
    h(
      "form",
      {
        onsubmit: (event) => {
          event.preventDefault()
          submit()
        },
      },
      h("label", { class: "field" }, "Your key", input),
      error,
      h("button", null, "Sign in"),
    ),
  )
}

async function approvePage(id: string) {
  const { client, returnsTo } = await api<{ client: string; returnsTo: string }>("GET", `/approvals/${id}`)
  const answer = (allow: boolean) => async () => {
    const { redirect } = await api<{ redirect: string }>("POST", `/approvals/${id}`, { allow })
    location.assign(redirect)
  }
  return gate(
    h("h1", null, `Let ${client} use Blindfold?`),
    h(
      "p",
      null,
      "It can run queries over the tools you turned on. It can't see the data or open your results.",
    ),
    h(
      "p",
      { class: "hint" },
      "You go back to ",
      h("code", null, returnsTo),
      ". Allow this only if you started it yourself.",
    ),
    h(
      "div",
      { class: "row" },
      button("Allow", answer(true)),
      button("Don't allow", answer(false), "secondary"),
    ),
  )
}

// ── Drawing ─────────────────────────────────────────────────────────────────

const show = (...page: Child[]) => root.replaceChildren(...flat(page))

async function draw() {
  drawBar()
  const { pathname, search } = location
  const approve = /^\/approve\/([\w-]+)$/.exec(pathname)?.[1]
  if (approve) {
    const page = approvePage(approve).catch((e: Error) =>
      gate(h("h1", null, "This didn't work"), h("p", null, e.message)),
    )
    return show(await page)
  }
  const problem = new URLSearchParams(search).get("problem")
  if (problem) {
    notice(problem)
    history.replaceState(null, "", pathname)
  }
  if (pathname === "/connections") show(connectionsPage())
  else if (pathname === "/agents") show(agentsPage())
  else show(resultsPage())
}

let events: EventSource | undefined
function listen() {
  events?.close()
  events = new EventSource("/api/events")
  const refresh = attempt(async () => {
    try {
      state = await api<State>("GET", "/state")
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return location.reload()
      throw e
    }
    if (!location.pathname.startsWith("/approve/")) await draw()
  })
  let first = true
  events.onopen = () => {
    if (!first) refresh() // Something may have changed while the connection was down.
    first = false
  }
  events.onmessage = refresh
}

async function begin() {
  try {
    state = await api<State>("GET", "/state")
  } catch (e) {
    signedIn = false
    drawBar()
    const { status, message } = e as ApiError
    return show(status === 401 ? signInPage() : h("p", { class: "failure" }, message))
  }
  signedIn = true
  listen()
  await draw()
}

addEventListener("popstate", () => signedIn && draw())

// The link in the terminal carries the key after the #. Use it once, then take it out of the address bar.
const key = new URLSearchParams(location.hash.slice(1)).get("key")
if (key) {
  history.replaceState(null, "", location.pathname + location.search)
  await api("POST", "/login", { key }).catch((e: Error) => notice(e.message))
}
await begin()
