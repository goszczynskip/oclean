// Derived, never stored; the engine (modes.ts), the step machine, the database CHECK
// (store/checks.ts) and the GUI's confirmation section all read it.
// Laws: tests/oracles/machine.oracle.test.ts (M2: Destructive only confirmed)
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";
import type { StepSpec } from "./step.ts";

export const SafetyClass = Schema.Literals(["Safe", "Destructive"]);
export type SafetyClass = typeof SafetyClass.Type;

// What makes an action Destructive, as data: the SQL CHECK is written from it.
export const DESTRUCTIVE = {
  risks: ["External"],
  regenerates: ["Lost"],
  // A report-only notice runs nothing.
  runsNothing: ["ReportOnly"],
  // What keeps an External action's content: the facts name a pull request
  // the code host merged (`pr.state`), read from a stored spec at this path.
  kept: { path: "$.facts.pr.state", state: "Merged" },
} as const satisfies {
  readonly risks: ReadonlyArray<string>;
  readonly regenerates: ReadonlyArray<string>;
  readonly runsNothing: ReadonlyArray<string>;
  readonly kept: { readonly path: string; readonly state: string };
};

export interface Classified {
  readonly risk: string;
  readonly regenerates: string;
  // The effect's tag: a report-only notice runs nothing, so it loses nothing.
  readonly effect: string;
  // The facts it was planned on, as its driver encoded them; null or missing
  // when not kept (an older measurement).
  readonly facts?: unknown;
}

const MergedFacts = Schema.Struct({
  pr: Schema.Struct({ state: Schema.Literal(DESTRUCTIVE.kept.state) }),
});

// Whether the facts name a pull request the code host merged.
export const namesMergedPullRequest = (facts: unknown) => Schema.is(MergedFacts)(facts);

const listed = (values: ReadonlyArray<string>, value: string) => values.includes(value);

export const safetyClassOf = (action: Classified): SafetyClass => {
  if (listed(DESTRUCTIVE.runsNothing, action.effect)) return "Safe";
  if (listed(DESTRUCTIVE.risks, action.risk)) {
    return namesMergedPullRequest(action.facts) ? "Safe" : "Destructive";
  }
  return listed(DESTRUCTIVE.regenerates, action.regenerates) ? "Destructive" : "Safe";
};

export const isDestructive = (action: Classified) => safetyClassOf(action) === "Destructive";

// A step is Safe or Destructive as its action is (above).
export const safetyOfSpec = (spec: StepSpec): SafetyClass => {
  const { risk, regenerates, facts } = spec;
  return safetyClassOf({ risk, regenerates, facts, effect: spec.effect._tag });
};

export const isDestructiveSpec = (spec: StepSpec) => safetyOfSpec(spec) === "Destructive";
