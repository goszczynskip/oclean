import { Match } from "effect";
import { tilde } from "../domain/paths.ts";
import { human } from "./bytes.ts";
import type { Bytes, EpochSeconds } from "../domain/primitives.ts";
import type { StepOutcome, StepSpec } from "../domain/step.ts";
import { knownBytes } from "../engine/action.ts";
import type { DriverStepSpec } from "../engine/stepBridge.ts";
import { earlyPlace } from "../system/Place.ts";

const home = earlyPlace().home;
export const short = (path: string) => tilde(path, home);

export const date = (at: EpochSeconds) => new Date(at * 1000).toISOString().slice(0, 10);

const effectWords = (effect: DriverStepSpec["effect"]): string =>
  Match.valueTags(effect, {
    Trash: ({ paths }) =>
      `move ${paths.length === 1 ? short(paths[0]) : `${paths.length} folders`} to the Trash`,
    ToolCommand: ({ argv }) => argv.join(" "),
    Evict: ({ paths }) => `remove the local copy of ${paths.length} item(s); it downloads again`,
    ReportOnly: ({ hint }) => hint,
  });

// What the step will do, in one line: what it does, for whom, and what it frees.
export const describeSpec = (spec: StepSpec): string => {
  const frees =
    spec.frees._tag === "Known" ? human(spec.frees.bytes) : "how much is known only after it ran";
  return `${spec.owner.label}: ${effectWords(spec.effect)} (${frees}) — ${spec.why}`;
};

// What a done step said it did, in words; null when it said nothing.
export const outcomeWords = (outcome: StepOutcome): string | null => {
  const said = [
    ...(outcome.freed === null ? [] : [`freed ${human(outcome.freed.bytes)}`]),
    ...(outcome.note === null ? [] : [outcome.note]),
  ];
  return said.length === 0 ? null : said.join("; ");
};

// What the step frees once done, as far as it is known when planned.
export const freedBy = (spec: StepSpec): Bytes => knownBytes(spec.frees);
