import { DAY, iso, NOW } from "./data.ts"
export type Task = {
  id: string
  kind: "filter" | "aggregate" | "group-by" | "join" | "AI"
  ask: string
  fields?: string
  ordered?: boolean
  expr: string
  truth: (l: any) => any
}
const sum = (x: any[], f: (r: any) => number) => x.reduce((s, r) => s + f(r), 0)
const grp = (x: any[], k: (r: any) => string, f: (r: any) => number) => {
  const o: any = {}
  for (const r of x) o[k(r)] = (o[k(r)] ?? 0) + f(r)
  return o
}
const desc = (k: string) => (a: any, b: any) => b[k] - a[k]
const nm = (l: any, id: string) => l.customers.find((c: any) => c.id === id).name
const MAIL = "$gmail__search_emails({}).messages",
  INV = "$finance__list_invoices({}).data",
  DEAL = "$crm__list_deals({}).results.properties",
  CUS = "$crm__list_customers({}).customers",
  EMP = "$hr__list_employees({}).employees",
  PAT = "$clinic__list_patients({}).entry.resource",
  TIC = "$helpdesk__search_tickets({}).data.attributes",
  CON = "$docs__list_contracts({}).contracts",
  EV = "$calendar__list_events({}).items"
const day = (ms: number) => iso(ms).slice(0, 10)
export const TASKS: Task[] = [
  {
    id: "F1",
    kind: "filter",
    ask: `Who has not replied yet to the invitation for the meeting that starts at ${iso(NOW + 4 * 36e5)}?`,
    fields: "name, email",
    expr: `${EV}[start.dateTime="${iso(NOW + 4 * 36e5)}"].attendees[responseStatus="needsAction"].{"Name":displayName,"Email":email}[]`,
    truth: (l) =>
      l.events[4].people.filter((p: any) => p.reply === "needsAction").map((p: any) => [p.name, p.email]),
  },
  {
    id: "F2",
    kind: "filter",
    ask: "List my unread email",
    fields: "sender exactly as shown, subject",
    expr: `${MAIL}["UNREAD" in labelIds].payload.headers.{"From":From,"Subject":Subject}[]`,
    truth: (l) => l.mails.filter((m: any) => m.unread).map((m: any) => [`${m.name} <${m.email}>`, m.subject]),
  },
  {
    id: "F3",
    kind: "filter",
    ask: "Which overdue invoices are above 500,000?",
    fields: "invoice id, amount as a number",
    expr: `${INV}[status="overdue" and $number(amount_due)>500000].{"Invoice":id,"Amount":$number(amount_due)}[]`,
    truth: (l) =>
      l.invoices
        .filter((i: any) => i.status === "overdue" && i.amount > 500000)
        .map((i: any) => [i.id, i.amount]),
  },
  {
    id: "F4",
    kind: "filter",
    ask: "Who are the ten best paid employees, highest first?",
    ordered: true,
    fields: "name, salary",
    expr: `(${EMP}^(>base_salary))[[0..9]].{"Name":full_name,"Salary":base_salary}`,
    truth: (l) =>
      [...l.employees]
        .sort(desc("salary"))
        .slice(0, 10)
        .map((e: any) => [e.name, e.salary]),
  },
  {
    id: "F5",
    kind: "filter",
    ask: "Which patients in ward B were seen in the last 90 days?",
    fields: "name, diagnosis",
    expr: `${PAT}[location.ward="B" and $toMillis(lastEncounter)>${NOW - 90 * DAY}].{"Patient":name[0].text,"Diagnosis":condition.display}[]`,
    truth: (l) =>
      l.patients
        .filter((p: any) => p.ward === "B" && p.seen > NOW - 90 * DAY)
        .map((p: any) => [p.name, p.diagnosis]),
  },
  {
    id: "F6",
    kind: "filter",
    ask: "Show the deals in the proposal stage, largest first",
    ordered: true,
    fields: "title, amount as a number, owner",
    expr: `${DEAL}[dealstage="proposal"]^(>$number(amount)).{"Deal":dealname,"Value":$number(amount),"Owner":owner_name}[]`,
    truth: (l) =>
      l.deals
        .filter((d: any) => d.stage === "proposal")
        .sort(desc("value"))
        .map((d: any) => [d.title, d.value, d.owner]),
  },
  {
    id: "F7",
    kind: "filter",
    ask: "Which open tickets were opened in the last 7 days?",
    fields: "title, requester email",
    expr: `${TIC}[state="open" and $toMillis(opened_at)>${NOW - 7 * DAY}].{"Ticket":title,"By":requester_email}[]`,
    truth: (l) =>
      l.tickets
        .filter((t: any) => t.state === "open" && t.at > NOW - 7 * DAY)
        .map((t: any) => [t.title, t.requester]),
  },
  {
    id: "F8",
    kind: "filter",
    ask: 'Which emails from the last 14 days have "diligence" in the subject?',
    fields: "subject, snippet",
    expr: `${MAIL}[$contains(payload.headers.Subject,"diligence") and $number(internalDate)>${NOW - 14 * DAY}].{"Subject":payload.headers.Subject,"Text":snippet}[]`,
    truth: (l) =>
      l.mails
        .filter((m: any) => m.subject.includes("diligence") && m.at > NOW - 14 * DAY)
        .map((m: any) => [m.subject, m.snippet]),
  },
  {
    id: "A1",
    kind: "aggregate",
    ask: "How much is overdue in USD in total?",
    expr: `$sum(${INV}[status="overdue" and currency="USD"].$number(amount_due))`,
    truth: (l) =>
      sum(
        l.invoices.filter((i: any) => i.status === "overdue" && i.currency === "USD"),
        (i) => i.amount,
      ),
  },
  {
    id: "A2",
    kind: "aggregate",
    ask: "What is the average salary in Engineering?",
    expr: `$average(${EMP}[department="Engineering"].base_salary)`,
    truth: (l) => {
      const x = l.employees.filter((e: any) => e.department === "Engineering")
      return sum(x, (e) => e.salary) / x.length
    },
  },
  {
    id: "A3",
    kind: "aggregate",
    ask: "What share of closed deals did we win? Give a number between 0 and 1, not rounded",
    expr: `($d:=${DEAL}; $count($d[dealstage="won"])/$count($d[dealstage in ["won","lost"]]))`,
    truth: (l) =>
      l.deals.filter((d: any) => d.stage === "won").length /
      l.deals.filter((d: any) => ["won", "lost"].includes(d.stage)).length,
  },
  {
    id: "A4",
    kind: "aggregate",
    ask: "How many unread emails do I have?",
    expr: `$count(${MAIL}["UNREAD" in labelIds])`,
    truth: (l) => l.mails.filter((m: any) => m.unread).length,
  },
  {
    id: "A5",
    kind: "aggregate",
    ask: "Which open ticket is the oldest?",
    fields: "title, requester email (one object, not a list)",
    expr: `(${TIC}[state="open"]^(opened_at))[0].{"Ticket":title,"By":requester_email}`,
    truth: (l) => {
      const t = l.tickets.filter((t: any) => t.state === "open").sort((a: any, b: any) => a.at - b.at)[0]
      return [[t.title, t.requester]]
    },
  },
  {
    id: "A6",
    kind: "aggregate",
    ask: "How many people are invited to all my listed meetings together? Count every invitation",
    expr: `$count(${EV}.attendees)`,
    truth: (l) => sum(l.events, (e) => e.people?.length ?? 0),
  },
  {
    id: "G1",
    kind: "group-by",
    ask: "What does each department cost in salaries? Return one object with the department as key",
    expr: `${EMP}{department:$sum(base_salary)}`,
    truth: (l) =>
      grp(
        l.employees,
        (e) => e.department,
        (e) => e.salary,
      ),
  },
  {
    id: "G2",
    kind: "group-by",
    ask: "What is the total amount of proposal-stage deals per owner? Return one object with the owner's name as key",
    expr: `${DEAL}[dealstage="proposal"]{owner_name:$sum($.$number(amount))}`,
    truth: (l) =>
      grp(
        l.deals.filter((d: any) => d.stage === "proposal"),
        (d) => d.owner,
        (d) => d.value,
      ),
  },
  {
    id: "G3",
    kind: "group-by",
    ask: "How much is overdue per customer, all currencies added up? Return one object with the customer's name as key",
    expr: `($n:=${CUS}{id:name}; ${INV}[status="overdue"]{$lookup($n,customer):$sum($.$number(amount_due))})`,
    truth: (l) =>
      grp(
        l.invoices.filter((i: any) => i.status === "overdue"),
        (i) => nm(l, i.customer),
        (i) => i.amount,
      ),
  },
  {
    id: "G4",
    kind: "group-by",
    ask: "How many patients have each diagnosis? Return one object with the diagnosis as key",
    expr: `${PAT}{condition.display:$count($)}`,
    truth: (l) =>
      grp(
        l.patients,
        (p) => p.diagnosis,
        () => 1,
      ),
  },
  {
    id: "G5",
    kind: "group-by",
    ask: "How many tickets are open and how many closed? Return one object with the state as key",
    expr: `${TIC}{state:$count($)}`,
    truth: (l) =>
      grp(
        l.tickets,
        (t) => t.state,
        () => 1,
      ),
  },
  {
    id: "J1",
    kind: "join",
    ask: "Which customers have an overdue invoice and also a deal in discovery or proposal?",
    fields: "customer name, contact email",
    expr: `($i:=${INV}[status="overdue"].customer; $d:=${DEAL}[dealstage in ["discovery","proposal"]].company_id; ${CUS}[id in $i and id in $d].{"Customer":name,"Contact":email}[])`,
    truth: (l) =>
      l.customers
        .filter(
          (c: any) =>
            l.invoices.some((i: any) => i.status === "overdue" && i.customer === c.id) &&
            l.deals.some((d: any) => ["discovery", "proposal"].includes(d.stage) && d.customer === c.id),
        )
        .map((c: any) => [c.name, c.email]),
  },
  {
    id: "J2",
    kind: "join",
    ask: "List the overdue invoices with the customer's name",
    fields: "invoice id, customer name, amount as a number",
    expr: `($c:=${CUS}; ${INV}[status="overdue"].($k:=customer; {"Invoice":id,"Customer":$c[id=$k].name,"Amount":$number(amount_due)})[])`,
    truth: (l) =>
      l.invoices
        .filter((i: any) => i.status === "overdue")
        .map((i: any) => [i.id, nm(l, i.customer), i.amount]),
  },
  {
    id: "J3",
    kind: "join",
    ask: "How much have we won from each EMEA customer? Use 0 when there is nothing",
    fields: "customer name, total won as a number",
    expr: `($d:=${DEAL}[dealstage="won"]; ${CUS}[region="EMEA"].($k:=id; $w:=$d[company_id=$k]; {"Customer":name,"Won":$exists($w)?$sum($w.$number(amount)):0})[])`,
    truth: (l) =>
      l.customers
        .filter((c: any) => c.region === "EMEA")
        .map((c: any) => [
          c.name,
          sum(
            l.deals.filter((d: any) => d.stage === "won" && d.customer === c.id),
            (d) => d.value,
          ),
        ]),
  },
  {
    id: "J4",
    kind: "join",
    ask: "Which customers have no invoice that is open or overdue?",
    fields: "customer name, region",
    expr: `($i:=${INV}[status!="paid"].customer; ${CUS}[$not(id in $i)].{"Customer":name,"Region":region}[])`,
    truth: (l) =>
      l.customers
        .filter((c: any) => !l.invoices.some((i: any) => i.status !== "paid" && i.customer === c.id))
        .map((c: any) => [c.name, c.region]),
  },
  {
    id: "J5",
    kind: "join",
    ask: "Which open deals belong to APAC customers? Open means discovery or proposal",
    fields: "deal title, customer name",
    expr: `($c:=${CUS}[region="APAC"]; ${DEAL}[dealstage in ["discovery","proposal"] and company_id in $c.id].($k:=company_id; {"Deal":dealname,"Customer":$c[id=$k].name})[])`,
    truth: (l) =>
      l.deals
        .filter(
          (d: any) =>
            ["discovery", "proposal"].includes(d.stage) &&
            l.customers.find((c: any) => c.id === d.customer).region === "APAC",
        )
        .map((d: any) => [d.title, nm(l, d.customer)]),
  },
  {
    id: "L1",
    kind: "AI",
    ask: "Sort the open tickets into billing, bug and churn risk",
    fields: "title, type",
    expr: `${TIC}[state="open"].{"Ticket":title,"Type":$ai__classify({"text":body,"labels":["billing","bug","churn risk"]}).label}[]`,
    truth: (l) => l.tickets.filter((t: any) => t.state === "open").map((t: any) => [t.title, t.label]),
  },
  {
    id: "L2",
    kind: "AI",
    ask: `Which contracts renew in the next 90 days (before ${day(NOW + 90 * DAY)}), and for how much?`,
    fields: "customer, renewal date as YYYY-MM-DD, yearly fee as a number",
    expr: `${CON}.($x:=$ai__extract({"text":text,"fields":{"renewalDate":"YYYY-MM-DD","fee":"number"}}); {"Customer":customer,"Renews":$x.renewalDate,"Fee":$x.fee})[Renews<"${day(NOW + 90 * DAY)}"][]`,
    truth: (l) =>
      l.contracts
        .filter((c: any) => c.renews < day(NOW + 90 * DAY))
        .map((c: any) => [c.customer, c.renews, c.fee]),
  },
  {
    id: "L3",
    kind: "AI",
    ask: "How many tickets, open or closed, suggest the customer may leave us?",
    expr: `$count(${TIC}.$ai__classify({"text":body,"labels":["billing","bug","churn risk"]})[label="churn risk"])`,
    truth: (l) => l.tickets.filter((t: any) => t.label === "churn risk").length,
  },
  {
    id: "L4",
    kind: "AI",
    ask: "Which unread emails ask me for an answer?",
    fields: "subject, snippet",
    expr: `${MAIL}["UNREAD" in labelIds][$ai__classify({"text":snippet,"labels":["needs an answer","no answer needed"]}).label="needs an answer"].{"Subject":payload.headers.Subject,"Text":snippet}[]`,
    truth: (l) => l.mails.filter((m: any) => m.unread && m.needs).map((m: any) => [m.subject, m.snippet]),
  },
  {
    id: "L5",
    kind: "AI",
    ask: `What is the total yearly fee of the contracts that renew before ${day(NOW + 90 * DAY)}?`,
    expr: `$sum(${CON}.$ai__extract({"text":text,"fields":{"renewalDate":"YYYY-MM-DD","fee":"number"}})[renewalDate<"${day(NOW + 90 * DAY)}"].fee)`,
    truth: (l) =>
      sum(
        l.contracts.filter((c: any) => c.renews < day(NOW + 90 * DAY)),
        (c) => c.fee,
      ),
  },
  {
    id: "L6",
    kind: "AI",
    ask: "Which open tickets were written by an angry customer?",
    fields: "title, requester email",
    expr: `${TIC}[state="open"][$ai__classify({"text":body,"labels":["angry","calm"]}).label="angry"].{"Ticket":title,"By":requester_email}[]`,
    truth: (l) =>
      l.tickets
        .filter((t: any) => t.state === "open" && t.tone === "angry")
        .map((t: any) => [t.title, t.requester]),
  },
]
const num = (x: any) => (typeof x === "number" ? Number(x.toPrecision(10)) : x)
/** Every number in a value. A number question is right when the answer holds one number, bare or in a row. */
const numbers = (v: any): number[] =>
  typeof v === "number" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(numbers) : []
/** Field names are the agent's choice, so rows are compared by value and position. AI tasks may miss one item in ten. */
export function grade(t: Task, got: any, want: any): boolean {
  const tol = t.kind === "AI"
  if (typeof want === "number") {
    const all = numbers(got),
      g = all[0]
    return (
      all.length === 1 &&
      Math.abs(g - want) <=
        (tol ? Math.max(0.1 * Math.abs(want), want < 20 ? 1 : 0) : 1e-6 * Math.max(1, Math.abs(want)))
    )
  }
  if (!Array.isArray(want)) {
    if (!got || typeof got !== "object" || Array.isArray(got)) return false
    const k = Object.keys(want)
    return Object.keys(got).length === k.length && k.every((x) => num(got[x]) === num(want[x]))
  }
  const list = got === undefined || got === null ? [] : Array.isArray(got) ? got : [got]
  const row = (r: any) => JSON.stringify((r && typeof r === "object" ? Object.values(r) : [r]).map(num))
  const g = list.map(row),
    w = want.map(row)
  if (t.ordered) return g.length === w.length && g.every((x, i) => x === w[i])
  const left = [...w]
  let hit = 0
  for (const x of g) {
    const i = left.indexOf(x)
    if (i >= 0) {
      left.splice(i, 1)
      hit++
    }
  }
  if (!w.length && !g.length) return true
  const f1 = (2 * hit) / (g.length + w.length)
  return tol ? f1 >= 0.9 : f1 === 1
}
