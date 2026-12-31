// Structure: the names, types and sizes of data, never its values.

/** The parts of JSON Schema that tools use to describe their input and output. */
export interface Schema {
  type?: string | string[]
  properties?: Record<string, Schema>
  required?: string[]
  items?: Schema
  enum?: unknown[]
  format?: string
  description?: string
  additionalProperties?: unknown
}

type Shape =
  | { t: "null" | "boolean" | "integer" | "number" | "other" }
  | { t: "string"; format?: string }
  | { t: "array"; min: number; max: number; item?: Shape }
  | { t: "object"; seen: number; fields: Map<string, { shape: Shape; seen: number }> }
  | { t: "any"; options: Shape[] }

const FORMATS: [string, RegExp][] = [
  ["date-time", /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/],
  ["date", /^\d{4}-\d\d-\d\d$/],
  ["email", /^[^\s@]+@[^\s@]+\.[^\s@]+$/],
  ["url", /^https?:\/\/\S+$/],
]
/** An object with more fields than this is probably keyed by data, such as ids. */
const MAX_FIELDS = 40
/** Enough items of a list to see every field. */
const SAMPLE = 500

function shapeOf(v: unknown): Shape {
  if (v === null || v === undefined) return { t: "null" }
  if (Array.isArray(v))
    return { t: "array", min: v.length, max: v.length, item: mergeAll(v.slice(0, SAMPLE).map(shapeOf)) }
  if (typeof v === "object")
    return {
      t: "object",
      seen: 1,
      fields: new Map(Object.entries(v).map(([k, x]) => [k, { shape: shapeOf(x), seen: 1 }])),
    }
  if (typeof v === "number") return { t: Number.isInteger(v) ? "integer" : "number" }
  if (typeof v === "string") return { t: "string", format: FORMATS.find(([, re]) => re.test(v))?.[0] }
  return { t: typeof v === "boolean" ? "boolean" : "other" }
}

const isNumber = (s: Shape) => s.t === "integer" || s.t === "number"

/** One shape that fits both. */
function merge(a: Shape, b: Shape): Shape {
  const all = a.t === "any" ? [...a.options] : [a]
  for (const x of b.t === "any" ? b.options : [b]) {
    const i = all.findIndex((y) => y.t === x.t || (isNumber(x) && isNumber(y)))
    if (i < 0) all.push(x)
    else all[i] = mergeSame(all[i], x)
  }
  return all.length === 1 ? all[0] : { t: "any", options: all }
}

const mergeAll = (shapes: Shape[]): Shape | undefined =>
  shapes.length ? shapes.reduce((a, b) => merge(a, b)) : undefined

function mergeSame(a: Shape, b: Shape): Shape {
  if (a.t === "string" && b.t === "string")
    return { t: "string", format: a.format === b.format ? a.format : undefined }
  if (a.t === "array" && b.t === "array") {
    const item = mergeAll([a.item, b.item].filter((x) => x !== undefined))
    return { t: "array", min: Math.min(a.min, b.min), max: Math.max(a.max, b.max), item }
  }
  if (a.t === "object" && b.t === "object") {
    const fields = new Map(a.fields)
    for (const [k, f] of b.fields) {
      const had = fields.get(k)
      fields.set(k, had ? { shape: merge(had.shape, f.shape), seen: had.seen + f.seen } : f)
    }
    return { t: "object", seen: a.seen + b.seen, fields }
  }
  return a.t === b.t ? a : { t: "number" }
}

const label = (key: string) => (/^[A-Za-z_]\w*$/.test(key) ? key : `\`${key}\``)

function print(s: Shape | undefined, pad: string, names: Set<string> | null): string {
  if (!s) return "null"
  if (s.t === "any") return s.options.map((x) => print(x, pad, names)).join(" | ")
  if (s.t === "string") return s.format ? `string (${s.format})` : "string"
  if (s.t === "array") {
    const size = s.min === s.max ? `${s.min} item${s.min === 1 ? "" : "s"}` : `${s.min}-${s.max} items`
    return `array (${size})${s.item ? ` of ${print(s.item, pad, names)}` : ""}`
  }
  if (s.t !== "object") return s.t

  const fields = [...s.fields]
  if (!fields.length) return "{}"
  const inner = `${pad}  `
  const shown = names ? fields.filter(([k]) => names.has(k)) : fields.length > MAX_FIELDS ? [] : fields
  const hidden = fields.length - shown.length
  if (!shown.length) {
    const values = mergeAll(fields.map(([, f]) => f.shape))
    return `{ ${hidden} fields, names hidden: ${print(values, inner, names)} }`
  }
  const lines = shown.map(
    ([k, f]) => `${inner}${label(k)}${f.seen < s.seen ? "?" : ""}: ${print(f.shape, inner, names)}`,
  )
  if (hidden) lines.push(`${inner}(${hidden} more fields, names hidden)`)
  return `{\n${lines.join("\n")}\n${pad}}`
}

/** With `names`, only those field names are shown. */
export const structure = (value: unknown, names: Set<string> | null = null) =>
  print(shapeOf(value), "", names)

/** A documented output (JSON Schema) in the same notation. */
export function documented(schema: Schema = {}, pad = ""): string {
  if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(" | ")
  const type = Array.isArray(schema.type) ? schema.type.join(" | ") : schema.type
  if (schema.properties) {
    const inner = `${pad}  `
    const required = new Set(schema.required ?? Object.keys(schema.properties))
    const lines = Object.entries(schema.properties).map(([k, x]) => {
      const comment = x.description ? `  // ${x.description}` : ""
      return `${inner}${k}${required.has(k) ? "" : "?"}: ${documented(x, inner)}${comment}`
    })
    return `{\n${lines.join("\n")}\n${pad}}`
  }
  if (type === "array") return `array of ${documented(schema.items, pad)}`
  return schema.format ? `${type} (${schema.format})` : (type ?? "any")
}

/** Every field name in a JSON Schema: the names a tool's owner has published. */
export function schemaNames(schema: Schema | undefined, into = new Set<string>()): Set<string> {
  for (const [k, v] of Object.entries(schema?.properties ?? {})) {
    into.add(k)
    schemaNames(v, into)
  }
  if (schema?.items) schemaNames(schema.items, into)
  return into
}

/** Every field name in a value: what the agent knows once it has seen the structure. */
export function fieldNames(value: unknown, into = new Set<string>()): Set<string> {
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (!Array.isArray(value)) into.add(k)
      fieldNames(v, into)
    }
  }
  return into
}
