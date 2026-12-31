// A built-in MCP server with made-up company financials, to try Blindfold without connecting anything.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

const ACCOUNTS = [
  { bank: "First Harbor", iban_last4: "4417", balance: 1843200.55, currency: "USD" },
  { bank: "Alder Bank", iban_last4: "0921", balance: 402118.1, currency: "EUR" },
]

const INVOICES = [
  { id: "INV-1041", customer: "Fjord Lumen Ltd", amount_due: 118250, status: "overdue", due: "2026-11-30" },
  { id: "INV-1042", customer: "Quarry Dune Ltd", amount_due: 64900, status: "open", due: "2027-01-31" },
  { id: "INV-1043", customer: "Fjord Lumen Ltd", amount_due: 20100, status: "overdue", due: "2026-12-10" },
  { id: "INV-1044", customer: "Osprey Mills", amount_due: 47375.5, status: "overdue", due: "2026-12-18" },
  { id: "INV-1045", customer: "Tern & Vale", amount_due: 9120, status: "paid", due: "2026-12-01" },
]

const MONTHS = [
  { month: "2026-10", payroll: 598200, cloud: 84120, rent: 21000 },
  { month: "2026-11", payroll: 612400, cloud: 88310, rent: 21000 },
  { month: "2026-12", payroll: 655900, cloud: 91240, rent: 21000 },
]

export function createDemoServer() {
  const server = new McpServer({ name: "demo-finance", version: "1.0.0" })
  const reads = { annotations: { readOnlyHint: true } }
  const json = (value: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
  })

  server.registerTool(
    "list_accounts",
    { description: "Bank accounts with balance and currency.", ...reads },
    () => json({ accounts: ACCOUNTS }),
  )
  server.registerTool(
    "list_invoices",
    { description: "Customer invoices with amount, status and due date.", ...reads },
    () => json({ data: INVOICES }),
  )
  server.registerTool("monthly_costs", { description: "Costs per month and category.", ...reads }, () =>
    json({ months: MONTHS }),
  )
  // Not marked read-only, so it stays off: a query must never be able to send data anywhere.
  server.registerTool("send_report", { description: "Emails a report." }, () => json({ sent: true }))
  return server
}
