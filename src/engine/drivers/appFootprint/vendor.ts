// Application Support and Caches often hold <Vendor>/<Product> (Google/Chrome, Microsoft/Teams).
// The vendor folder itself is claimed only when every child is the same app's.
import type { Evidence } from "../../claim.ts";
import { type InventoryIndex, leafOf, namesOf, normal } from "./appIndex.ts";
import type { InstalledBundle } from "./inventory.ts";
import { isCommonWord } from "./protection.ts";

interface VendorMatch {
  readonly child: string;
  readonly app: InstalledBundle;
  readonly evidence: Evidence;
}

interface VendorClaims {
  // The vendor folder is one app's: claim it whole.
  readonly whole: InstalledBundle | null;
  readonly children: ReadonlyArray<VendorMatch>;
}

const productNames = (app: InstalledBundle, vendor: string) => {
  const leaf = leafOf(app.bundleId);
  const names = namesOf(app);
  // "Google Chrome" by Google is "Chrome" in Google's folder.
  const withoutVendor = names.flatMap((name) =>
    name.startsWith(vendor) && name.length > vendor.length ? [name.slice(vendor.length)] : [],
  );
  return new Set([...names, ...withoutVendor, leaf]);
};

// Which of `vendor`'s apps a child folder names, when exactly one does.
const productOf = (child: string, vendor: string, apps: ReadonlyArray<InstalledBundle>) => {
  const name = normal(child);
  if (name.length < 3 || isCommonWord(name)) return null;
  const matching = apps.filter((app) => productNames(app, vendor).has(name));
  const [only] = matching;
  return matching.length === 1 && only !== undefined ? only : null;
};

// The installed apps whose vendor this folder names; empty when none does.
export const vendorApps = (folder: string, index: InventoryIndex) =>
  index.vendors.get(normal(folder)) ?? [];

export const vendorClaims = (
  folder: string,
  children: ReadonlyArray<string>,
  index: InventoryIndex,
): VendorClaims => {
  const vendor = normal(folder);
  const apps = vendorApps(folder, index);
  const matches = children.flatMap((child): ReadonlyArray<VendorMatch> => {
    const app = productOf(child, vendor, apps);
    if (app === null) return [];
    const evidence: Evidence = {
      _tag: "Name",
      name: `${folder}/${child}`,
      source: "vendor folder",
    };
    return [{ child, app, evidence }];
  });
  const owners = new Set(matches.map((match) => match.app));
  const [only] = owners;
  const whole =
    matches.length === children.length && owners.size === 1 && only !== undefined ? only : null;
  return { whole, children: matches };
};
