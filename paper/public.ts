// The public version, ../src/core, under the names the benchmark uses. It needs `npm install` in the root folder.
import { answers, describe, report as tell } from "../src/core/contract.ts"
import { run as query } from "../src/core/query.ts"

export { functionName, problemsWith as badArguments, unknownNames } from "../src/core/check.ts"
export { documented, fieldNames, structure } from "../src/core/structure.ts"
export { answers, describe }

/** The public version calls a mistake that it finds before the run `refused`. The prototype called it `syntax`. */
export const run = async (...args: Parameters<typeof query>): Promise<any> => {
  const outcome = await query(...args)
  return outcome.status === "refused" ? { ...outcome, status: "syntax", calls: [] } : outcome
}
export const report = (outcome: any, tools: any[]) =>
  tell(outcome.status === "syntax" ? { ...outcome, status: "refused" } : outcome, tools)
