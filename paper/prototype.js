// The blindfold itself: run a query over tools, and decide what the agent is told about it.
import jsonata from "jsonata"

export const LIMITS = { calls: 50, evalMs: 5_000, chars: 20_000, resultBytes: 1_000_000 }

// ── Structure: names, types and sizes, never values ─────────────────────────

const FORMATS = [
  ["date-time", /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/],
  ["date", /^\d{4}-\d\d-\d\d$/],
  ["email", /^[^\s@]+@[^\s@]+\.[^\s@]+$/],
  ["url", /^https?:\/\/\S+$/],
]
/** An object with more fields than this is probably keyed by data, such as ids. */
const MAX_FIELDS = 40

function shape(v) {
  if (v === null || v === undefined) return { t: "null" }
  if (Array.isArray(v))
    return { t: "array", min: v.length, max: v.length, item: v.slice(0, 500).map(shape).reduce(merge, null) }
  if (typeof v === "object") {
    const fields = new Map(Object.entries(v).map(([k, x]) => [k, { s: shape(x), n: 1 }]))
    return { t: "object", n: 1, fields }
  }
  if (typeof v === "number") return { t: Number.isInteger(v) ? "integer" : "number" }
  if (typeof v === "string") return { t: "string", f: FORMATS.find(([, re]) => re.test(v))?.[0] }
  return { t: typeof v }
}

function merge(a, b) {
  if (!a) return b
  const all = [...(a.any ?? [a])]
  for (const x of b.any ?? [b]) {
    const number = (s) => s.t === "integer" || s.t === "number"
    const i = all.findIndex((y) => y.t === x.t || (number(x) && number(y)))
    if (i < 0) all.push(x)
    else all[i] = same(all[i], x)
  }
  return all.length === 1 ? all[0] : { any: all }
}

function same(a, b) {
  if (a.t === "string") return { t: "string", f: a.f === b.f ? a.f : undefined }
  if (a.t === "array")
    return {
      t: "array",
      min: Math.min(a.min, b.min),
      max: Math.max(a.max, b.max),
      item: b.item ? merge(a.item, b.item) : a.item,
    }
  if (a.t === "object") {
    const fields = new Map(a.fields)
    for (const [k, f] of b.fields) {
      const had = fields.get(k)
      fields.set(k, had ? { s: merge(had.s, f.s), n: had.n + f.n } : f)
    }
    return { t: "object", n: a.n + b.n, fields }
  }
  return a.t === b.t ? a : { t: "number" }
}

function print(s, pad = "", names = null) {
  if (s.any) return s.any.map((x) => print(x, pad, names)).join(" | ")
  if (s.t === "array") {
    const size = s.min === s.max ? `${s.min} item${s.min === 1 ? "" : "s"}` : `${s.min}-${s.max} items`
    return `array (${size})${s.item ? ` of ${print(s.item, pad, names)}` : ""}`
  }
  if (s.t === "object") {
    const fields = [...s.fields]
    if (!fields.length) return "{}"
    const all = (list) => print(list.map(([, f]) => f.s).reduce(merge, null), pad + "  ", names)
    if (fields.length > MAX_FIELDS && !names)
      return `{ ${fields.length} fields, names hidden: ${all(fields)} }`
    const shown = names ? fields.filter(([k]) => names.has(k)) : fields
    const hidden = fields.length - shown.length
    if (!shown.length) return `{ ${hidden} fields, names hidden: ${all(fields)} }`
    const line = ([k, f]) =>
      `${pad}  ${/^[A-Za-z_]\w*$/.test(k) ? k : `\`${k}\``}${f.n < s.n ? "?" : ""}: ${print(f.s, pad + "  ", names)}`
    return `{\n${shown.map(line).join("\n")}${hidden ? `\n${pad}  (${hidden} more fields, names hidden)` : ""}\n${pad}}`
  }
  return s.f ? `${s.t} (${s.f})` : s.t
}

/** With `names` (a Set), only those field names are shown. */
export const structure = (value, names = null) => print(shape(value), "", names)

/** Every field name in a JSON Schema: the names a tool's owner has published. */
export function schemaNames(schema, into = new Set()) {
  if (schema && typeof schema === "object") {
    for (const [k, v] of Object.entries(schema.properties ?? {})) {
      into.add(k)
      schemaNames(v, into)
    }
    schemaNames(schema.items, into)
  }
  return into
}

/** A documented output (JSON Schema) in the same notation. */
export function documented(schema, pad = "") {
  const s = schema ?? {}
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(" | ")
  const type = Array.isArray(s.type) ? s.type.join(" | ") : s.type
  if (s.properties) {
    const need = new Set(s.required ?? Object.keys(s.properties))
    return `{\n${Object.entries(s.properties)
      .map(
        ([k, x]) =>
          `${pad}  ${k}${need.has(k) ? "" : "?"}: ${documented(x, pad + "  ")}${x.description ? `  // ${x.description}` : ""}`,
      )
      .join("\n")}\n${pad}}`
  }
  if (type === "array") return `array of ${documented(s.items, pad)}`
  return s.format ? `${type} (${s.format})` : (type ?? "any")
}

/** Every field name in a value: what the agent knows once it has seen the structure. */
export function fieldNames(value, into = new Set()) {
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (!Array.isArray(value)) into.add(k)
      fieldNames(v, into)
    }
  }
  return into
}

// ── Running a query ─────────────────────────────────────────────────────────

export const functionName = (tool) => tool.replace(/\W/g, "_").replace(/^(?=\d)/, "_")

const KIND = {
  string: (v) => typeof v === "string",
  number: (v) => typeof v === "number",
  integer: Number.isInteger,
  boolean: (v) => typeof v === "boolean",
  array: Array.isArray,
  object: (v) => !!v && typeof v === "object" && !Array.isArray(v),
}

/** Problems with the arguments of a call. The text can quote argument names, so it is for the user. */
export function badArguments(schema = {}, args = {}) {
  const props = schema.properties ?? {}
  const out = (schema.required ?? []).filter((k) => args[k] === undefined).map((k) => `\`${k}\` is missing.`)
  for (const [k, v] of Object.entries(args)) {
    const p = props[k]
    if (!p) {
      if (schema.additionalProperties === false) out.push(`\`${k}\` isn't an argument.`)
    } else if (typeof p.type === "string" && KIND[p.type] && !KIND[p.type](v))
      out.push(`\`${k}\` must be ${p.type}.`)
    else if (p.enum && !p.enum.includes(v)) out.push(`\`${k}\` must be one of ${JSON.stringify(p.enum)}.`)
  }
  return out
}

class Failure extends Error {
  constructor(kind, fn, message) {
    super(message)
    this.kind = kind
    this.fn = fn
  }
}

/**
 * The name of a `fixed` function whose arguments could carry data, or null. Such a function may only be
 * called directly, with literals. The check reads the expression alone, before anything runs.
 */
function variableArguments(ast, fixed) {
  if (!fixed.size) return null
  const literal = (n) =>
    ["string", "number", "value"].includes(n?.type) ||
    (n?.type === "unary" &&
      (n.value === "{"
        ? n.lhs.every((pair) => pair.every(literal))
        : n.value === "["
          ? n.expressions.every(literal)
          : n.value === "-" && literal(n.expression))) ||
    (n?.type === "path" &&
      n.steps.length === 1 &&
      !n.steps[0].predicate &&
      !n.steps[0].stages &&
      literal(n.steps[0]))
  const isFixed = (n) => n?.type === "variable" && fixed.has(n.value)
  const walk = (n) => {
    if (!n || typeof n !== "object") return null
    if (isFixed(n)) return n.value
    if (n.type === "apply" && isFixed(n.rhs?.procedure)) return n.rhs.procedure.value
    if (n.type === "function" && isFixed(n.procedure))
      return n.arguments.every(literal) ? null : n.procedure.value
    for (const v of Object.values(n)) {
      const found = walk(v)
      if (found) return found
    }
    return null
  }
  return walk(ast)
}

const plain = (v) => (v === undefined || typeof v === "function" ? undefined : JSON.parse(JSON.stringify(v)))

/**
 * Runs one JSONata expression in which every tool is a function.
 * `tools`: [{ name, inputSchema }], `call(name, args)`: runs one tool for real.
 * The outcome holds private data. Pass it to `report` to get what the agent may see.
 */
export async function run(expression, tools, call, limits = LIMITS) {
  const calls = []
  if (expression.length > limits.chars)
    return { status: "syntax", detail: `The expression is longer than ${limits.chars} characters.`, calls }
  let query
  try {
    query = jsonata(expression)
    const moved = variableArguments(
      query.ast(),
      new Set(tools.filter((t) => t.fixed).map((t) => functionName(t.name))),
    )
    if (moved)
      return {
        status: "syntax",
        detail: `$${moved} belongs to an outside service, so its arguments must be fixed values, written out in the call.`,
        calls,
      }
  } catch (e) {
    const before = expression.slice(0, e.position ?? 0).split("\n")
    return {
      status: "syntax",
      detail: `${e.code} at line ${before.length}, column ${before.at(-1).length}: ${e.message}`,
      calls,
    }
  }
  let busy = 0
  let since = performance.now()
  query.assign(Symbol.for("jsonata.__evaluate_entry"), () => {
    if (busy + performance.now() - since > limits.evalMs)
      throw new Failure("limit", null, "The query took too long.")
  })
  // $eval would turn data into code, and its syntax errors into messages about data.
  query.registerFunction("eval", () => {
    throw new Failure("evaluation", null, "$eval is off.")
  })
  for (const tool of tools) {
    const fn = functionName(tool.name)
    query.registerFunction(fn, async (input) => {
      const args = input === undefined ? {} : plain(input)
      const bad = KIND.object(args)
        ? badArguments(tool.inputSchema, args)
        : ["It takes one object with all its arguments."]
      if (bad.length) throw new Failure("arguments", fn, `$${fn} can't run: ${bad.join(" ")}`)
      if (calls.length >= limits.calls)
        throw new Failure("limit", null, `More than ${limits.calls} tool calls.`)
      const record = { fn }
      calls.push(record)
      busy += performance.now() - since
      try {
        record.value = await call(tool.name, args)
        return record.value
      } catch (e) {
        throw new Failure("tool", fn, `$${fn} failed: ${e.message}`)
      } finally {
        since = performance.now()
      }
    })
  }
  try {
    const result = plain(await query.evaluate(undefined))
    if (JSON.stringify(result)?.length > limits.resultBytes)
      return { status: "failed", kind: "limit", detail: "The result is too large.", calls }
    return { status: "ok", result, calls }
  } catch (e) {
    if (e instanceof Failure) return { status: "failed", kind: e.kind, fn: e.fn, detail: e.message, calls }
    return {
      status: "failed",
      kind: "evaluation",
      detail: `${e.code ?? "Error"} at position ${e.position}: ${e.message}`,
      calls,
    }
  }
}

const isEmpty = (r) =>
  r === undefined || r === null || r === "" || (typeof r === "object" && !Object.keys(r).length)

// ── The contract: what may reach the agent ──────────────────────────────────

const FINISHED = "The run finished. The user has the result."
const EMPTY = "The run finished, but the result is empty."
const LIMIT = "The run hit a limit: tool calls, time or size."
const FAILED = "The expression failed while it was evaluated."
const toolFailed = (fn) => `$${fn} failed: the tool reported an error.`
const badCall = (fn) => `$${fn} failed: the arguments don't fit its schema.`
const BLOCKED = "The answer was blocked because it doesn't follow the contract."

/** Every answer a run can give once its syntax is right: 4 + 2 per function. Nothing else gets out. */
export const answers = (tools) =>
  new Set([
    FINISHED,
    EMPTY,
    LIMIT,
    FAILED,
    ...tools.map((t) => functionName(t.name)).flatMap((fn) => [toolFailed(fn), badCall(fn)]),
  ])

/** What the agent is told after a run. */
export function report(outcome, tools) {
  // A syntax error is found before anything runs, so it depends on the expression alone.
  if (outcome.status === "syntax") return `Syntax error. ${outcome.detail}`
  const text =
    outcome.status === "ok"
      ? isEmpty(outcome.result)
        ? EMPTY
        : FINISHED
      : outcome.kind === "tool"
        ? toolFailed(outcome.fn)
        : outcome.kind === "arguments"
          ? badCall(outcome.fn)
          : outcome.kind === "limit"
            ? LIMIT
            : FAILED
  return answers(tools).has(text) ? text : BLOCKED
}

const WORDS = new Set(
  "array of string integer number boolean null item items fields names hidden more date time email url".split(
    " ",
  ),
)

/** Is this text a structure: only type words, sizes, punctuation and these field names? */
export function isStructure(text, names) {
  const rest = text.replace(/^( *)(`[^`\n]*`|[A-Za-z_]\w*)(\??): /gm, (all, _pad, name) =>
    names.has(name.replace(/^`|`$/g, "")) ? "" : all,
  )
  return rest.split(/[\s{}()|,:-]+/).every((t) => !t || WORDS.has(t) || /^\d+$/.test(t))
}

/** The structure of one tool result, checked against the contract on its way out. */
export function describe(value, names = null) {
  const text = structure(value, names)
  return isStructure(text, names ?? fieldNames(value)) ? text : BLOCKED
}

/**
 * Field names in the expression that no structure shown so far contains. It uses the expression and
 * what the agent has already seen, so it tells the agent nothing new about the data.
 */
export function unknownNames(expression, seen) {
  let ast
  try {
    ast = jsonata(expression).ast()
  } catch {
    return []
  }
  const used = new Set()
  const walk = (n) => {
    if (!n || typeof n !== "object") return
    if (n.type === "name") used.add(n.value)
    Object.values(n).forEach(walk)
  }
  walk(ast)
  const made = new Set([...expression.matchAll(/["']([^"']+)["']\s*:/g)].map((m) => m[1]))
  return [...used].filter((k) => !made.has(k) && !seen.has(k))
}
