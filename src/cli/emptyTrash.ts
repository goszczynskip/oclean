// `cleanup empty-trash --run <ref> --confirm`: empties from the Trash what that run put there, and
// nothing else (workflows/emptyTrash.ts).
import { Command, Flag } from "effect/cli";
import { RunRef, runIdOf } from "../domain/primitives.ts";
import { type Emptied, emptyRunTrash } from "../workflows/emptyTrash.ts";
import { emptiedJson } from "./json.ts";
import { live } from "./layers.ts";
import { runAndPrint } from "./shared.ts";

const words = (emptied: Emptied) =>
  [
    `${emptied.emptied} emptied from the Trash`,
    ...(emptied.gone > 0 ? [`${emptied.gone} no longer there`] : []),
    ...emptied.kept.map((one) => `kept ${one.path}: ${one.reason}`),
  ].join("\n");

export const emptyTrashCommand = Command.make(
  "empty-trash",
  {
    run: Flag.String("run").pipe(
      Flag.withSchema(RunRef),
      Flag.withDescription("The run (r12) whose items to empty from the Trash"),
    ),
    confirm: Flag.Boolean("confirm").pipe(
      Flag.withDefault(false),
      Flag.withDescription("It deletes them for good: required"),
    ),
  },
  ({ run, confirm }) =>
    runAndPrint(
      emptyRunTrash(runIdOf(run), confirm),
      { text: words, json: emptiedJson },
      live({ changes: "empty the Trash of a run" }),
    ),
).pipe(Command.withDescription("Empty from the Trash what one run put there, nothing else"));
