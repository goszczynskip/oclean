// The owner's one "always keep" list is each driver's section `keep` (configSection.ts KeepList):
// `apps.keep`, `repos.keep`, `docker.keep`. Ignoring an owner (the panel, `cleanup ignore`) adds the
// entry that names it there; un-ignoring takes that entry out. A kept owner is still measured; its
// driver never plans its removal (engine/withheld.ts). Laws: tests/oracles/keepList.oracle.test.ts
import type { Expand, KeepList } from "./configSection.ts";
import { type SectionKey, sections } from "../engine/drivers/manifest.ts";

export interface KeepEntry {
  // The section whose `keep` holds it.
  readonly section: SectionKey;
  // Whose owners that list keeps.
  readonly driver: string;
  // As the file writes it: a bundle id, a path with `~`, an owner key (or, in repos.keep, a glob).
  readonly value: string;
}

// A config file with its sections, as the CLI decodes it or the window edits a draft of it.
type Sectioned = { readonly [K in SectionKey]?: unknown };

interface Declared {
  readonly section: SectionKey;
  readonly list: KeepList<unknown>;
}

// Every section with a keep list, in the file's order.
export const keepLists: ReadonlyArray<Declared> = (
  Object.keys(sections) as ReadonlyArray<SectionKey>
).flatMap((section) => {
  const list = (sections[section] as { readonly keep?: KeepList<unknown> }).keep;
  return list === undefined ? [] : [{ section, list }];
});

export const keepListOf = (driver: string): Declared | null =>
  keepLists.find((one) => one.list.driver === driver) ?? null;

// The entry that keeps the owner with this item key (`<driver>/<key>`); null when its driver has
// no keep list or no entry can name it.
export const keepEntryOf = (itemKey: string, home: string): KeepEntry | null => {
  const slash = itemKey.indexOf("/");
  if (slash <= 0) return null;
  const declared = keepListOf(itemKey.slice(0, slash));
  if (declared === null) return null;
  const value = declared.list.entryOf(itemKey.slice(slash + 1), home);
  return value === null ? null : { section: declared.section, driver: declared.list.driver, value };
};

// The item key an entry names, as a measurement keys its owner.
export const itemKeyOf = (entry: KeepEntry, at: Expand) => {
  const declared = keepLists.find((one) => one.section === entry.section);
  return `${entry.driver}/${declared?.list.ownerKeyOf(entry.value, at) ?? entry.value}`;
};

const listOf = (file: Sectioned, section: SectionKey): ReadonlyArray<string> => {
  const declared = keepLists.find((one) => one.section === section);
  return declared === undefined ? [] : declared.list.entries(file[section]);
};

// Every entry of every keep list, in the file's order.
export const keepEntries = (file: Sectioned): ReadonlyArray<KeepEntry> =>
  keepLists.flatMap(({ section, list }) =>
    list
      .entries(file[section])
      .map((value): KeepEntry => ({ section, driver: list.driver, value })),
  );

// The file with the entry added to its list (`on`) or taken out; an entry is never listed twice
// (compared as `at` resolves them, so `~/x` and `/Users/me/x` are one).
export const withKeepEntry = <F extends Sectioned>(
  file: F,
  entry: KeepEntry,
  on: boolean,
  at: Expand,
): F => {
  const rest = listOf(file, entry.section).filter((one) => at(one) !== at(entry.value));
  const keep = on ? [...rest, entry.value] : rest;
  return { ...file, [entry.section]: { ...(file[entry.section] as object | undefined), keep } };
};

// The list names this very entry (not only a glob that takes it): taking it out un-keeps it.
export const listsEntry = (file: Sectioned, entry: KeepEntry, at: Expand) =>
  listOf(file, entry.section).some((one) => at(one) === at(entry.value));
