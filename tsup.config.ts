import { mkdir, writeFile } from "node:fs/promises"
import { defineConfig } from "tsup"
import { bundleUi } from "./scripts/bundle-ui.ts"

export default defineConfig({
  entry: ["src/cli.ts"],
  format: "esm",
  target: "node22",
  platform: "node",
  clean: true,
  define: { COMPILED: "true" },
  async onSuccess() {
    await mkdir("dist/ui", { recursive: true })
    for (const [name, content] of await bundleUi()) await writeFile(`dist/ui/${name}`, content)
  },
})
