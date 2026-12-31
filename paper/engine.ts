// Which engine the benchmark tests: the prototype behind the paper's numbers, or, with CORE=public, the one in ../src.
const open = process.env.CORE === "public"
const engine: any = open ? await import("./public.ts") : await import("./prototype.js")
export const {
  run,
  report,
  answers,
  describe,
  structure,
  documented,
  badArguments,
  fieldNames,
  functionName,
  unknownNames,
} = engine
export const RESULTS = open ? "results/public" : "results"
