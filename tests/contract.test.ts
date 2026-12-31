// The promise of the project: the agent gets a structure or one of a fixed list of sentences, nothing else.
import { describe, expect, test } from "vitest"
import { unknownNames } from "../src/core/check.ts"
import { answers, describe as describeValue, isStructure, report } from "../src/core/contract.ts"
import { LIMITS, run, type ToolInfo } from "../src/core/query.ts"
import { structure } from "../src/core/structure.ts"

const DATA = {
  rows: [
    { name: "Dana Levi", pay: 91000.5, at: "2026-01-02" },
    { name: "Omer Katz", pay: 120000.25, at: "2026-02-03", note: null },
  ],
}
const tools: ToolInfo[] = [
  { name: "hr__list", inputSchema: { type: "object", properties: { limit: { type: "integer" } } } },
  {
    name: "web__search",
    fixed: true,
    inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
  },
]
const limits = { ...LIMITS, evalMs: 300 }

/** Runs a query. Returns what the agent is told, and which tools really ran. */
async function tell(expression: string) {
  const ran: string[] = []
  const call = async (name: string) => {
    ran.push(name)
    return name === "hr__list" ? DATA : { ok: true }
  }
  return { told: report(await run(expression, tools, call, limits), tools), ran }
}

describe("structure", () => {
  test("has names, types and sizes", () => {
    expect(structure(DATA)).toBe(
      "{\n  rows: array (2 items) of {\n    name: string\n    pay: number\n    at: string (date)\n    note?: null\n  }\n}",
    )
  })

  test("can hide field names", () => {
    const text = describeValue({ "a@b.cc": 1, ok: 2 }, new Set(["ok"]))
    expect(text).toBe("{\n  ok: integer\n  (1 more fields, names hidden)\n}")
  })

  test("hides the keys of an object that is keyed by data", () => {
    const byEmail = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`person${i}@example.com`, 1]))
    expect(describeValue(byEmail)).toBe("{ 41 fields, names hidden: integer }")
  })

  test("is checked on its way out", () => {
    expect(isStructure(structure(DATA), new Set(["rows", "name", "pay", "at", "note"]))).toBe(true)
    expect(isStructure("{\n  rows: Dana Levi\n}", new Set(["rows"]))).toBe(false)
    expect(isStructure("{\n  secret: string\n}", new Set(["rows"]))).toBe(false)
  })
})

describe("a query that started", () => {
  test("has 4 possible answers, and 2 more for each tool", () => {
    expect(answers(tools).size).toBe(4 + 2 * tools.length)
  })

  test.each([
    "$hr__list({}).rows.pay",
    "$hr__list({}).nope",
    "$hr__list({}).rows{ name: pay }",
    "$error($string($hr__list({})))",
    "$assert(false, $hr__list({}).rows[0].name)",
    "$number($hr__list({}).rows[0].name)",
    "$toMillis($hr__list({}).rows[0].name)",
    '$hr__list({"limit": $hr__list({}).rows[0].name})',
    "($f := function($n){$f($n+1)}; $f(0))",
    '$eval("1+")',
    "$map([1..60], function($i){$hr__list({})})",
  ])("gives one of them: %s", async (expression) => {
    const { told } = await tell(expression)
    expect(answers(tools)).toContain(told)
  })
})

describe("a query with a mistake", () => {
  test.each([
    ["$hr__list({}", /Syntax error S0203 at line 1, column 12/],
    ["$hr__lst({}).rows", /\$hr__lst isn't a function or variable here\. Did you mean \$hr__list\?/],
    ["$list({}).rows", /Did you mean \$hr__list\?/],
    ["($total := 1; $totl)", /\$totl isn't a function or variable here\. Did you mean \$total\?/],
    ['$hr__list({"limit": "5"})', /`limit` must be integer/],
    ['$hr__list({"limits": 5})', /`limits` isn't an argument\. Did you mean `limit`\?/],
    ["$hr__list(1)", /one object with all its arguments/],
    ["$web__search({})", /`q` is missing/],
  ])("is explained before anything runs: %s", async (expression, explanation) => {
    const { told, ran } = await tell(expression)
    expect(told).toMatch(/^Nothing ran\. /)
    expect(told).toMatch(explanation)
    expect(ran).toEqual([])
  })

  test.each([
    "$sum($hr__list({}).rows.pay)",
    "$hr__list({}).rows@$r.{'n': $r.name}",
    "$hr__list({}).rows#$i.{'n': $i}",
    "$map($hr__list({}).rows, function($r, $i) { $r.pay * $i })",
    "($pay := $hr__list({}).rows.pay; $max($pay) - $min($pay))",
    '{"limit": 5} ~> $hr__list()',
    "($pick := $hr__list; $pick({}).rows)",
    "$$ ~> |rows|{'a': 1}| ~> $type",
  ])("is not reported when there is none: %s", async (expression) => {
    expect((await tell(expression)).told).toMatch(/^The run finished/)
  })
})

describe("an outside service", () => {
  test("can be called with fixed arguments", async () => {
    const { told, ran } = await tell('$web__search({"q": "rates"})')
    expect(told).toBe("The run finished. The user has the result.")
    expect(ran).toEqual(["web__search"])
  })

  test.each([
    '$web__search({"q": $hr__list({}).rows[0].name})',
    '($f := $web__search; $f({"q": "a"}))',
    '$map($hr__list({}).rows.{"q": name}, $web__search)',
    '$hr__list({}).rows[0].{"q": name} ~> $web__search()',
    '$hr__list({}).rows[0].{"q": name} ~> $web__search',
    '$web__search({"q": "a" & $string(1)})',
    '$hr__list({}).rows.$web__search({"q": name})',
    '$web__search({$hr__list({}).rows[0].name: "x"})',
    '$web__search(?)($hr__list({}).rows[0].{"q": name})',
  ])("can't get data: %s", async (expression) => {
    const { told, ran } = await tell(expression)
    expect(told).toMatch(/^Nothing ran\. .*fixed values/)
    expect(ran).toEqual([])
  })
})

test("a hint about unknown names comes from the query alone", () => {
  const query = '$hr__list({}).rows.{"Who": nmae, "Pay": pay}'
  expect(unknownNames(query, new Set(["rows", "pay"]))).toEqual(["nmae"])
})
