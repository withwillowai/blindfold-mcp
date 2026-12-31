// The MCP App: shows one result inside the agent's window. The tool result carries only a run id. The data
// comes from `show_result`, which the client offers to this view and not to the model.
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps"
import type { Result } from "../results.ts"
import { type Child, flat, h, showResult } from "./view.ts"

const root = document.getElementById("root") as HTMLElement
const draw = (...children: Child[]) => root.replaceChildren(...flat(children))
const note = (text: string) => draw(h("p", { class: "nothing" }, text))

const app = new App({ name: "Blindfold result", version: "1" }, {}, { autoResize: true })
const openButton = (url: string, kind?: string) =>
  h("button", { type: "button", class: kind, onclick: () => app.openLink({ url }) }, "Open in browser")

function applyHost(context: ReturnType<App["getHostContext"]>) {
  if (context?.theme) applyDocumentTheme(context.theme)
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables)
  if (context?.styles?.css?.fonts) applyHostFonts(context.styles.css.fonts)
}

/** The text parts of a tool result. */
const textOf = (content: { type: string; text?: unknown }[] = []) =>
  content.map((c) => (typeof c.text === "string" ? c.text : "")).join("\n")

app.onhostcontextchanged = applyHost
app.ontoolcancelled = () => note("The run was cancelled.")
app.ontoolresult = async ({ content }) => {
  const text = textOf(content)
  const run = /\brun_[0-9a-f]{16}\b/.exec(text)?.[0]
  if (!run) return note("The query didn't run. The agent can correct it and try again.")
  try {
    const answer = await app.callServerTool({ name: "show_result", arguments: { run } })
    const result = answer.structuredContent as (Result & { url: string }) | undefined
    if (answer.isError || !result) throw new Error(textOf(answer.content) || "The result didn't arrive.")
    const header = h("header", null, h("h2", null, result.title), openButton(result.url, "quiet"))
    draw(h("article", null, header, showResult(result)))
  } catch (e) {
    const url = /https?:\/\/\S+\/r\/run_[0-9a-f]{16}/.exec(text)?.[0]
    draw(h("p", null, `This window can't show the result: ${(e as Error).message}`), url && openButton(url))
  }
}

note("Running…")
await app.connect()
applyHost(app.getHostContext())
