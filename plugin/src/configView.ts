// What the settings window shows of config.json beyond its plain fields: each driver's "Always
// keep" list (src/domain/keepList.ts), titled by its driver, edited the way the CLI edits it, and
// what a left-out key means. No Node: the window imports it.
import { DEFAULT_DISK_STRIP } from "../../src/domain/configFile.ts";
import { type KeepEntry, keepLists, withKeepEntry } from "../../src/domain/keepList.ts";
import { driverEntry } from "../../src/engine/drivers/manifest.ts";
import type { Config } from "./rpc.ts";

export type { KeepEntry };

// Where each driver scans (src/domain/driverMedia.ts): its rows, edited as the CLI reads them.
export {
  type ScanRow,
  scanRows,
  withMedium as withScannedMedium,
  withMount as withScannedMount,
} from "../../src/domain/driverMedia.ts";
export { type Medium, mediumWords } from "../../src/domain/medium.ts";

export interface KeepGroup {
  // The section whose `keep` it is: `apps`, `repos`, `docker`.
  readonly section: KeepEntry["section"];
  // Its driver, as the panel names it.
  readonly title: string;
  readonly entries: ReadonlyArray<KeepEntry>;
}

// `~/` against the home folder, a trailing slash dropped: two entries naming one owner agree.
const atHome = (home: string) => (text: string) =>
  (text.startsWith("~/") ? `${home}${text.slice(1)}` : text).replace(/(.)\/$/, "$1");

// Every keep list of the draft, in the file's order.
export const keepGroups = (config: Config): ReadonlyArray<KeepGroup> =>
  keepLists.map(({ section, list }) => ({
    section,
    title: driverEntry(list.driver)?.label ?? section,
    entries: list
      .entries(config[section])
      .map((value) => ({ section, driver: list.driver, value })),
  }));

// The draft with the entry in its list (`on`) or out of it, never listed twice.
export const withKept = (config: Config, entry: KeepEntry, on: boolean, home: string): Config =>
  withKeepEntry(config, entry, on, atHome(home));

// The two entries name the same owner.
export const sameEntry = (a: string, b: string, home: string) =>
  atHome(home)(a) === atHome(home)(b);

// A repository to keep, as the owner typed it.
export const repoEntry = (value: string): KeepEntry => ({
  section: "repos",
  driver: "repos",
  value,
});

export const diskStripOf = (config: Config) => config.disk_strip ?? DEFAULT_DISK_STRIP;
