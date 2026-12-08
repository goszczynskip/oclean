// No Node here.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import type { Decision } from "../domain/step.ts";

// `apply --continue r3 --decide s5=keep-30`: what the owner decided for a
// step, as a word.
export const DecisionWord = Schema.Literals([
  "trash",
  "keep-30",
  "keep-90",
  "keep-forever",
  "later",
]);
export type DecisionWord = typeof DecisionWord.Type;

const DECISIONS = {
  trash: "Trash",
  "keep-30": "Keep30",
  "keep-90": "Keep90",
  "keep-forever": "KeepForever",
  later: "Later",
} as const satisfies Record<DecisionWord, Decision>;

export const decisionOf = (word: DecisionWord): Decision => DECISIONS[word];

const WORDS = Object.fromEntries(
  DecisionWord.literals.map((word) => [DECISIONS[word], word]),
) as Readonly<Record<Decision, DecisionWord>>;

export const wordOf = (decision: Decision): DecisionWord => WORDS[decision];

// 0 done; 1 refused or failed, with a one-line reason on stderr; 2 the command
// line was not understood (the CLI prints what was wrong and the help); 3
// there is no config file to read yet (`config --set` makes the first one).
export const ExitCode = { Done: 0, Failed: 1, Usage: 2, NoConfig: 3 } as const;
