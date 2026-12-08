// The lock is the kernel's: a file opened with O_EXLOCK, which macOS releases when the process ends,
// however it ends, so a crash never leaves a stale lock.
import { closeSync, constants, openSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Context, Effect, Layer, Schedule, type Scope } from "effect";
import { LockHeld } from "../errors.ts";

// From <fcntl.h> on macOS; Node does not export them.
const O_EXLOCK = 0x20;
const O_NONBLOCK = 0x4;
const flags = constants.O_RDWR | constants.O_CREAT | O_EXLOCK | O_NONBLOCK;

export interface LockApi {
  // Holds the lock for the rest of the scope.
  readonly acquire: Effect.Effect<void, LockHeld, Scope.Scope>;
  // The same, once the process holding it lets it go (an answer to a run's
  // ask waits for the process acting on that run), up to WAIT_FOR.
  readonly acquireWaiting: Effect.Effect<void, LockHeld, Scope.Scope>;
  // Whether some process holds it now.
  readonly isHeld: Effect.Effect<boolean>;
}

const tryOpen = (file: string): number | undefined => {
  try {
    mkdirSync(dirname(file), { recursive: true });
    return openSync(file, flags, 0o600);
  } catch {
    return undefined;
  }
};

// `isHeld` takes the lock for an instant to test it, so a run starting at that
// instant tries a few more times before it gives up.
const retries = { schedule: Schedule.spaced("200 millis"), times: 5 };

// Waiting for another process: a second at a time, up to an hour.
const waiting = { schedule: Schedule.spaced("1 second"), times: 3600 };

const holding = (file: string, schedule: typeof retries) =>
  Effect.acquireRelease(
    Effect.suspend(() => {
      const fd = tryOpen(file);
      return fd === undefined ? Effect.fail(new LockHeld({ lockFile: file })) : Effect.succeed(fd);
    }).pipe(Effect.retry(schedule)),
    (fd) => Effect.sync(() => closeSync(fd)),
  ).pipe(Effect.asVoid);

export class Lock extends Context.Service<Lock, LockApi>()("mac-cleanup/Lock") {
  static readonly layer = (file: string) =>
    Layer.succeed(Lock, {
      acquire: holding(file, retries),
      acquireWaiting: holding(file, waiting),
      isHeld: Effect.sync(() => {
        const fd = tryOpen(file);
        if (fd === undefined) return true;
        closeSync(fd);
        return false;
      }),
    });

  // For tests: a lock in memory, shared by everything using this layer.
  static readonly memory = Layer.sync(Lock, () => {
    let held = false;
    const acquire = Effect.acquireRelease(
      Effect.suspend(() => {
        if (held) return Effect.fail(new LockHeld({ lockFile: "memory" }));
        held = true;
        return Effect.void;
      }),
      () =>
        Effect.sync(() => {
          held = false;
        }),
    );
    return { acquire, acquireWaiting: acquire, isHeld: Effect.sync(() => held) };
  });
}
