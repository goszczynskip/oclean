// A process that opens the store at argv[2] once the clock reaches argv[3] (epoch millis), so
// processes started one after another open it together (tests/store-open-concurrent.test.ts).
// It prints "opened" or why it did not.
import { Cause, Effect, Exit } from "effect";
import { Store } from "../../src/store/Store.ts";

const [file = "", at = "0"] = process.argv.slice(2);
while (Date.now() < Number(at)) {
  // Waits without yielding: the processes leave this loop within a millisecond of each other.
}
const exit = await Effect.runPromiseExit(
  Effect.provide(
    Effect.flatMap(Effect.service(Store), (store) => store.latestRunId),
    Store.layer(file),
  ),
);
process.stdout.write(Exit.isSuccess(exit) ? "opened" : String(Cause.squash(exit.cause)));
