// Where what a step removes goes (owner decision 2026-12-05): what comes back by itself (rebuilt or
// downloaded again: caches, build output, logs) is deleted outright; the owner's own things (a
// repository even once archived, an app and its leftovers, a download) and whatever would be lost
// or is not known to come back go to the Trash, where the owner may take them back, or empty what
// a run put there (workflows/emptyTrash.ts).
// Laws: tests/disposal.test.ts (T1, T2)
import type { Regenerates } from "./action.ts";
import { ownersDataOf } from "./drivers/manifest.ts";

export type Disposal = "Delete" | "Trash";

export const disposalOf = (
  driver: string,
  action: { readonly kind: string; readonly regenerates: Regenerates },
): Disposal => {
  if (ownersDataOf(driver).includes(action.kind)) return "Trash";
  return action.regenerates === "Rebuilt" || action.regenerates === "Redownloaded"
    ? "Delete"
    : "Trash";
};
