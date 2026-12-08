import { Effect, Option } from "effect";
import { AbsolutePath } from "../../../domain/primitives.ts";
import type { Evidence } from "../../claim.ts";
import type { SurveyContext } from "../../driver.ts";
import { Host } from "../../host.ts";
import { expandTilde } from "../../../domain/config.ts";
import type { PathRule } from "../../rule.ts";
import { ruleClaim } from "../shared/ruleClaims.ts";
import { type Locator, locatedPath } from "./locate.ts";

interface Found {
  readonly path: AbsolutePath;
  readonly reported?: Evidence;
}

const reported = (path: AbsolutePath | null, command: string): Found | null =>
  path === null ? null : { path, reported: { _tag: "ToolReported", command, said: path } };

// What the tool prints when asked, if it answers with a path.
const asked = (locator: Locator) =>
  Effect.gen(function* () {
    if (locator.ask === undefined) return null;
    const said = yield* (yield* Host).run(locator.ask).pipe(Effect.option);
    const path = Option.isSome(said) ? locatedPath(said.value, locator.suffix) : null;
    return reported(path, locator.ask.join(" "));
  });

// What the tool's variable names, if set.
const fromEnv = (locator: Locator) =>
  Effect.gen(function* () {
    if (locator.env === undefined) return null;
    const value = (yield* Host).env(locator.env);
    if (value === undefined) return null;
    return reported(locatedPath(value, locator.suffix), `$${locator.env}`);
  });

export const locate = (locator: Locator, rules: ReadonlyArray<PathRule>, context: SurveyContext) =>
  Effect.gen(function* () {
    const rule = rules.find((one) => one.id === locator.rule);
    if (rule === undefined) return [];
    const found: Found = (yield* asked(locator)) ??
      (yield* fromEnv(locator)) ?? {
        path: AbsolutePath.make(expandTilde(rule.pattern, context.home)),
      };
    if (!(yield* (yield* Host).exists(found.path))) return [];
    const claim = ruleClaim(found.path, rule, found.reported);
    return claim === null ? [] : [claim];
  });
