import { statSync } from "node:fs"
import { expect, test } from "vitest"
import { checkSpec, expand } from "../src/connections.ts"
import { readSettings } from "../src/settings.ts"
import { Store } from "../src/store.ts"
import { toCsv } from "../src/ui/view.ts"
import { tempHome } from "./helpers.ts"

test("the defaults are for one person on one computer", () => {
  const settings = readSettings({})
  expect(settings.host).toBe("127.0.0.1")
  expect(settings.publicUrl).toBe("http://localhost:4321")
  expect(settings.allowCommands).toBe(true)
})

test("a public address turns on the safer defaults and must be https", () => {
  expect(readSettings({ BLINDFOLD_PUBLIC_URL: "https://b.example.com" }).allowCommands).toBe(false)
  expect(() => readSettings({ BLINDFOLD_PUBLIC_URL: "http://b.example.com" })).toThrow(/https/)
  expect(() => readSettings({ BLINDFOLD_PUBLIC_URL: "https://b.example.com/x" })).toThrow(/path/)
})

test("weak or shared keys are refused", () => {
  expect(() => readSettings({ BLINDFOLD_KEY: "secret" })).toThrow(/24 characters/)
  const key = "x".repeat(32)
  expect(() => readSettings({ BLINDFOLD_KEY: key, BLINDFOLD_AGENT_KEY: key })).toThrow(/must differ/)
})

test("secrets are readable by their owner only", { skip: process.platform === "win32" }, () => {
  const store = new Store({ home: tempHome() })
  expect(statSync(store.secretsPath).mode & 0o777).toBe(0o600)
  expect(store.userKey).not.toBe(store.agentKey)
})

test("a server entry is checked", () => {
  expect(checkSpec("crm", { url: "https://x.example/mcp", type: "http" })).toEqual({
    url: "https://x.example/mcp",
  })
  expect(() => checkSpec("crm", {})).toThrow(/url or a command/)
  expect(() => checkSpec("crm", { url: "ftp://x" })).toThrow(/https/)
  expect(() => checkSpec("a b", { command: "x" })).toThrow(/name/)
  expect(() => checkSpec("ai", { command: "x" })).toThrow(/taken/)
})

test("${NAME} stands for an environment variable", () => {
  const spec = { headers: { Authorization: "Bearer ${TOKEN}" } }
  expect(expand(spec, { TOKEN: "t" })).toEqual({ headers: { Authorization: "Bearer t" } })
  expect(() => expand(spec, {})).toThrow(/TOKEN isn't set/)
})

test("CSV escapes quotes and formulas", () => {
  expect(
    toCsv([
      { a: 'x "y"', b: -5 },
      { a: "=1+1", b: null },
    ]),
  ).toBe('a,b\r\n"x ""y""",-5\r\n\'=1+1,')
  expect(toCsv({ a: 1 })).toBe(undefined)
})
