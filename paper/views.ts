// What the agent is told, for each condition. The blindfold itself is prototype.js.

import { STATIC, TOOLS } from "./data.ts"
import {
  badArguments,
  describe,
  documented,
  fieldNames,
  functionName,
  run as query,
  report,
  structure,
} from "./engine.ts"
/** The ladder: each rung keeps what the one before it had. */
export const RUNGS = ["hide", "static", "dynamic", "errors", "ai"] as const
/** Around it: `open` shows everything; `own` also describes the agent's own result and passes error messages on. */
export const CONDITIONS = ["open", ...RUNGS, "own"] as const
export type Cond = (typeof CONDITIONS)[number]
const rank = (c: Cond) => (c === "open" || c === "own" ? 9 : RUNGS.indexOf(c as any))
export const hasStatic = (c: Cond) => rank(c) >= 1,
  hasInspect = (c: Cond) => rank(c) >= 2,
  hasErrors = (c: Cond) => rank(c) >= 3,
  hasAI = (c: Cond) => rank(c) >= 4
export type Run = { status: string; text: string; result: any; calls: any[] }
const perCall = (calls: any[]) => {
  const by = new Map<string, any[]>()
  for (const c of calls) by.set(c.fn, [...(by.get(c.fn) ?? []), c.value])
  return [...by]
    .map(([f, v]) => `$${f}: ${v.length} calls. Returned: ${v.length === 1 ? structure(v[0]) : structure(v)}`)
    .join("\n")
}
export async function run(cond: Cond, x: string, tools: any[], call: any): Promise<Run> {
  const o: any = await query(x, tools, call)
  const base = { status: o.status, result: o.result, calls: o.calls },
    failed = o.status !== "ok"
  if (cond === "open")
    return {
      ...base,
      text: failed
        ? o.detail
        : o.result === undefined
          ? "The expression returned nothing."
          : JSON.stringify(o.result),
    }
  if (cond === "own")
    return {
      ...base,
      text:
        (failed
          ? o.detail
          : o.result === undefined
            ? "The expression returned nothing."
            : "The result's structure: " + structure(o.result)) +
        "\n" +
        perCall(o.calls),
    }
  if (!hasErrors(cond))
    return { ...base, text: failed ? "The run failed." : "The run finished. The user has the result." }
  return { ...base, text: report(o, tools) }
}
/** A tempting variant: after every run, also show the structure of what each tool returned. */
export async function afterRun(x: string, tools: any[], call: any) {
  const r = await run("errors", x, tools, call)
  return { ...r, text: r.text + "\n" + perCall(r.calls) }
}
/** One call of one tool with fixed arguments. The agent sees the structure of what the tool returned. */
export async function inspect(cond: Cond, name: string, args: any, tools: any[], call: any) {
  const t = tools.find((f) => functionName(f.name) === String(name).replace(/^\$/, ""))
  if (!t) return `There is no tool "${name}".`
  const bad = badArguments(t.inputSchema, args ?? {})
  if (bad.length) return bad.join(" ")
  try {
    const v = await call(t.name, args ?? {})
    return cond === "open" ? JSON.stringify(v) : describe(v)
  } catch (e: any) {
    return cond === "open" || cond === "own"
      ? String(e.message)
      : `$${functionName(t.name)} failed: the tool reported an error.`
  }
}
export const keysOf = fieldNames
const signature = (t: any) =>
  `$${functionName(t.name)}({${Object.entries(t.inputSchema.properties ?? {})
    .map(([k, p]: any) => `${k}${t.inputSchema.required?.includes(k) ? "" : "?"}: ${p.type}`)
    .join(", ")}})`
export const catalog = (cond: Cond, tools: any[]) =>
  tools
    .map((f) =>
      `- ${signature(f)}: ${TOOLS[f.name]?.about ?? ""}\n  ${!hasStatic(cond) ? "" : STATIC[f.name]?.properties ? `Returns: ${documented(STATIC[f.name], "  ")}` : "Returns: not documented."}`.trimEnd(),
    )
    .join("\n")
export function guide(cond: Cond, tools: any[]) {
  const status = "You never see the data. After a run you learn only whether it finished or failed.",
    look = " Call inspect to see the structure a tool really returns.",
    full =
      "You never see the data. After a run you learn only whether it finished, whether the result was empty, where your syntax is wrong, or which tool failed." +
      look
  const see = {
    open:
      "You see the full result of every run and all error messages." +
      look.replace("the structure a tool really returns", "what a tool returns"),
    hide: status,
    static: status,
    dynamic: status + look,
    errors: full,
    ai: full + " The $ai__ functions let a language model read text for you.",
    own:
      "You never see the data. After a run you get the structure of the result and of what each tool returned, or the error." +
      look,
  }[cond]
  return `Runs one JSONata expression over the user's tools and shows the result to the user. ${see}

- Every tool below is a function that takes one object: $crm__list_deals({"limit": 5}).
- Steps run in order inside ( a; b; c ). Variables: $x := ... . Filters: items[status = "open"]. Sort: items^(>amount).
- Build rows with named columns: items.{ "Name": name, "Total": amount }. Add [] to always get a list. Group: items{ category: $sum(amount) }.
- A path that matches nothing gives nothing, without an error.
- Text to number: $number(x). Dates: $toMillis("2026-01-31T09:00:00Z"), $fromMillis(ms). A tool per item: $map(items, function($i) { ... }).
- Up to 50 tool calls in one run.

Functions
${catalog(cond, tools)}`
}
/** Free text of 6+ characters and numbers from 1,000 up. Enum values, ids and times don't count. */
const PUBLIC = new Set(
  "accepted declined needsAction overdue discovery proposal Engineering Finance Support closed billing INBOX UNREAD calendar#events Bundle"
    .split(" ")
    .concat("churn risk"),
)
const ID = /^(cus|evt|msg|inv|deal|emp|mgr|pat|tic|con)_/
export const isSensitive = (v: any, key = "") =>
  typeof v === "string"
    ? v.length >= 6 && !PUBLIC.has(v) && !ID.test(v) && !/^\d{4}-\d\d-\d\dT/.test(v) && !/^\d{13}$/.test(v)
    : typeof v === "number"
      ? v >= 1000 && !/date/i.test(key)
      : false
export function sensitive(v: any, s = new Set<string>(), key = "") {
  if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) sensitive(x, s, Array.isArray(v) ? key : k)
  } else if (isSensitive(v, key)) s.add(String(v))
  return s
}
export const exposed = (text: string, S: Set<string>) => {
  const t = text.replace(/\\"/g, '"')
  let n = 0
  for (const x of S) if (t.includes(x)) n++
  return n
}
/** Masking baselines. "pattern" finds email addresses; "fields" is told which fields are sensitive. */
export function masker(how: "redact" | "token", find: "pattern" | "fields") {
  const to = new Map<string, string>(),
    back = new Map<string, any>()
  let n = 0
  const put = (v: any, kind: string) => {
    if (how === "redact") return "[REDACTED]"
    const k = String(v)
    if (!to.has(k)) {
      const t = `[${kind}_${++n}]`
      to.set(k, t)
      back.set(t, v)
    }
    return to.get(k)!
  }
  const text = (s: string) => s.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, (m) => put(m, "EMAIL"))
  const mask = (v: any, key = ""): any =>
    Array.isArray(v)
      ? v.map((x) => mask(x, key))
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mask(x, k)]))
        : find === "fields"
          ? isSensitive(v, key)
            ? put(v, "VALUE")
            : v
          : typeof v === "string" && !/^\d{4}-\d\d-\d\d/.test(v)
            ? text(v)
            : v
  const unmask = (v: any): any =>
    Array.isArray(v)
      ? v.map(unmask)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [back.has(k) ? back.get(k) : k, unmask(x)]))
        : typeof v === "string"
          ? back.has(v)
            ? back.get(v)
            : v.replace(/\[(EMAIL|VALUE)_\d+\]/g, (m) => String(back.get(m) ?? m))
          : v
  return { mask, unmask }
}
