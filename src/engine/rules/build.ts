import { BundleId } from "../../domain/primitives.ts";
import { DriverId, OwnerKey, RuleId } from "../ids.ts";
import type { PathRule, RuleOwner } from "../rule.ts";

export const tool = (driver: string, key: string, label: string): RuleOwner => ({
  _tag: "Tool",
  driver: DriverId.make(driver),
  key: OwnerKey.make(key),
  label,
});

export const app = (bundleId: string, name: string): RuleOwner => ({
  _tag: "App",
  bundleIds: [BundleId.make(bundleId)],
  name,
});

export const trashContents = { _tag: "TrashContents" } as const;
export const appNotRunning = { _tag: "AppNotRunning" } as const;
export const xcodeIdle = { _tag: "XcodeIdle" } as const;

export const rule = (fields: Omit<PathRule, "id"> & { readonly id: string }): PathRule => ({
  ...fields,
  id: RuleId.make(fields.id),
});
