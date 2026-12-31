// Everything that can be wrong with a query before it runs. These checks read the query and the list of tools,
// never data, so the agent may get the full explanation.
import jsonata from "jsonata"
import type { ToolInfo } from "./query.ts"
import type { Schema } from "./structure.ts"

export const functionName = (tool: string) => tool.replace(/\W/g, "_").replace(/^(?=\d)/, "_")

export const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)

const KIND: Record<string, (v: unknown) => boolean> = {
  string: (v) => typeof v === "string",
  number: (v) => typeof v === "number",
  integer: Number.isInteger,
  boolean: (v) => typeof v === "boolean",
  array: Array.isArray,
  object: isObject,
}

/** What is wrong with the arguments of a call, one sentence each. It names arguments and never quotes values. */
export function problemsWith(args: unknown, schema: Schema = {}): string[] {
  if (!isObject(args)) return ["It takes one object with all its arguments."]
  const props = schema.properties ?? {}
  const problems = (schema.required ?? [])
    .filter((k) => args[k] === undefined)
    .map((k) => `\`${k}\` is missing.`)
  for (const [k, v] of Object.entries(args)) {
    const p = props[k]
    if (!p) {
      const meant = closest(k, Object.keys(props))
      if (schema.additionalProperties === false || meant)
        problems.push(`\`${k}\` isn't an argument.${meant ? ` Did you mean \`${meant}\`?` : ""}`)
    } else if (typeof p.type === "string" && KIND[p.type]?.(v) === false)
      problems.push(`\`${k}\` must be ${p.type}.`)
    else if (p.enum && !p.enum.includes(v))
      problems.push(`\`${k}\` must be one of ${JSON.stringify(p.enum)}.`)
  }
  return problems
}

/** Edits needed to turn one word into the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}

/** The candidate that a mistyped word most likely stands for. */
export function closest(word: string, candidates: string[]): string | undefined {
  const lower = word.toLowerCase()
  const score = (c: string) => (c.toLowerCase().endsWith(`__${lower}`) ? 0 : distance(lower, c.toLowerCase()))
  const [best] = candidates.map((c) => ({ c, score: score(c) })).sort((a, b) => a.score - b.score)
  return best && best.score <= Math.min(3, Math.floor(word.length / 3)) ? best.c : undefined
}

// ── Reading the syntax tree ─────────────────────────────────────────────────

/** A node of JSONata's syntax tree. Its published types leave out some of these. */
interface Node extends Omit<jsonata.ExprNode, "type" | "steps" | "stages" | "rhs" | "procedure"> {
  type: string
  steps?: Node[]
  stages?: unknown
  predicate?: unknown
  expression?: Node
  rhs?: Node
  procedure?: Node
  /** The variables of `items@$v` and `items#$i`. */
  focus?: string
  index?: string
}

function visit(node: unknown, look: (node: Node) => void) {
  if (!node || typeof node !== "object") return
  look(node as Node)
  for (const child of Object.values(node)) visit(child, look)
}

/** The value that a node stands for when it is written out in full, as `{ value }`. */
function literal(node: Node | undefined): { value: unknown } | undefined {
  if (!node) return undefined
  if (["string", "number", "value"].includes(node.type)) return { value: node.value }
  if (node.type === "path") {
    const [only, ...more] = node.steps ?? []
    return more.length || only?.predicate || only?.stages ? undefined : literal(only)
  }
  if (node.type !== "unary") return undefined
  if (node.value === "{") {
    const pairs = (node.lhs as [Node, Node][]).map((pair) => pair.map(literal))
    if (!pairs.every((pair) => pair.every((x) => x !== undefined))) return undefined
    return { value: Object.fromEntries(pairs.map(([k, v]) => [k?.value, v?.value])) }
  }
  if (node.value === "[") {
    const items = (node.expressions as Node[]).map(literal)
    return items.every((x) => x !== undefined) ? { value: items.map((x) => x?.value) } : undefined
  }
  const inner = node.value === "-" ? literal(node.expression) : undefined
  return typeof inner?.value === "number" ? { value: -inner.value } : undefined
}

/** Is this one of JSONata's own functions? It knows best. */
const isBuiltIn = async (name: string) => (await jsonata(`$exists($${name})`).evaluate({})) === true

/** The first problem in a query, or nothing. */
export async function checkQuery(expression: string, tools: ToolInfo[]): Promise<string | undefined> {
  let tree: Node
  try {
    tree = jsonata(expression).ast() as Node
  } catch (e) {
    const { code, position = 0, message } = e as jsonata.JsonataError
    const before = expression.slice(0, position).split("\n")
    return `Syntax error ${code} at line ${before.length}, column ${before.at(-1)?.length}: ${message}`
  }

  const functions = new Map(tools.map((t) => [functionName(t.name), t]))
  /** `x ~> $f()` hands x to the function, so these aren't written out in full. */
  const piped = new Set<Node>()
  visit(tree, (node) => {
    if (node.type === "apply" && node.rhs?.procedure) piped.add(node.rhs.procedure)
  })

  const bound = new Set(["", "$"]) // $ and $$
  const variables: Node[] = []
  const calls = new Map<Node, { tool: ToolInfo; args: Node[] }>()
  visit(tree, (node) => {
    if (node.type === "variable") variables.push(node)
    if (node.type === "bind") bound.add((node.lhs as Node).value)
    if (node.type === "lambda") for (const a of node.arguments ?? []) bound.add(a.value)
    if (node.focus) bound.add(node.focus)
    if (node.index) bound.add(node.index)
    const { procedure } = node
    if (node.type !== "function" || procedure?.type !== "variable" || piped.has(procedure)) return
    const tool = functions.get(procedure.value)
    if (tool) calls.set(procedure, { tool, args: (node.arguments ?? []) as Node[] })
  })

  for (const { value: name } of variables) {
    if (bound.has(name) || functions.has(name) || (await isBuiltIn(name))) continue
    const meant = closest(name, [...functions.keys(), ...bound])
    return `$${name} isn't a function or variable here.${meant ? ` Did you mean $${meant}?` : ""}`
  }

  // Data must not travel to an outside service. So its functions are only called directly, with literals.
  for (const node of variables) {
    if (!functions.get(node.value)?.fixed || calls.get(node)?.args.every(literal)) continue
    return `$${node.value} belongs to an outside service, so its arguments must be fixed values, written out in the call.`
  }

  for (const [{ value: fn }, { tool, args }] of calls) {
    const written = args.length ? literal(args[0]) : { value: {} }
    if (!written) continue // Known only while it runs, so `run` checks it.
    const problems = problemsWith(args.length > 1 ? undefined : written.value, tool.inputSchema)
    if (problems.length) return `$${fn} can't run: ${problems.join(" ")}`
  }
  return undefined
}

/**
 * Field names in the query that no structure shown so far contains. It uses the query and what the agent has
 * already seen, so it tells the agent nothing new about the data.
 */
export function unknownNames(expression: string, seen: Set<string>): string[] {
  const used = new Set<string>()
  try {
    visit(jsonata(expression).ast(), (node) => {
      if (node.type === "name") used.add(node.value)
    })
  } catch {
    return []
  }
  const made = new Set([...expression.matchAll(/["']([^"']+)["']\s*:/g)].map((m) => m[1]))
  return [...used].filter((k) => !made.has(k) && !seen.has(k))
}
