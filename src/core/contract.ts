// The contract: everything the agent may be told. Start here when you review the project.
import { functionName } from "./check.ts"
import type { Outcome, ToolInfo } from "./query.ts"
import { fieldNames, structure } from "./structure.ts"

const FINISHED = "The run finished. The user has the result."
const EMPTY = "The run finished, but the result is empty."
const LIMIT = "The run hit a limit: tool calls, time or size."
const FAILED = "The query failed while it was evaluated."
const toolFailed = (fn: string) => `$${fn} failed: the tool reported an error.`
const badCall = (fn: string) => `$${fn} failed: the arguments don't fit its schema.`
const BLOCKED = "The answer was blocked because it doesn't follow the contract."

/** Every answer a query can give once it has started: 4 + 2 per function. Nothing else gets out. */
export const answers = (tools: ToolInfo[]) =>
  new Set([
    FINISHED,
    EMPTY,
    LIMIT,
    FAILED,
    ...tools.map((t) => functionName(t.name)).flatMap((fn) => [toolFailed(fn), badCall(fn)]),
  ])

const isEmpty = (r: unknown) =>
  r === undefined || r === null || r === "" || (typeof r === "object" && !Object.keys(r).length)

function sentence(outcome: Exclude<Outcome, { status: "refused" }>): string {
  if (outcome.status === "ok") return isEmpty(outcome.result) ? EMPTY : FINISHED
  if (outcome.kind === "tool") return toolFailed(outcome.fn ?? "")
  if (outcome.kind === "arguments") return badCall(outcome.fn ?? "")
  return outcome.kind === "limit" ? LIMIT : FAILED
}

/** What the agent is told after a run. */
export function report(outcome: Outcome, tools: ToolInfo[]): string {
  // Found before anything ran (see check.ts), so it depends on the query and the list of tools alone.
  if (outcome.status === "refused") return `Nothing ran. ${outcome.detail}`
  const text = sentence(outcome)
  return answers(tools).has(text) ? text : BLOCKED
}

const WORDS = new Set(
  "array of string integer number boolean null item items fields names hidden more date time email url".split(
    " ",
  ),
)

/** Is this text a structure: only type words, sizes, punctuation and these field names? */
export function isStructure(text: string, names: Set<string>): boolean {
  const rest = text.replace(/^( *)(`[^`\n]*`|[A-Za-z_]\w*)(\??): /gm, (all, _pad, name: string) =>
    names.has(name.replace(/^`|`$/g, "")) ? "" : all,
  )
  return rest.split(/[\s{}()|,:-]+/).every((t) => !t || WORDS.has(t) || /^\d+$/.test(t))
}

/** The structure of one tool result, checked against the contract on its way out. */
export function describe(value: unknown, names: Set<string> | null = null): string {
  const text = structure(value, names)
  return isStructure(text, names ?? fieldNames(value)) ? text : BLOCKED
}
