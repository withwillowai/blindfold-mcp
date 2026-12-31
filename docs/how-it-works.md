# How it works

```mermaid
flowchart LR
  A[Agent] -- "query" --> G["/mcp<br>execute, inspect"]
  G -- "fixed sentences,<br>structure" --> A
  G --> Q[Query engine]
  Q <-- "calls and data" --> S[Your MCP servers]
  Q -- "result" --> R[(Results in memory)]
  R --> W[Web page]
  R -- "show_result,<br>for the view only" --> V[MCP App in the agent's window]
  U((You)) --- W
  U --- V
```

## One query

1. The agent reads the description of `execute`, which lists your tools as [JSONata](https://jsonata.org) functions.
2. If a tool's output isn't documented, the agent calls `inspect` and gets its structure: names, types, sizes.
3. The agent sends an expression. Blindfold parses it, refuses variable arguments to outside services, and runs it.
4. The result goes to memory, and your page updates.
5. The agent gets one of the sentences in [`contract.ts`](../src/core/contract.ts), plus a link with a random id that only you can open.

## The files

| File                    | What it does                                                 |
| ----------------------- | ------------------------------------------------------------ |
| `src/core/contract.ts`  | **Everything the agent may be told.** Start a review here    |
| `src/core/check.ts`     | Finds mistakes in a query before it runs                     |
| `src/core/query.ts`     | Runs an expression, with limits on time, calls and size      |
| `src/core/structure.ts` | Describes data without its values                            |
| `src/gateway.ts`        | The MCP server for agents                                    |
| `src/connections.ts`    | Your MCP servers: connecting, tools, reconnecting            |
| `src/upstream-auth.ts`  | OAuth towards your servers                                   |
| `src/agent-auth.ts`     | OAuth for agents that connect to Blindfold                   |
| `src/app.ts`            | HTTP: `/mcp`, the API and the pages                          |
| `src/stdio.ts`          | Passes messages between a stdio agent and the running server |
| `src/ui/`               | The MCP App and the web page. They share `view.ts`           |

## Decisions worth knowing

**Two keys.** Your key opens the results. The agent's key opens `/mcp`. An agent's configuration never holds anything that opens the results.

**One process.** `blindfold-mcp stdio` doesn't connect to your servers. It passes messages to the one Blindfold server on the computer and starts it when needed. A server started that way stops after 30 minutes without agents or open pages. This matters for MCP Apps: some clients open a second connection for the view, and it has to find the same results.

**The result isn't in the tool result.** Clients differ in which parts of a tool result they give to the model, so Blindfold puts only a run id there. The view then calls `show_result`, which is marked `visibility: ["app"]`. Clients must keep such tools from the model. As a second barrier, Blindfold offers it only on connections that declare support for MCP Apps. If you use a client that gets this wrong, set `BLINDFOLD_INLINE_RESULTS=false`.

**TypeScript that Node.js can run.** From a clone, Node.js runs `src` directly and the server bundles the browser code in memory. `npm run build` uses [tsup](https://tsup.egoist.dev) to make `dist`, the JavaScript that npm publishes.
