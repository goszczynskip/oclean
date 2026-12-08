// Generated withheld removals (owner decision 2026-12-05): a driver that withholds an owner's
// removal proposes, report-only, the removal's withheld kind, its reason the hint.
import { array, constantFrom, option } from "fast-check";
import type { SpecAction } from "./owners.ts";

// The report-only kinds that stand for an owner removal withheld, by the
// removal (the drivers' manifest).
export const WITHHELD_KINDS: Readonly<Record<string, string>> = {
  UninstallWithheld: "Uninstall",
  RemovalWithheld: "TrashRepo",
  DeleteWithheld: "DeleteInstance",
  DeeperByHand: "DeleteInstance",
};

// Why a driver withholds a removal, as drivers say it.
const reasonArb = constantFrom(
  "kept by apps.keep in config.json",
  "kept (hold)",
  "part of macOS",
  "outside the archive roots",
  "has linked worktrees",
  "it is running: stop it to delete its VM",
);

// One or two reasons, as the drivers may give.
export const withheldArb = option(array(reasonArb, { minLength: 1, maxLength: 2 }), {
  nil: undefined,
  freq: 3,
});

export const withheldOf = (
  key: string,
  kind: string,
  reasons: ReadonlyArray<string> | undefined,
): ReadonlyArray<SpecAction> =>
  (reasons ?? []).map((reason, at) => ({
    id: `${key}#withheld${at}`,
    kind,
    node: null,
    whole: false,
    frees: null,
    due: true,
    preselect: false,
    lost: false,
    alternativeOf: null,
    reportOnly: true,
    reason,
  }));
