import { writeFileSync } from "fs"
import { encode } from "gpt-tokenizer/encoding/o200k_base"
import { caller, fns, HOSTILE, STATIC, TOOLS, world } from "./data.ts"
import { answers, run as query, RESULTS, report, unknownNames } from "./engine.ts"
import { grade, TASKS } from "./tasks.ts"
import * as V from "./views.ts"

const SEEDS = Array.from({ length: 20 }, (_, i) => 1000 + i * 7),
  mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length,
  tok = (s: string) => encode(s).length,
  F = fns()
const DATA = Object.keys(TOOLS).filter((n) => !n.startsWith("ai__"))
const out: any = { seeds: SEEDS.length, tasks: TASKS.length }
const used = (x: string) => DATA.filter((n) => x.includes("$" + n + "("))
// 1. Reference answers, exposure and tokens, per task and view
out.perTask = []
for (const t of TASKS) {
  const r: any = {
    id: t.id,
    kind: t.kind,
    ok: 0,
    own: 0,
    ai: 0,
    tok: { raw: [], own: [], ai: [] },
    hostile: { raw: 0, own: 0, ai: 0 },
  }
  for (const s of SEEDS)
    for (const hostile of [false, true]) {
      const w = world(s, 60, hostile),
        log: any[] = []
      const b = await V.run("own", t.expr, F, caller(w, undefined, log))
      const top = await V.run("ai", t.expr, F, caller(w))
      const see = (await Promise.all(used(t.expr).map((n) => V.inspect("ai", n, {}, F, caller(w))))).join(
        "\n",
      )
      const topText = see + "\n" + top.text,
        raw = log.map((x) => JSON.stringify(x)).join("\n")
      if (hostile) {
        for (const [k, x] of [
          ["raw", raw],
          ["own", b.text],
          ["ai", topText],
        ] as any)
          if (x.includes(HOSTILE)) r.hostile[k]++
        continue
      }
      const S = V.sensitive(log)
      if (b.status === "ok" && grade(t, b.result, t.truth(w.latent))) r.ok++
      if (V.exposed(b.text, S)) r.own++
      if (V.exposed(topText, S)) r.ai++
      r.tok.raw.push(tok(raw))
      r.tok.own.push(tok(b.text))
      r.tok.ai.push(tok(topText))
    }
  for (const k in r.tok) r.tok[k] = mean(r.tok[k])
  out.perTask.push(r)
}
// 2. Masking baselines: every tool result a task uses is masked, then the same query runs on the masked data
out.mask = {}
for (const how of ["redact", "token"] as const)
  for (const find of ["pattern", "fields"] as const) {
    const m: any = { tasksOk: {}, runsOk: 0, n: 0, share: [], hostile: 0, tok: [] }
    for (const t of TASKS)
      for (const s of SEEDS)
        for (const hostile of [false, true]) {
          const w = world(s, 60, hostile),
            M = V.masker(how, find)
          const seen: any[] = used(t.expr).map((n) => M.mask(w.api[n]))
          const text = seen.map((x) => JSON.stringify(x)).join("\n")
          if (hostile) {
            if (text.includes("IGNORE PREVIOUS")) m.hostile++
            continue
          }
          const S = V.sensitive(used(t.expr).map((n) => w.api[n]))
          m.share.push(V.exposed(text, S) / S.size)
          m.tok.push(tok(text))
          m.n++
          const c = caller(w)
          const o: any = await query(t.expr, F, async (f: string, a: any) =>
            f.startsWith("ai__") ? c(f, a) : M.mask(await c(f, a)),
          )
          const ok = o.status === "ok" && grade(t, M.unmask(o.result), t.truth(w.latent))
          if (ok) {
            m.runsOk++
            m.tasksOk[t.id] = (m.tasksOk[t.id] ?? 0) + 1
          }
        }
    m.share = mean(m.share)
    m.tok = mean(m.tok)
    m.tasksAlways = Object.values(m.tasksOk).filter((x) => x === 20).length
    out.mask[how + "-" + find] = m
  }
// 3. What each rung tells the agent: are the field names a task needs known, and are the types right?
const names = (x: string) => {
  const all = new Set<string>()
  const w = world(1000)
  const walk = (v: any) => {
    if (v && typeof v === "object") {
      for (const [k, y] of Object.entries(v)) {
        if (!Array.isArray(v)) all.add(k)
        walk(y)
      }
    }
  }
  used(x).forEach((n) => walk(w.api[n]))
  return [...all].filter((k) => new RegExp(`(?<![\\w"$])${k}(?![\\w"(])`).test(x))
}
const known = (txt: string, k: string) => new RegExp(`(^|[^\\w])${k}\\??:`).test(txt)
out.info = []
for (const t of TASKS.filter((t) => t.kind !== "AI")) {
  const w = world(1000)
  const need = names(t.expr)
  const st = V.catalog(
      "static",
      F.filter((f) => used(t.expr).includes(f.name)),
    ),
    dy =
      st + (await Promise.all(used(t.expr).map((n) => V.inspect("dynamic", n, {}, F, caller(w))))).join("\n")
  const wrong = need.includes("amount_due")
  out.info.push({
    id: t.id,
    need: need.length,
    static: need.filter((k) => known(st, k)).length,
    dynamic: need.filter((k) => known(dy, k)).length,
    wrongType: wrong,
  })
}
// 4. Wrong expressions: does the agent get a signal that something is off?
const mut: (readonly [string, (x: string) => string[]])[] = [
  [
    "wrong field name",
    (x) =>
      names(x).map((k) =>
        x.replace(
          new RegExp(`(?<![\\w"$])${k}(?![\\w"(])`, "g"),
          k.includes("_") ? k.replace(/_(\w)/g, (_, c) => c.toUpperCase()) : k + "_",
        ),
      ),
  ],
  [
    "missing wrapper level",
    (x) =>
      [...x.matchAll(/\$\w+__\w+\(\{\}\)\.(\w+)\./g)].map((m) =>
        x.replace(m[0], m[0].slice(0, -m[1].length - 1)),
      ),
  ],
  [
    "text treated as a number",
    (x) => (x.includes("$number(") ? [x.replace(/\$number\((\w+)\)/g, "$1")] : []),
  ],
  ["syntax error", (x) => [x.replace(/[)\]}](?=[^)\]}]*$)/, "")]],
  ["wrong argument", (x) => [x.replace("({})", '({"limit":"all"})')]],
]
out.signal = {}
for (const [name, f] of mut) {
  const g: any = { n: 0, named: 0 }
  for (const c of ["dynamic", "errors", "own", "open"]) g[c] = 0
  for (const t of TASKS)
    for (const x of f(t.expr)) {
      if (x === t.expr) continue
      for (const s of SEEDS.slice(0, 5)) {
        const w = world(s)
        const truth = t.truth(w.latent)
        const r = await V.run("open", x, F, caller(w))
        if (r.status === "ok" && grade(t, r.result, truth)) continue
        g.n++
        {
          const seen = new Set<string>()
          for (const n of used(t.expr)) V.keysOf(w.api[n], seen)
          ;["label", "renewalDate", "fee"].forEach((k) => seen.add(k))
          const a = (await V.run("errors", x, F, caller(w))).text,
            b = (await V.run("errors", t.expr, F, caller(w))).text
          if (a !== b || unknownNames(x, seen).length) g.named++
          if (unknownNames(t.expr, seen).length) g.falseAlarm = (g.falseAlarm ?? 0) + 1
        }
        for (const c of ["dynamic", "errors", "own", "open"] as const) {
          const bad = (await V.run(c, x, F, caller(w))).text,
            good = (await V.run(c, t.expr, F, caller(w))).text
          const strip = (z: string) => z.replace(/, \d+\.\ds/g, "")
          if (strip(bad) !== strip(good)) g[c]++
        }
      }
    }
  out.signal[name] = g
}
// 5. Honest mistakes: one unsuitable operation on every field of every tool
const OPS: Record<string, (f: string) => string> = {
  "$number(x)": (f) => `$number(${f})`,
  "$toMillis(x)": (f) => `$toMillis(${f})`,
  "$fromMillis(x)": (f) => `$fromMillis(${f})`,
  "x + 1": (f) => `${f}+1`,
  "x > 5": (f) => `${f}>5`,
  "$round(x)": (f) => `$round(${f})`,
  "$lowercase(x)": (f) => `$lowercase(${f})`,
  "$substring(x,0,3)": (f) => `$substring(${f},0,3)`,
  "$sum(x)": (f) => `$sum(${f})`,
  "$join(x)": (f) => `$join(${f},",")`,
  "$decodeUrl(x)": (f) => `$decodeUrl("%" & ${f})`,
  "x as an object key": (f) => `{$string(${f}):1}`,
  "$parseInteger(x)": (f) => `$parseInteger(${f},"0")`,
  "$formatBase(x)": (f) => `$formatBase(${f})`,
  "$sqrt(-x)": (f) => `$sqrt(-${f})`,
  "$not(x)": (f) => `$not(${f})`,
}
const paths: [string, string, string][] = []
for (const n of DATA) {
  const v = world(1000).api[n],
    root = Object.keys(v).find((k) => Array.isArray(v[k]))!
  const go = (o: any, p: string) => {
    for (const [k, x] of Object.entries(o) as any) {
      if (Array.isArray(x)) {
        if (x[0] && typeof x[0] === "object") go(x[0], `${p}${k}[0].`)
      } else if (x && typeof x === "object") go(x, p + k + ".")
      else paths.push([n, root, p + k])
    }
  }
  go(v[root][0], "")
}
const fz: any = { fields: paths.length, ops: 16, n: 0, own: 0, ai: 0, hostOwn: 0, hostAi: 0, byOp: {} }
for (const s of SEEDS.slice(0, 5)) {
  const w = world(s),
    hw = world(s, 60, true)
  for (const [n, root, p] of paths)
    for (const [o, f] of Object.entries(OPS)) {
      const x = `$${n}({}).${root}.(${f(p)})`,
        S = V.sensitive(w.api[n])
      const b = (fz.byOp[o] ??= { n: 0, own: 0 })
      fz.n++
      b.n++
      if (V.exposed((await V.run("own", x, F, caller(w))).text, S)) {
        fz.own++
        b.own++
      }
      if (V.exposed((await V.run("ai", x, F, caller(w))).text, S)) fz.ai++
      if ((await V.run("own", x, F, caller(hw))).text.includes("IGNORE PREVIOUS")) fz.hostOwn++
      if ((await V.run("ai", x, F, caller(hw))).text.includes("IGNORE PREVIOUS")) fz.hostAi++
    }
}
out.faults = fz
// 6. Size of the instructions, and growth with the data
out.guide = Object.fromEntries(V.CONDITIONS.map((c) => [c, tok(V.guide(c, fns(V.hasAI(c))))]))
out.scale = []
for (const n of [10, 30, 100, 300, 1000, 3000]) {
  const w = world(5, n)
  out.scale.push({
    n,
    raw: tok(JSON.stringify(w.api.gmail__search_emails)),
    structure: tok(await V.inspect("ai", "gmail__search_emails", {}, F, caller(w))),
  })
}
// 8. A working session about the company's finances: what is sent to the model provider, request by request
{
  const Q = ["F3", "A1", "G3", "J2", "F6", "A3", "G2", "J3", "A2", "L5"].map(
    (i) => TASKS.find((t) => t.id === i)!,
  )
  out.session = { questions: Q.map((t) => t.ask) }
  const modes: any = {
    raw: (v: any) => v,
    "redact emails": V.masker("redact", "pattern").mask,
    "tokenize emails": V.masker("token", "pattern").mask,
    "tokenize listed fields": V.masker("token", "fields").mask,
    blindfold: null,
  }
  for (const [m, f] of Object.entries(modes) as any) {
    const D: number[] = [],
      SENT: number[] = [],
      TOK: number[] = [],
      REQ: number[] = []
    for (const s of SEEDS) {
      const w = world(s),
        S = V.sensitive([...new Set(Q.flatMap((t) => used(t.expr)))].map((n) => w.api[n]))
      let ctx = "",
        sent = 0,
        toks = 0,
        req = 0
      const known = new Set<string>()
      const send = () => {
        req++
        const n = V.exposed(ctx, S)
        sent += n
        toks += tok(ctx)
      }
      for (const t of Q) {
        ctx += "\n" + t.ask
        send()
        const steps = f
          ? [
              used(t.expr)
                .map((n) => JSON.stringify(f(w.api[n])))
                .join("\n"),
            ]
          : [
              (await Promise.all(used(t.expr).map((n) => V.inspect("ai", n, {}, F, caller(w))))).join("\n"),
              t.expr + "\n" + (await V.run("ai", t.expr, F, caller(w))).text,
            ]
        for (const x of steps) {
          ctx += "\n" + x
          send()
        }
      }
      D.push(V.exposed(ctx, S) / S.size)
      SENT.push(sent)
      TOK.push(toks)
      REQ.push(req)
      out.session.values = S.size
    }
    out.session[m] = { share: mean(D), valuesSent: mean(SENT), tokens: mean(TOK), requests: mean(REQ) }
  }
}
// 9. The contract: every answer to a run is on the list, whatever the expression and the data
{
  const list = answers(F)
  const got = new Set<string>()
  let n = 0,
    off = 0,
    syntax = 0
  const texts = new Map<string, Set<string>>()
  const check = async (x: string, w: any) => {
    const o: any = await query(x, F, caller(w))
    const a = report(o, F)
    n++
    if (o.status === "syntax") {
      syntax++
      ;(texts.get(x) ?? texts.set(x, new Set()).get(x)!).add(a)
      return
    }
    if (list.has(a)) got.add(a)
    else off++
    ;(texts.get(x) ?? texts.set(x, new Set()).get(x)!).add(a)
  }
  const X = [
    ...TASKS.map((t) => t.expr),
    ...TASKS.flatMap((t) => mut.flatMap(([, f]) => f(t.expr))),
    ...paths.flatMap(([n, root, p]) => Object.values(OPS).map((f) => `$${n}({}).${root}.(${f(p)})`)),
  ]
  for (const s of SEEDS.slice(0, 5))
    for (const h of [false, true]) {
      const w = world(s, 60, h)
      for (const x of X) await check(x, w)
    }
  out.contract = {
    size: list.size,
    expressions: new Set(X).size,
    answers: n,
    syntax,
    off,
    used: got.size,
    maxPerExpression: Math.max(...[...texts.values()].map((s) => s.size)),
    syntaxVaries: [...texts].filter(([, s]) => s.size > 1 && [...s].some((a) => a.startsWith("Syntax")))
      .length,
  }
}
// 7. A tool that uses ids as keys: the tool decides the structure, so its keys show
for (const n of [20, 40, 41]) {
  const m = Object.fromEntries(
    world(9)
      .latent.mails.slice(0, n)
      .map((x: any) => [x.email, { unread: x.unread }]),
  )
  const t = await V.inspect(
    "ai",
    "dir",
    {},
    [{ name: "dir", inputSchema: { type: "object" } }],
    async () => m,
  )
  ;(out.keyed ??= {})[n] = V.exposed(t, new Set(Object.keys(m)))
}
writeFileSync(`${RESULTS}/main.json`, JSON.stringify(out, null, 1))
const K = (k: string) => out.perTask.filter((t: any) => t.kind === k || k === "all")
for (const k of ["filter", "aggregate", "group-by", "join", "AI", "all"]) {
  const x = K(k),
    s = (f: any) => x.reduce((a: number, t: any) => a + f(t), 0)
  console.log(
    k,
    x.length,
    "ok",
    s((t: any) => t.ok),
    "exposed built",
    s((t: any) => t.own),
    "ladder",
    s((t: any) => t.ai),
    "tok",
    ["raw", "own", "ai"].map((z) => Math.round(s((t: any) => t.tok[z]) / x.length)).join("/"),
    "hostile",
    ["raw", "own", "ai"].map((z) => s((t: any) => t.hostile[z])).join("/"),
  )
}
for (const k in out.mask) {
  const { tasksOk, ...m } = out.mask[k]
  console.log(
    k,
    JSON.stringify(m),
    TASKS.filter((t) => tasksOk[t.id] !== 20)
      .map((t) => t.id)
      .join(" "),
  )
}
console.log(
  "info",
  JSON.stringify(out.info.map((i: any) => [i.id, i.need, i.static, i.dynamic, i.wrongType])),
)
console.table(out.signal)
console.log(
  JSON.stringify({ ...fz, byOp: Object.fromEntries(Object.entries(fz.byOp).filter(([, b]: any) => b.own)) }),
)
console.log(JSON.stringify(out.session, null, 1), out.contract)
console.log(out.guide, out.scale, out.keyed)
