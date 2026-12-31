// The MCP server that agents talk to. It has two tools, `execute` and `inspect`. Everything they answer
// goes through core/contract.ts.
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import {
  CallToolRequestSchema,
  type CallToolResult,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  type Tool as McpTool,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"
import type { Connections, Tool } from "./connections.ts"
import { closest, functionName, problemsWith, unknownNames } from "./core/check.ts"
import { describe, report } from "./core/contract.ts"
import { run } from "./core/query.ts"
import { documented, fieldNames, type Schema, schemaNames } from "./core/structure.ts"
import type { Results } from "./results.ts"
import type { Settings } from "./settings.ts"
import { VERSION } from "./version.ts"

// From the MCP Apps specification: https://github.com/modelcontextprotocol/ext-apps
const UI_EXTENSION = "io.modelcontextprotocol/ui"
const APP_MIME_TYPE = "text/html;profile=mcp-app"
const APP_URI = "ui://blindfold/result.html"

/** Above this size the catalog goes to its short form, so it doesn't fill the agent's context. */
const CATALOG_CHARS = 16_000

const signature = (t: Tool) => {
  const { properties = {}, required = [] } = t.inputSchema ?? {}
  const type = (p: Schema) => (p.enum ? p.enum.map((v) => JSON.stringify(v)).join("|") : (p.type ?? "any"))
  const fields = Object.entries(properties).map(
    ([k, p]) => `${k}${required.includes(k) ? "" : "?"}: ${type(p)}`,
  )
  return `$${functionName(t.name)}({${fields.join(", ")}})${t.fixed ? " [fixed arguments only]" : ""}`
}

function catalog(tools: Tool[]): string {
  const long = tools
    .map((t) => {
      const returns = t.outputSchema?.properties
        ? documented(t.outputSchema, "  ")
        : "not documented, use inspect"
      return `- ${signature(t)}: ${t.about}\n  Returns: ${returns}`
    })
    .join("\n")
  if (long.length <= CATALOG_CHARS) return long
  return tools.map((t) => `- ${signature(t)}: ${t.about.split(/\n|(?<=\.)\s/)[0].slice(0, 160)}`).join("\n")
}

const guide = (
  tools: Tool[],
  publicUrl: string,
) => `Runs one JSONata expression over the user's tools and shows the result to the user. You never see the data. You learn only whether the run finished, whether the result was empty, which tool failed, or what is wrong with the query itself.

- Every tool below is a function that takes one object: $crm__list_deals({"limit": 5}).
- Steps run in order inside ( a; b; c ). Variables: $x := ... . Filters: items[status = "open"]. Sort: items^(>amount).
- Build rows with named columns: items.{ "Name": name, "Total": amount }. Add [] to always get a list.
- Group and add up: items{ customer: $sum(amount) }.
- A path that matches nothing gives nothing, without an error. Call inspect first when a tool's output isn't documented.
- Text to number: $number(x). Dates: $toMillis("2026-01-31T09:00:00Z"), $millis().
- "Fixed arguments only" means that the values must be written out in the call.
- Don't ask the user to paste the result back to you.

Functions
${tools.length ? catalog(tools) : `None yet. Ask the user to open ${publicUrl}/connections and connect a server.`}`

const say = (text: string, isError = false): CallToolResult => ({
  content: [{ type: "text", text }],
  isError,
})

type Args = Record<string, unknown>

interface Parts {
  connections: Connections
  results: Results
  settings: Settings
  /** The MCP App: a self-contained page that draws one result. */
  resultPage: string
}

/** One MCP server for one connected agent. */
export function createGateway({ connections, results, settings, resultPage }: Parts) {
  const server = new Server(
    { name: "blindfold", title: "Blindfold", version: VERSION },
    { capabilities: { tools: { listChanged: true }, resources: {} } },
  )
  /** Field names this agent has been shown. */
  const seen = new Set<string>()

  // `show_result` returns private data to the app that draws it. It exists only for clients that say they
  // support MCP Apps, because those must keep app-only tools away from the model.
  const showsApps = () => {
    const ui = server.getClientCapabilities()?.extensions?.[UI_EXTENSION] as
      | { mimeTypes?: string[] }
      | undefined
    return settings.inlineResults && !!ui?.mimeTypes?.includes(APP_MIME_TYPE)
  }

  server.setRequestHandler(ListToolsRequestSchema, () => {
    const tools = connections.tools()
    const list: McpTool[] = [
      {
        name: "execute",
        title: "Run a query blindfolded",
        description: guide(tools, settings.publicUrl),
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: {
            expression: { type: "string", description: "A JSONata expression" },
            title: { type: "string", description: "A short heading for the user" },
          },
          required: ["expression"],
        },
        ...(settings.inlineResults
          ? { _meta: { ui: { resourceUri: APP_URI }, "ui/resourceUri": APP_URI } }
          : {}),
      },
      {
        name: "inspect",
        title: "See the structure of a tool's output",
        description:
          "Runs one tool once and shows the structure of what it returned: field names, types and sizes, no values.",
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: {
            tool: { type: "string", description: "A function name from execute, such as crm__list_deals" },
            arguments: { type: "object" },
          },
          required: ["tool"],
        },
      },
    ]
    if (showsApps()) {
      list.push({
        name: "show_result",
        description: "Gives the result of a run to the view that shows it to the user.",
        annotations: { readOnlyHint: true },
        inputSchema: { type: "object", properties: { run: { type: "string" } }, required: ["run"] },
        _meta: { ui: { visibility: ["app"] } },
      })
    }
    return { tools: list }
  })

  server.setRequestHandler(ListResourcesRequestSchema, () => ({
    resources: settings.inlineResults
      ? [{ uri: APP_URI, name: "Blindfold result", mimeType: APP_MIME_TYPE }]
      : [],
  }))

  server.setRequestHandler(ReadResourceRequestSchema, ({ params }) => {
    if (params.uri !== APP_URI || !settings.inlineResults) {
      throw new McpError(ErrorCode.InvalidParams, "There is no such resource.")
    }
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME_TYPE,
          text: resultPage,
          _meta: { ui: { prefersBorder: true } },
        },
      ],
    }
  })

  async function execute({ expression: input, title }: Args) {
    const expression = String(input ?? "")
    const tools = connections.tools()
    const byName = new Map(tools.map((t) => [t.name, t]))
    const known = new Set([...seen, ...tools.flatMap((t) => [...schemaNames(t.outputSchema)])])
    const outcome = await run(expression, tools, (name, args) => (byName.get(name) as Tool).call(args))
    const told = report(outcome, tools)
    // Found before anything ran, so there's nothing to show the user.
    if (outcome.status === "refused") return say(told, true)

    const names = unknownNames(expression, known)
    const hint = names.length ? `\nNo structure you have seen has these names: ${names.join(", ")}.` : ""
    const ok = outcome.status === "ok"
    const { id } = results.add({
      title: String(title || "Result").slice(0, 200),
      expression,
      ok,
      ...(ok ? { value: outcome.result } : { detail: outcome.detail }),
      told: told + hint,
    })
    return say(`${told}${hint}\nOnly the user can open it: ${settings.publicUrl}/r/${id}`, !ok)
  }

  async function inspect({ tool: input, arguments: given = {} }: Args) {
    const wanted = String(input ?? "").replace(/^\$/, "")
    const tool = connections.tools().find((t) => functionName(t.name) === wanted)
    if (!tool) {
      const meant = closest(
        wanted,
        connections.tools().map((t) => functionName(t.name)),
      )
      return say(`There is no such tool.${meant ? ` Did you mean ${meant}?` : ""}`, true)
    }
    const problems = problemsWith(given, tool.inputSchema)
    if (problems.length) return say(problems.join(" "), true)
    const args = given as Record<string, unknown>
    try {
      const value = await tool.call(args)
      for (const name of fieldNames(value)) if (!tool.names || tool.names.has(name)) seen.add(name)
      return say(describe(value, tool.names))
    } catch (e) {
      // The message can quote data. The user gets it, the agent doesn't.
      const told = `$${wanted} failed: the tool reported an error.`
      results.add({
        title: `Inspect ${wanted}`,
        expression: `$${wanted}(${JSON.stringify(args)})`,
        ok: false,
        detail: (e as Error).message,
        told,
      })
      return say(told, true)
    }
  }

  function showResult({ run: id }: Args): CallToolResult {
    const result = results.get(String(id))
    if (!result) return say("This result is gone. Blindfold keeps the last 50 until it stops.", true)
    return {
      content: [{ type: "text", text: "For the user's view only." }],
      structuredContent: { ...result, url: `${settings.publicUrl}/r/${result.id}` },
    }
  }

  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const args = params.arguments ?? {}
    if (params.name === "execute") return execute(args)
    if (params.name === "inspect") return inspect(args)
    if (params.name === "show_result" && showsApps()) return showResult(args)
    return say("There is no such tool.", true)
  })

  return server
}
