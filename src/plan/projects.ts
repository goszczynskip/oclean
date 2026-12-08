// What belongs to a project is the repos driver's to tell (engine/drivers/repos/context.ts).
import { Effect } from "effect";
import type { RunScope } from "../domain/records.ts";
import { Git } from "../system/Git.ts";

// A path in no repository (a folder of repositories) stays as it is.
export const canonicalScope = (scope: RunScope) =>
  Effect.gen(function* () {
    if (scope._tag === "All") return scope;
    const located = yield* (yield* Git).locate(scope.path);
    if (located === null) return scope;
    const path = scope._tag === "Project" ? located.main : located.root;
    return { _tag: scope._tag, path } satisfies RunScope;
  });
