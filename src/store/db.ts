import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { MachineIdentity } from "../domain/machineIdentity.ts";
import * as tables from "./schema.ts";

export type Db = BetterSQLite3Database<typeof tables>;
// A transaction on it.
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// The machine, once; its label as last seen.
export const recordMachine = (db: Db | Tx, machine: MachineIdentity, at: number) =>
  db
    .insert(tables.machine)
    .values({ id: machine.id, label: machine.label, firstSeenAt: at })
    .onConflictDoUpdate({ target: tables.machine.id, set: { label: machine.label } })
    .run();

export const machineOf = (db: Db, id: string | null): MachineIdentity | null => {
  if (id === null) return null;
  const row = db.select().from(tables.machine).where(eq(tables.machine.id, id)).get();
  return row === undefined ? null : ({ id: row.id, label: row.label } as MachineIdentity);
};
