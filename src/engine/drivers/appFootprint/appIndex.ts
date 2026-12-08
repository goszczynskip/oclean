// Names are compared after normalising case and punctuation only; never shorter than 4 characters,
// a common word, or one two installed apps share.
import { isCommonWord } from "./protection.ts";
import type { InstalledBundle, Inventory } from "./inventory.ts";

export interface InventoryIndex {
  // The top-level app a bundle is nested in (itself for an app).
  readonly top: (bundle: InstalledBundle) => InstalledBundle;
  // Every bundle nested in an app, the app included.
  readonly family: (app: InstalledBundle) => ReadonlyArray<InstalledBundle>;
  readonly apps: ReadonlyArray<InstalledBundle>;
  readonly byId: ReadonlyMap<string, InstalledBundle>;
  readonly byPath: ReadonlyMap<string, InstalledBundle>;
  readonly byName: ReadonlyMap<string, InstalledBundle>;
  readonly groups: ReadonlyMap<string, ReadonlyArray<InstalledBundle>>;
  readonly teams: ReadonlySet<string>;
  readonly vendors: ReadonlyMap<string, ReadonlyArray<InstalledBundle>>;
}

// Lower case, letters and digits only: "Notes Pro" and "notes-pro" are one name.
export const normal = (text: string) => text.toLowerCase().replaceAll(/[^a-z0-9]/g, "");

const usable = (name: string) => name.length >= 4 && !isCommonWord(name);

const fileName = (app: InstalledBundle) =>
  app.path
    .split("/")
    .at(-1)
    ?.replace(/\.app$/, "");

// The names an app's folders may carry, normalised.
export const namesOf = (app: InstalledBundle): ReadonlyArray<string> =>
  [app.name, app.displayName, app.executable, app.electronName, fileName(app)]
    .filter((name): name is string => typeof name === "string")
    .map((name) => normal(name))
    .filter((name) => usable(name));

// The vendor part of a reverse-DNS id: "google" of com.google.Chrome.
const vendorOf = (bundleId: string): string | null => {
  const vendor = normal(bundleId.split(".")[1] ?? "");
  return usable(vendor) ? vendor : null;
};

// The last part of the id: "chrome" of com.google.Chrome.
export const leafOf = (bundleId: string) => normal(bundleId.split(".").at(-1) ?? "");

const lowerId = (bundle: InstalledBundle) => bundle.bundleId.toLowerCase();

const groupsOf = (bundles: ReadonlyArray<InstalledBundle>, top: InventoryIndex["top"]) => {
  const pairs = bundles.flatMap((one) =>
    one.appGroups.map((group) => ({ group: group as string, app: top(one) })),
  );
  const grouped = Map.groupBy(pairs, ({ group }) => group);
  return new Map(
    [...grouped].map(([group, list]) => [group, [...new Set(list.map(({ app }) => app))]]),
  );
};

// A name two installed apps answer to (a desktop app and a browser's web-app
// shim of the same name) proves nothing: it claims for neither.
const uniqueNames = (apps: ReadonlyArray<InstalledBundle>) => {
  const pairs = apps.flatMap((app) => [...new Set(namesOf(app))].map((name) => ({ name, app })));
  const grouped = Map.groupBy(pairs, ({ name }) => name);
  return new Map(
    [...grouped].flatMap(([name, list]) => {
      const [only] = list;
      return list.length === 1 && only !== undefined ? [[name, only.app] as const] : [];
    }),
  );
};

const vendorsOf = (apps: ReadonlyArray<InstalledBundle>) => {
  const pairs = apps.flatMap((app) => {
    const vendor = vendorOf(app.bundleId);
    return vendor === null ? [] : [{ vendor, app }];
  });
  const grouped = Map.groupBy(pairs, ({ vendor }) => vendor);
  return new Map([...grouped].map(([vendor, list]) => [vendor, list.map(({ app }) => app)]));
};

export const indexInventory = (inventory: Inventory): InventoryIndex => {
  const byId = new Map(inventory.bundles.map((one) => [lowerId(one), one]));
  const top = (bundle: InstalledBundle): InstalledBundle => {
    const parent = bundle.parent === null ? undefined : byId.get(bundle.parent.toLowerCase());
    return parent === undefined || parent === bundle ? bundle : top(parent);
  };
  const apps = inventory.bundles.filter((one) => one.kind === "app" && one.parent === null);
  return {
    top,
    family: (app) => inventory.bundles.filter((one) => top(one) === app),
    apps,
    byId,
    byPath: new Map(inventory.bundles.map((one) => [one.path as string, one])),
    byName: uniqueNames(apps),
    groups: groupsOf(inventory.bundles, top),
    teams: new Set(inventory.bundles.flatMap((one) => (one.teamId === null ? [] : [one.teamId]))),
    vendors: vendorsOf(apps),
  };
};
