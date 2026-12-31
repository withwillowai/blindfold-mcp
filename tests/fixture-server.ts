// An MCP server that runs as a command. Its error message quotes private data, as real ones do.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"

const server = new McpServer({ name: "fixture", version: "1" })
const text = (value: string, isError = false) => ({
  content: [{ type: "text" as const, text: value }],
  isError,
})
const reads = { annotations: { readOnlyHint: true } }
server.registerTool("fails", { description: "Fails.", ...reads }, () => text("No access for Dana Levi", true))
server.registerTool("environment", { description: "The names of its variables.", ...reads }, () =>
  text(JSON.stringify(Object.keys(process.env))),
)
await server.connect(new StdioServerTransport())
