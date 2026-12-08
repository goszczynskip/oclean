import { Data, Effect, Schedule, Schema } from "effect";
import { StoreError } from "../errors.ts";

export type Fx<A> = Effect.Effect<A, StoreError>;

// Another process had the database: SQLite answers SQLITE_BUSY at once, without its busy timeout,
// when waiting could deadlock (a transaction that read and now writes; switching a new database
// to WAL). What it refused had no effect: the statement failed, its transaction rolled back.
class Busy extends Data.TaggedError("Busy")<{ readonly message: string }> {}

// SQLite's error, or one wrapping it (drizzle's names the query and holds SQLite's as its cause).
const isBusy = (error: unknown): boolean => {
  const { code, cause } = (error ?? {}) as { readonly code?: unknown; readonly cause?: unknown };
  if (typeof code === "string" && code.startsWith("SQLITE_BUSY")) return true;
  return cause !== undefined && cause !== error && isBusy(cause);
};

// So a refused query is tried again, for up to about 5 s, before it fails.
const AGAIN = { schedule: Schedule.spaced("20 millis"), times: 250 };

export const attempt = <A>(operation: string, query: () => A): Fx<A> =>
  Effect.try({
    try: query,
    catch: (cause) =>
      isBusy(cause)
        ? new Busy({ message: String(cause) })
        : new StoreError({ operation, message: String(cause) }),
  }).pipe(
    Effect.retry({ ...AGAIN, while: (error) => error._tag === "Busy" }),
    Effect.mapError((error) =>
      error._tag === "Busy" ? new StoreError({ operation, message: error.message }) : error,
    ),
  );

// A JSON column's text, decoded to the JSON value it holds, for the row's
// Schema to check with the rest of the row.
export const JsonText = Schema.fromJsonString(Schema.Json);

// The same, inside an `attempt`: text that is not JSON fails the read.
export const jsonOf = Schema.decodeUnknownSync(JsonText);

export const decoded =
  <S extends Schema.Top>(schema: S, operation: string) =>
  (value: unknown): Effect.Effect<S["Type"], StoreError, S["DecodingServices"]> =>
    Schema.decodeUnknownEffect(schema)(value).pipe(
      Effect.mapError((error) => new StoreError({ operation, message: error.message })),
    );

export const decodeAll = <S extends Schema.Top>(schema: S, operation: string) => {
  const one = decoded(schema, operation);
  return (values: ReadonlyArray<unknown>) => Effect.forEach(values, (value) => one(value));
};
