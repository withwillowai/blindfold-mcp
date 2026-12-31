# Security

## Reporting a problem

Please don't open a public issue. Use [private vulnerability reporting](https://github.com/withwillowai/blindfold-mcp/security/advisories/new) on GitHub. Include the steps to reproduce it. We answer as soon as we can, and credit you in the release notes if you like.

Only the latest release gets fixes.

A way for an agent to get data through `/mcp` that the list below doesn't mention is always a security problem, even when it's slow or awkward.

## What Blindfold protects

An agent that can only talk to `/mcp` shouldn't learn the values in your data. It can learn:

- names, types, formats and sizes in the structure of a tool's output
- whether a run finished, was empty, hit a limit, or failed, and in which tool
- how long a run took
- what is wrong with its own query, when it has a mistake
- which field names in its own query it hasn't been shown

An agent that runs many queries can combine these. For example, "is the result of this filter empty?" answers a yes-or-no question about your data. Blindfold makes this slow and visible (every run is on your page), not impossible.

## What it doesn't protect

- **The computer it runs on.** A program that runs as the same user can read the keys and tokens in the data folder. Many coding agents have a shell, so this includes them.
- **Your MCP servers from your agent**, if the agent is still connected to them directly.
- **Tools you turn on yourself** that write or send. A query could pass data to them.
- **Clients that break the MCP Apps rules** by giving app-only tools to the model. Set `BLINDFOLD_INLINE_RESULTS=false` for those.
- **Availability.** An agent can write a query that keeps the process busy, for example with a slow regular expression.

## How it's built

- The user's key and the agent's key are separate, and OAuth tokens for agents are good for `/mcp` only.
- The browser session is an `HttpOnly`, `SameSite=Strict` cookie. The API refuses requests from other sites.
- Pages have a strict content security policy, and results are drawn as text, never as HTML.
- Files with secrets have mode `0600`. Tokens issued to agents are stored as hashes. Tokens for your servers are stored as they are, because Blindfold has to use them.
- Servers that run as a command get a short list of standard variables, not Blindfold's own.
