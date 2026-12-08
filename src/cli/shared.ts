import { resolve } from "node:path";
import { Console, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { Refused } from "../errors.ts";
import { AbsolutePath } from "../domain/primitives.ts";
import { ALL, type RunScope } from "../domain/records.ts";
import { Selection } from "../engine/selection.ts";
import { defaultConfigPath, packageRoot } from "../ownFiles.ts";
import { mayChange } from "../system/Place.ts";
import type { Services } from "./layers.ts";

const defaultConfig = defaultConfigPath(packageRoot);

export const cleanup = Command.make("cleanup").pipe(
  Command.withSharedFlags({
    config: Flag.String("config").pipe(
      Flag.withDefault(defaultConfig),
      Flag.withDescription(
        "The config file (default: config.json in a checkout, else ~/.config/oclean/config.json)",
      ),
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Print the result as JSON"),
    ),
  }),
);

export const pathArgument = Argument.String("path").pipe(
  Argument.map((text) => AbsolutePath.make(resolve(text))),
);

const pathFlag = (name: string, description: string) =>
  Flag.optional(Flag.String(name).pipe(Flag.map((text) => AbsolutePath.make(resolve(text))))).pipe(
    Flag.withDescription(description),
  );

// What a run looks at: `[path]` and `--project <path>` limit it to a project,
// `--worktree <path>` to one worktree; nothing means everything.
export const scopeFlags = {
  path: Argument.optional(pathArgument),
  project: pathFlag("project", "Limit the run to this project (a repository and what is under it)"),
  worktree: pathFlag("worktree", "Limit the run to this worktree"),
};

// `--selection '[{"owner":"appFootprint/com.figma.Desktop","stop":"Deeper"}]'`:
// owners' or nodes' stops and actions chosen in a measurement, as JSON
// (engine/selection.ts); repeatable, each a list.
export const selectionFlag = Flag.String("selection").pipe(
  Flag.withSchema(Schema.fromJsonString(Selection)),
  Flag.atLeast(0),
  Flag.withDescription(
    'With --from-measure: what was chosen, as JSON: [{"owner": "<driver>/<key>", "stop": "Safe"}, {"owner": …, "node": …, "stop": …}, {"action": …}]',
  ),
);

export interface ScopeInput {
  readonly path: Option.Option<AbsolutePath>;
  readonly project: Option.Option<AbsolutePath>;
  readonly worktree: Option.Option<AbsolutePath>;
}

export const scopeOf = (input: ScopeInput): Effect.Effect<RunScope, Refused> => {
  const given = [
    ...Option.toArray(input.path).map((path): RunScope => ({ _tag: "Project", path })),
    ...Option.toArray(input.project).map((path): RunScope => ({ _tag: "Project", path })),
    ...Option.toArray(input.worktree).map((path): RunScope => ({ _tag: "Worktree", path })),
  ];
  const [first, ...rest] = given;
  if (rest.length > 0) {
    return Effect.fail(new Refused({ message: "give one of [path], --project and --worktree" }));
  }
  return Effect.succeed(first ?? ALL);
};

export interface Printers<A> {
  readonly text: (value: A) => string;
  // What --json prints: the value encoded with its contract (json.ts).
  readonly json: (value: A) => unknown;
}

const print = <A>(value: A, printers: Printers<A>, json: boolean) =>
  Console.log(json ? JSON.stringify(printers.json(value), null, 2) : printers.text(value));

// Runs `program` with the services it is given (cli/layers.ts), then prints
// its result. The layers depend on --config, so each command is its own entry
// point.
export const runAndPrint = <A, E, R extends ROut, ROut, LE>(
  program: Effect.Effect<A, E, R>,
  printers: Printers<A>,
  services: Services<ROut, LE>,
) =>
  Effect.gen(function* () {
    const shared = yield* cleanup;
    const { changes } = services;
    const guarded = changes === undefined ? program : Effect.andThen(mayChange(changes), program);
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each command's entry point.
    const value = yield* guarded.pipe(Effect.provide(services.layer(shared.config)));
    yield* print(value, printers, shared.json);
  });
