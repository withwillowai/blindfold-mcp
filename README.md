<p align="center">
  <img src="docs/images/banner.png" alt="Blindfold. Your agent does the work. Only you see the data.">
</p>
<p align="center">
  <a href="https://github.com/withwillowai/blindfold-mcp/actions/workflows/ci.yml"><img src="https://github.com/withwillowai/blindfold-mcp/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://www.npmjs.com/package/blindfold-mcp"><img src="https://img.shields.io/npm/v/blindfold-mcp" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

# Blindfold

Blindfold is an MCP server that sits between your agent and your other MCP servers. The agent writes a query over your tools, Blindfold runs it, and **you** get the result, in the browser or inside your agent's window. The agent learns only that the run finished.

![The results page. Each result shows your data, and below it the one sentence that the agent was told.](docs/images/results.png)

```text
You     How much is overdue per customer?

Agent   inspect  crm__list_invoices
        → { data: array (5 items) of { customer: string, amount_due: number, status: string, ... } }

Agent   execute  $crm__list_invoices({}).data[status="overdue"]{ customer: $sum(amount_due) }
        → The run finished. The user has the result.
```

## Start

You need [Node.js](https://nodejs.org) 22 or later.

```sh
npx blindfold-mcp
```

Your browser opens. Choose **Use demo data** to try it with made-up company financials, or connect your own servers. Then connect your agent:

```sh
claude mcp add blindfold -- npx -y blindfold-mcp stdio
```

For Cursor, Claude Desktop and others, add this to the MCP configuration:

```json
{
  "mcpServers": {
    "blindfold": { "command": "npx", "args": ["-y", "blindfold-mcp", "stdio"] }
  }
}
```

> [!IMPORTANT]
> Remove your original MCP servers from the agent. As long as they're there, the agent can call them directly and see everything.

## What it does

- **Connects MCP servers** by web address or command, or from the `mcpServers` JSON you already have.
- **Signs in with OAuth**, including automatic registration, PKCE and token refresh. API keys in headers work too.
- **Lets queries use only tools that read.** A tool that isn't marked read-only stays off until you turn it on.
- **Shows results in the browser or in the agent's window** through [MCP Apps](https://github.com/modelcontextprotocol/ext-apps).
- **Runs on your computer or on a server**, where agents connect with a key or with OAuth.
- **Keeps results in memory only.** They're never written to disk.

![The connections page, with a switch for each tool.](docs/images/connections.png)

## See results inside your agent

Clients that support MCP Apps show the result right under the tool call. The view gets your data through a tool that is offered to the view and not to the model.

| Client                                           | How                                                                                                                          |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Claude Desktop, Cursor, and others with MCP Apps | Built in                                                                                                                     |
| Claude Code in the terminal                      | With [AgentPolyfill](https://github.com/idosal/AgentPolyfill), see below                                                     |
| Pi, OpenCode in the terminal                     | With AgentPolyfill: [Pi](https://agentpolyfill.com/guide/apps#pi), [OpenCode](https://agentpolyfill.com/guide/apps#opencode) |
| Everything else                                  | The agent gives you a link that only you can open                                                                            |

### Claude Code

[AgentPolyfill](https://github.com/idosal/AgentPolyfill) is an independent community project that brings MCP Apps to the Claude Code terminal. Run this inside Claude Code, then start a new session:

```text
/plugin install mcp-apps-cli --marketplace idosal/AgentPolyfill
```

It needs Claude Code 2.1.329 or later and a Chromium-based browser. iTerm2, kitty and Ghostty show real graphics, and other terminals show text. To click inside a result, use the fullscreen layout: `/tui fullscreen`.

If your Blindfold runs on a server, add it to Claude Code with the agent key (the command is on the **Agents** page). The polyfill opens its own connection and can't sign in with OAuth.

## Run it on a server

```sh
git clone https://github.com/withwillowai/blindfold-mcp && cd blindfold-mcp
echo "BLINDFOLD_DOMAIN=blindfold.example.com" > .env
docker compose up -d
docker compose exec blindfold node dist/cli.js open --no-open   # prints your sign-in link
```

This starts Blindfold behind [Caddy](https://caddyserver.com), which gets the HTTPS certificate. Agents connect to `https://blindfold.example.com/mcp`. In Claude on the web and similar clients, add that address as a custom connector and approve it in Blindfold.

One Blindfold is for one person: whoever has the key sees all results. See [Deploying](docs/deploying.md) for running it without Docker, backups and updates.

## Settings

Everything has a default. [`.env.example`](.env.example) describes each variable.

| Variable                   | Default                     |                                                       |
| -------------------------- | --------------------------- | ----------------------------------------------------- |
| `PORT`                     | `4321`                      |                                                       |
| `BLINDFOLD_HOST`           | `127.0.0.1`                 | The network address to listen on                      |
| `BLINDFOLD_PUBLIC_URL`     | `http://localhost:4321`     | The address people and agents use. Set it on a server |
| `BLINDFOLD_HOME`           | `~/.blindfold`              | Where configuration and keys are kept                 |
| `BLINDFOLD_KEY`            | created for you             | Your key. It opens the results                        |
| `BLINDFOLD_AGENT_KEY`      | created for you             | The agents' key. It opens `/mcp` only                 |
| `BLINDFOLD_INLINE_RESULTS` | `true`                      | Show results in clients with MCP Apps                 |
| `BLINDFOLD_ALLOW_COMMANDS` | `true`, on a server `false` | Let the web page add servers that run as a command    |

### Connections

The web page writes `config.json` in `BLINDFOLD_HOME`. You can edit it by hand and restart:

```json
{
  "mcpServers": {
    "crm": {
      "url": "https://crm.example.com/mcp",
      "headers": { "Authorization": "Bearer ${CRM_TOKEN}" },
      "names": "documented"
    },
    "files": { "command": "npx", "args": ["-y", "my-files-server"], "allow": ["search"] }
  },
  "ai": { "url": "http://localhost:11434/v1", "model": "qwen3" }
}
```

| Field           | Meaning                                                                                                                                                                                                                           |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allow`, `deny` | Turn single tools on or off. Allow only tools that just read.                                                                                                                                                                     |
| `arguments`     | `"fixed"`: arguments must be written out in the query, so data can't travel to that service. The default for servers with a `url`. `"any"` lifts it.                                                                              |
| `names`         | `"documented"` or a list: the agent sees only these field names. The default is `"all"`, up to 40 per object.                                                                                                                     |
| `oauth`         | `clientId`, `clientSecret` and `scope`, for services without automatic registration.                                                                                                                                              |
| `ai`            | Optional. An OpenAI-compatible model that queries can use as `$ai__classify` and `$ai__extract`. It reads the texts it's given, so run it yourself if they must stay with you. `apiKey` is the _name_ of an environment variable. |

Servers that offer only the older HTTP+SSE transport aren't supported.

## What the agent can learn

After a query, the agent gets one of a [fixed list of sentences](src/core/contract.ts). A query with a mistake in it is refused before it runs, and that explanation is made from the query and the list of tools, never from data. After `inspect`, it gets field names, types and sizes. Every answer is checked against that contract on its way out.

**What Blindfold doesn't protect against:**

- **An agent with a shell on the same computer.** It could read `~/.blindfold` or call your services itself. Run Blindfold on another machine if that matters to you.
- **Slow leaks.** Sizes, timing and whether a result is empty are visible. A hostile agent could learn from them bit by bit.
- **Field names.** A tool that uses customer names as field names shows them, unless you set `names`.
- **You.** If you paste a result into the chat, the agent has it.

The [`paper`](paper) folder has the benchmark and the attacks from the paper about Blindfold, with their results.

Read [SECURITY.md](SECURITY.md) before you use it with sensitive data. Blindfold is young and hasn't had an independent audit.

## Contributing

Clone it, `npm install`, `npm run dev`: Node.js runs the TypeScript directly. [CONTRIBUTING.md](CONTRIBUTING.md) has the rest, and [How it works](docs/how-it-works.md) is a short tour of the code.

## License

[MIT](LICENSE). The font is [Figtree](https://github.com/erikdkennedy/figtree), see [third-party licenses](THIRD_PARTY_LICENSES.md).

© [Willow](https://withwillow.ai). Developed by [Shalev Shalit](https://github.com/shalevshalit).
