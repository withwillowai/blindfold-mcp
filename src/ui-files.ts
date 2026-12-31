// The files of the web page and the MCP App, by name.
import { readdir, readFile } from "node:fs/promises"

/** Set by tsup.config.ts, so the published package has only the second half of `load`. */
declare const COMPILED: boolean | undefined

export type UiFiles = Map<string, Buffer>

async function load(): Promise<UiFiles> {
  if (typeof COMPILED === "undefined") {
    const { bundleUi } = await import("../scripts/bundle-ui.ts")
    return bundleUi()
  }
  const folder = new URL("./ui/", import.meta.url)
  const names = await readdir(folder)
  return new Map(await Promise.all(names.map(async (n) => [n, await readFile(new URL(n, folder))] as const)))
}

let files: Promise<UiFiles> | undefined

export function uiFiles(): Promise<UiFiles> {
  files ??= load()
  return files
}
