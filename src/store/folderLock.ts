// The database's folder, locked by the kernel (O_EXLOCK on the folder itself, as system/Lock.ts
// locks its file): no file is left beside the database, and macOS releases the lock when the
// process ends, however it ends.
import { closeSync, constants, mkdirSync, openSync } from "node:fs";
import { Data, Effect, Schedule } from "effect";
import { StoreError } from "../errors.ts";

// From <fcntl.h> on macOS; Node does not export them.
const O_EXLOCK = 0x20;
const O_NONBLOCK = 0x4;

class Held extends Data.TaggedError("Held")<{ readonly folder: string }> {}

const OPERATION = "lock the database's folder";

const lockFolder = (folder: string) =>
  Effect.try({
    try: () => {
      mkdirSync(folder, { recursive: true });
      return openSync(folder, constants.O_RDONLY | O_EXLOCK | O_NONBLOCK);
    },
    catch: (cause) =>
      (cause as { readonly code?: unknown }).code === "EAGAIN"
        ? new Held({ folder })
        : new StoreError({ operation: OPERATION, message: String(cause) }),
  }).pipe(
    // Another process holds it for as long as it reads a history and sets a file aside: up to
    // about 10 s.
    Effect.retry({
      schedule: Schedule.spaced("20 millis"),
      times: 500,
      while: (error) => error._tag === "Held",
    }),
    Effect.mapError((error) =>
      error._tag === "Held"
        ? new StoreError({ operation: OPERATION, message: `${folder} stayed locked` })
        : error,
    ),
  );

// Runs `effect` with `folder` locked, so no other process runs one of these on it meanwhile.
export const whileLocked = <A, E, R>(folder: string, effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    lockFolder(folder),
    () => effect,
    (fd) => Effect.sync(() => closeSync(fd)),
  );
