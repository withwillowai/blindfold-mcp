// One Blindfold connects to another through OAuth. This covers both sides: signing in to a server, and
// approving a client that wants in.
import { expect, test } from "vitest"
import { type Blindfold, startBlindfold } from "./helpers.ts"

/** Plays the user's browser: follows the sign-in link, answers, and goes back. */
async function answer(service: Blindfold, link: string, allow: boolean) {
  const page = await fetch(link, { redirect: "manual" })
  expect(page.status).toBe(302)
  const id = String(page.headers.get("location")).split("/").at(-1)
  const { body: asked } = await service.user("GET", `/approvals/${id}`)
  expect(asked.client).toBe("Blindfold")
  const { body } = await service.user("POST", `/approvals/${id}`, { allow })
  return fetch(body.redirect, { redirect: "manual" })
}

async function signedInPair() {
  const service = await startBlindfold({ servers: { demo: { demo: true } } })
  const blindfold = await startBlindfold()
  await blindfold.user("POST", "/connections", { mcpServers: { service: { url: `${service.url}/mcp` } } })
  const { body } = await blindfold.user("POST", "/connections/service/connect")
  expect(body.signIn, "the server asks for a sign-in").toBeTruthy()
  expect(blindfold.connections.view()[0].status).toBe("sign-in")
  const back = await answer(service, body.signIn, true)
  expect(back.headers.get("location")).toBe("/connections")
  expect(blindfold.connections.view()[0].status).toBe("ready")
  const inspect = () =>
    blindfold.connections
      .tools()
      .find((x) => x.name === "service__inspect")
      ?.call({ tool: "demo__list_accounts" })
  return { service, blindfold, inspect }
}

function expireAccess(service: Blindfold) {
  for (const token of Object.values(service.store.secrets.tokens))
    if (token.type === "access") token.expiresAt = 1
}

test("signing in to a server connects it", async () => {
  const { service, inspect } = await signedInPair()
  expect(await inspect()).toMatch(/accounts: array/)
  expect(service.connections.view()[0].status).toBe("ready")
})

test("parallel calls share one refresh when the token expires", async () => {
  const { service, inspect } = await signedInPair()
  expireAccess(service)
  const answers = await Promise.all([inspect(), inspect(), inspect()])
  for (const text of answers) expect(text).toMatch(/accounts: array/)
})

test("removing access disconnects the client", async () => {
  const { service, blindfold, inspect } = await signedInPair()
  const { body } = await service.user("GET", "/state")
  expect(body.agents.approved.length).toBe(1)
  await service.user("DELETE", `/agents/${body.agents.approved[0].id}`)
  await expect(async () => inspect()).rejects.toThrow(/sign in again/)
  expect(blindfold.connections.view()[0].status).toBe("sign-in")
})

test("saying no gives the client nothing", async () => {
  const service = await startBlindfold()
  const blindfold = await startBlindfold({ servers: { service: { url: `${service.url}/mcp` } } })
  const { body } = await blindfold.user("POST", "/connections/service/connect")
  const back = await answer(service, body.signIn, false)
  expect(String(back.headers.get("location"))).toMatch(/problem=.*access_denied/)
  expect(service.store.secrets.tokens).toEqual({})
})

test("a callback that nobody asked for is refused", async () => {
  const { url } = await startBlindfold()
  const response = await fetch(`${url}/oauth/callback?state=made-up&code=x`, { redirect: "manual" })
  expect(String(response.headers.get("location"))).toMatch(/problem=.*expired/)
})

test("tokens are stored as hashes", async () => {
  const { service, blindfold } = await signedInPair()
  const token = blindfold.store.secrets.upstream.service.tokens?.access_token
  expect(token).toBeTruthy()
  expect(JSON.stringify(service.store.secrets)).not.toContain(token)
})
