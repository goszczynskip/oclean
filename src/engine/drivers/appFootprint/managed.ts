// What a tool driver manages through the app's own tool (Docker Desktop's VM data is docker's):
// appFootprint claims none of it, so the two never tie on it.
import type { AbsolutePath } from "../../../domain/primitives.ts";
import type { OwnerRef } from "../../claim.ts";
import type { ManagedData } from "../../driver.ts";
import { expandTilde } from "../../../domain/config.ts";
import { protects } from "../../../domain/pathPattern.ts";

const atOrUnder = (path: string, pattern: string) =>
  protects(path, pattern) || protects(path, `${pattern}/**`);

const namesApp = (managed: ManagedData, key: string) => {
  const lower = key.toLowerCase();
  return managed.ids.some((id) => lower.includes(id.toLowerCase()));
};

// The declaration that manages this folder of this app's; undefined when none.
export const managerOf = (
  managed: ReadonlyArray<ManagedData>,
  home: AbsolutePath,
  path: AbsolutePath,
  owner: OwnerRef,
) =>
  managed.find(
    (one) =>
      namesApp(one, owner.key) &&
      one.paths.some((pattern) => atOrUnder(path, expandTilde(pattern, home))),
  );

// What an app's uninstall says of its data a tool manages; null when none.
export const managedDetails = (managed: ReadonlyArray<ManagedData>, bundleId: string) => {
  const mine = managed.filter((one) => namesApp(one, bundleId));
  if (mine.length === 0) return null;
  const by = [...new Set(mine.map((one) => one.by))].join(", ");
  const paths = mine.flatMap((one) => one.paths).join(", ");
  return `Its data (${paths}) is managed by ${by} — clean it there; uninstalling takes the app only.`;
};
