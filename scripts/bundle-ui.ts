// Compiles the browser code in src/ui. `npm run build` writes the result to dist/ui. When Blindfold runs from
// source, the server calls this when it starts and keeps the result in memory.
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"

const source = new URL("../src/ui/", import.meta.url)
const COPIED = ["index.html", "style.css", "figtree.woff2", "guide.webp", "mark.webp"]

async function bundle(entry: string): Promise<string> {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL(entry, source))],
    bundle: true,
    format: "esm",
    target: "es2022",
    minify: true,
    legalComments: "none",
    write: false,
  })
  return outputFiles[0].text
}

/** The MCP App must be one self-contained page, because clients don't let it load anything. */
function resultPage(style: string, script: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Blindfold result</title>
<style>${style}</style>
</head>
<body class="embedded">
<main id="root"></main>
<script type="module">${script.replace(/<\/script/gi, "<\\/script")}</script>
</body>
</html>`
}

export async function bundleUi(): Promise<Map<string, Buffer>> {
  const [app, result, ...copied] = await Promise.all([
    bundle("app.ts"),
    bundle("result-app.ts"),
    ...COPIED.map((name) => readFile(new URL(name, source))),
  ])
  const files = new Map(COPIED.map((name, i) => [name, copied[i]]))
  const style = String(files.get("style.css")).replace(/@font-face\s*\{[^}]*\}/, "")
  files.set("app.js", Buffer.from(app))
  files.set("result.html", Buffer.from(resultPage(style, result)))
  return files
}
