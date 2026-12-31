// What the runs produced. Kept in memory only, and gone when Blindfold stops.
import { randomBytes } from "node:crypto"
import { EventEmitter } from "node:events"

const KEEP = 50

export interface Result {
  /** Random, so it says nothing about the data and the agent may see it. */
  id: string
  title: string
  at: string
  expression: string
  ok: boolean
  /** Private. For the user only. */
  value?: unknown
  /** Why it failed. Can quote data, so it's private too. */
  detail?: string
  /** The exact words the agent got. */
  told: string
}

export class Results extends EventEmitter<{ change: [] }> {
  list: Result[] = []

  add(result: Omit<Result, "id" | "at">): Result {
    const added = { id: `run_${randomBytes(8).toString("hex")}`, at: new Date().toISOString(), ...result }
    this.list = [added, ...this.list].slice(0, KEEP)
    this.emit("change")
    return added
  }

  get(id: string) {
    return this.list.find((r) => r.id === id)
  }

  /** Without an id, removes everything. */
  remove(id?: string) {
    this.list = id ? this.list.filter((r) => r.id !== id) : []
    this.emit("change")
  }
}
