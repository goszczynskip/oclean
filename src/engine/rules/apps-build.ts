import type { Regenerates } from "../action.ts";
import type { DataKind, PathRule, RuleOwner } from "../rule.ts";
import { BundleId } from "../../domain/primitives.ts";
import { appNotRunning, rule, trashContents } from "./build.ts";

// A folder several apps of one vendor share: the first one installed owns it.
export const anyOf = (name: string, first: string, ...rest: ReadonlyArray<string>): RuleOwner => ({
  _tag: "App",
  bundleIds: [BundleId.make(first), ...rest.map((id) => BundleId.make(id))],
  name,
});

// [id, pattern, source in Mole's lib/clean, kind, what comes back]
type AppRuleRow = readonly [string, string, string, DataKind?, Regenerates?];

export const appRules = (
  owner: RuleOwner,
  rows: ReadonlyArray<AppRuleRow>,
): ReadonlyArray<PathRule> =>
  rows.map(([id, pattern, source, kind = "Cache", regenerates = "Rebuilt"]) =>
    rule({
      id,
      owner,
      pattern,
      kind,
      regenerates,
      risk: "Low",
      guards: [appNotRunning],
      action: trashContents,
      source: `mole:lib/clean/${source}`,
    }),
  );
