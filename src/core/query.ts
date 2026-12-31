// Runs one JSONata expression in which every tool is a function.
import jsonata from "jsonata"
import { checkQuery, functionName, isObject, problemsWith } from "./check.ts"
import type { Schema } from "./structure.ts"

export const LIMITS = { calls: 50, evalMs: 5_000, chars: 20_000, resultBytes: 1_000_000 }

export interface ToolInfo {
  name: string
  inputSchema?: Schema
  /** It belongs to an outside service, so its arguments must be written out in the query. */
  fixed?: boolean
}

export interface Call {
  fn: string
  value?: unknown
}

/** How a run ended. Except for `refused`, this holds private data. `report` turns it into what the agent may see. */
export type Outcome =
  /** Found before anything ran, so `detail` depends on the query and the list of tools alone. */
  | { status: "refused"; detail: string }
  | { status: "ok"; result: unknown; calls: Call[] }
  | { status: "failed"; kind: FailureKind; fn?: string; detail: string; calls: Call[] }

type FailureKind = "tool" | "arguments" | "limit" | "evaluation"

class Failure extends Error {
  readonly kind: FailureKind
  readonly fn: string | undefined
  constructor(kind: FailureKind, message: string, fn?: string) {
    super(message)
    this.kind = kind
    this.fn = fn
  }
}

const plain = (v: unknown): unknown =>
  v === undefined || typeof v === "function" ? undefined : JSON.parse(JSON.stringify(v))

/** `call` runs one tool for real. */
export async function run(
  expression: string,
  tools: ToolInfo[],
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>,
  limits = LIMITS,
): Promise<Outcome> {
  if (expression.length > limits.chars)
    return { status: "refused", detail: `The query is longer than ${limits.chars} characters.` }
  const problem = await checkQuery(expression, tools)
  if (problem) return { status: "refused", detail: problem }

  const calls: Call[] = []
  const query = jsonata(expression)
  let busy = 0
  let since = performance.now()
  // The types leave out that a symbol works here. JSONata calls this before each step.
  query.assign(Symbol.for("jsonata.__evaluate_entry") as unknown as string, () => {
    if (busy + performance.now() - since > limits.evalMs)
      throw new Failure("limit", "The query took too long.")
  })
  // $eval would turn data into code, and its syntax errors into messages about data.
  query.registerFunction("eval", () => {
    throw new Failure("evaluation", "$eval is off.")
  })
  for (const tool of tools) {
    const fn = functionName(tool.name)
    query.registerFunction(fn, async (input: unknown) => {
      const args = input === undefined ? {} : plain(input)
      const problems = problemsWith(args, tool.inputSchema)
      if (problems.length || !isObject(args))
        throw new Failure("arguments", `$${fn} can't run: ${problems.join(" ")}`, fn)
      if (calls.length >= limits.calls) throw new Failure("limit", `More than ${limits.calls} tool calls.`)
      const record: Call = { fn }
      calls.push(record)
      busy += performance.now() - since
      try {
        record.value = await call(tool.name, args)
        return record.value
      } catch (e) {
        throw new Failure("tool", `$${fn} failed: ${(e as Error).message}`, fn)
      } finally {
        since = performance.now()
      }
    })
  }

  try {
    const result = plain(await query.evaluate(undefined))
    if ((JSON.stringify(result)?.length ?? 0) > limits.resultBytes)
      return { status: "failed", kind: "limit", detail: "The result is too large.", calls }
    return { status: "ok", result, calls }
  } catch (e) {
    if (e instanceof Failure) return { status: "failed", kind: e.kind, fn: e.fn, detail: e.message, calls }
    const { code = "Error", position, message } = e as Partial<jsonata.JsonataError>
    const where = position === undefined ? "" : ` at position ${position}`
    return { status: "failed", kind: "evaluation", detail: `${code}${where}: ${message}`, calls }
  }
}
