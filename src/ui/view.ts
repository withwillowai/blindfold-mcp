// Draws a result. Used by the web page and, unchanged, by the MCP App.
// Results are untrusted text, so everything goes in as text nodes and never as HTML.
import type { Result } from "../results.ts"

const ROWS_AT_FIRST = 100
/** A longer list inside a table cell is folded. */
const ITEMS_IN_CELL = 3

export type Child = Node | string | number | null | undefined | false | Child[]

export interface Props {
  [attribute: string]: unknown
  onclick?: (event: MouseEvent) => void
  onchange?: (event: Event) => void
  onsubmit?: (event: SubmitEvent) => void
  ontoggle?: (event: Event) => void
}

/** Makes an element: h("a", { href: "/", onclick: go }, "Home"). */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Props | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue
    if (typeof value === "function") element.addEventListener(key.slice(2), value as EventListener)
    else if (key === "checked") (element as HTMLInputElement).checked = true
    else element.setAttribute(key, value === true ? "" : String(value))
  }
  element.append(...flat(children))
  return element
}

/** Nested children as one list, without the empty ones. */
export function flat(children: Child[]): (Node | string)[] {
  return children.flatMap((c) => {
    if (Array.isArray(c)) return flat(c)
    if (c === null || c === undefined || c === false) return []
    return [c instanceof Node ? c : String(c)]
  })
}

type Row = Record<string, unknown>
type Scalar = string | number | boolean | null | undefined

const isScalar = (v: unknown): v is Scalar => v === null || typeof v !== "object"
const isRow = (v: unknown): v is Row => !isScalar(v) && !Array.isArray(v)
const isTable = (v: unknown): v is Row[] => Array.isArray(v) && v.length > 0 && v.every(isRow)
const isMissing = (v: unknown) => v === null || v === undefined || v === ""
const columnsOf = (rows: Row[]) => [...new Set(rows.flatMap((r) => Object.keys(r)))]
const nothing = (text: string) => h("span", { class: "nothing" }, text)

const DATE = /^\d{4}-\d\d(-\d\d)?$/
const DATE_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/

const isLarge = (v: unknown) => typeof v === "number" && Math.abs(v) >= 10_000

/** Groups the digits of large numbers, but leaves years and short ids alone. */
function formatNumber(n: number, grouped = isLarge(n)): string {
  if (Number.isInteger(n)) return grouped ? n.toLocaleString() : String(n)
  const digits = Math.abs(n) >= 100 ? 2 : 6
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: digits })
}

function scalar(v: Scalar): Child {
  if (isMissing(v)) return nothing("–")
  if (typeof v === "number") return formatNumber(v)
  if (typeof v === "boolean") return v ? "Yes" : "No"
  const text = String(v)
  if (DATE_TIME.test(text))
    return new Date(text).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
  if (/^https?:\/\/\S+$/.test(text))
    return h("a", { href: text, target: "_blank", rel: "noreferrer noopener" }, text)
  return text
}

/** A value inside a table: short, so that the row stays readable. */
function cell(v: unknown): Child {
  if (isScalar(v)) return scalar(v)
  if (isRow(v) && Object.values(v).every(isScalar)) {
    const parts = (Object.values(v) as Scalar[]).filter((x) => !isMissing(x)).map(scalar)
    return parts.length ? parts.map((x, i) => [i ? " · " : "", x]) : nothing("–")
  }
  if (Array.isArray(v) && (v.length > ITEMS_IN_CELL || isTable(v)))
    return h(
      "details",
      null,
      h("summary", null, `${v.length} item${v.length === 1 ? "" : "s"}`),
      showValue(v),
    )
  return showValue(v)
}

function table(rows: Row[]): HTMLElement {
  const columns = columnsOf(rows)
  const numeric = new Set(
    columns.filter((c) => rows.every((r) => isMissing(r[c]) || typeof r[c] === "number")),
  )
  // One large number groups the digits of its whole column.
  const large = new Set(columns.filter((c) => rows.some((r) => isLarge(r[c]))))
  const kind = (c: string, value?: unknown) =>
    numeric.has(c) ? "number" : DATE.test(String(value)) ? "date" : undefined
  const line = (r: Row) =>
    h(
      "tr",
      null,
      columns.map((c) => {
        const value = r[c]
        const inColumn = numeric.has(c) && typeof value === "number"
        return h("td", { class: kind(c, value) }, inColumn ? formatNumber(value, large.has(c)) : cell(value))
      }),
    )
  const body = h("tbody", null, rows.slice(0, ROWS_AT_FIRST).map(line))
  const head = h(
    "tr",
    null,
    columns.map((c) => h("th", { scope: "col", class: kind(c) }, c)),
  )
  const view = h("div", { class: "scroll", tabindex: 0 }, h("table", null, h("thead", null, head), body))
  if (rows.length <= ROWS_AT_FIRST) return view
  const more = h(
    "button",
    {
      type: "button",
      class: "quiet",
      onclick: () => {
        body.append(...rows.slice(ROWS_AT_FIRST).map(line))
        more.remove()
      },
    },
    `Show all ${rows.length} rows`,
  )
  return h("div", null, view, more)
}

/** Any JSON value as an element or text. */
export function showValue(v: unknown): Child {
  if (isScalar(v)) return scalar(v)
  if (Array.isArray(v)) {
    if (!v.length) return nothing("An empty list")
    // One record that has a list of its own reads better as that record with a table under it.
    if (v.length === 1 && isRow(v[0]) && Object.values(v[0]).some(isTable)) return showValue(v[0])
    if (isTable(v)) return table(v)
    if (v.every(isScalar) && v.length <= 6) return v.map((x, i) => [i ? ", " : "", scalar(x)])
    return h(
      "ul",
      null,
      v.map((x) => h("li", null, showValue(x))),
    )
  }
  const entries = Object.entries(v as Row)
  if (!entries.length) return nothing("Nothing")
  return h(
    "dl",
    null,
    entries.map(([k, x]) =>
      h("div", { class: isScalar(x) ? undefined : "wide" }, h("dt", null, k), h("dd", null, showValue(x))),
    ),
  )
}

/** The body of one result: the data for the user, then the exact words the agent got. */
export function showResult(result: Result): Child[] {
  const { value } = result
  const short = isScalar(value) && !isMissing(value) && String(value).length <= 40
  const body = !result.ok
    ? h("p", { class: "failure" }, result.detail || "The run failed.")
    : h("div", { class: short ? "figure" : "value" }, showValue(value))
  return [
    body,
    h("div", { class: "told" }, h("span", null, "The agent was told"), h("q", null, result.told)),
    h("details", { class: "query" }, h("summary", null, "Query"), h("pre", null, result.expression)),
  ]
}

/** A result as CSV, or nothing when it isn't a table. */
export function toCsv(value: unknown): string | undefined {
  if (!isTable(value)) return undefined
  const columns = columnsOf(value)
  const field = (v: unknown) => {
    if (isMissing(v)) return ""
    let text = typeof v === "object" ? JSON.stringify(v) : String(v)
    // A spreadsheet would run text that starts like a formula.
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`
    return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
  }
  return [columns.map(field), ...value.map((r) => columns.map((c) => field(r[c])))]
    .map((r) => r.join(","))
    .join("\r\n")
}
