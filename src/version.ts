import { readFileSync } from "node:fs"

// package.json is one level up, both from src and from dist.
export const VERSION: string = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version
