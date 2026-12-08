// Where each driver scans, as config.json says it (law CF7, owner decision 2026-12-08): on
// generated sections of the repositories, the cloud folders and Docker naming any media (some a
// driver does not support, one that is no medium) and any mounts (with `~/`, `.`, `..`, a doubled or
// trailing slash, some naming one folder twice), loadConfig refuses a medium the driver does not
// support or a name that is no medium, naming the key, the driver, the medium and every medium the
// driver supports; else it refuses two mounts of one section naming one folder, naming both; else
// each driver scans the media its section names, or its defaults, and the mounts it names,
// absolute and normalised.
import { array, boolean, constantFrom, record, subarray } from "fast-check";
import { Result } from "effect";
import { differs, oracleProperty, pass, type Verdict } from "@tanstack/oracles";
import { recording, thrownVerdict } from "../support/oracle/thrown.ts";
import { loadConfig } from "../../src/domain/config.ts";
import { AbsolutePath } from "../../src/domain/primitives.ts";

const HOME = "/Users/o";

// What a section may name: every medium and one name that is none.
const NAMES = [
  "Local",
  "Removable",
  "Network",
  "VmShare",
  "FileProvider",
  "Virtual",
  "System",
  "Unknown",
  "Floppy",
];
const MEDIA = new Set(NAMES.filter((name) => name !== "Floppy"));

// A mount as config.json may write it.
const mountArb = record({
  start: constantFrom("~/", `${HOME}/`, "/Volumes/"),
  names: array(constantFrom("Work", "OrbStack", ".", "..", ""), { minLength: 1, maxLength: 3 }),
  trailing: boolean(),
});
interface MountPlan {
  readonly start: string;
  readonly names: ReadonlyArray<string>;
  readonly trailing: boolean;
}

const sectionArb = record(
  { media: subarray(NAMES, { maxLength: 3 }), mounts: array(mountArb, { maxLength: 2 }) },
  { requiredKeys: [] },
);

interface Section {
  readonly media?: ReadonlyArray<string>;
  readonly mounts?: ReadonlyArray<MountPlan>;
}

type Plan = { readonly repos?: Section; readonly cloud?: Section; readonly docker?: Section };

const historyArb = record(
  { repos: sectionArb, cloud: sectionArb, docker: sectionArb },
  { requiredKeys: [] },
);

// The README's Drivers table in the owner's words: by its section, each driver, its label, what it
// supports and what it scans when its section says nothing.
const DRIVERS = {
  repos: {
    driver: "repos",
    label: "Repositories",
    supports: ["Local", "Removable", "Network", "VmShare"],
    defaults: ["Local"],
  },
  cloud: {
    driver: "cloud",
    label: "Cloud folders",
    supports: ["FileProvider", "Local"],
    defaults: ["FileProvider"],
  },
  docker: { driver: "docker", label: "Containers", supports: ["Local"], defaults: ["Local"] },
} as const;

type Key = keyof typeof DRIVERS;
const KEYS = Object.keys(DRIVERS) as ReadonlyArray<Key>;

const textOf = (mount: MountPlan) =>
  `${mount.start}${mount.names.join("/")}${mount.trailing ? "/" : ""}`;

// `~/` the home folder, `.` and empty segments dropped, `..` up, no trailing slash.
const resolved = (text: string) => {
  const full = text.startsWith("~/") ? `${HOME}/${text.slice(2)}` : text;
  const names: Array<string> = [];
  for (const segment of full.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") names.pop();
    else names.push(segment);
  }
  return `/${names.join("/")}`;
};

const mountsOf = (plan: Plan, key: Key) => (plan[key]?.mounts ?? []).map((one) => textOf(one));

const fileOf = (plan: Plan) => ({
  repos: {
    roots: ["~/"],
    archive_roots: [],
    archive_dir: "~/a",
    keep: [],
    delete: { paths: [], names: [] },
    archive_days: 1,
    worktree_days: 1,
    artifact_days: 1,
    ...(plan.repos?.media === undefined ? {} : { media: plan.repos.media }),
    ...(plan.repos?.mounts === undefined ? {} : { mounts: mountsOf(plan, "repos") }),
  },
  apps: { keep: [], unused_days: 1 },
  ...Object.fromEntries(
    (["cloud", "docker"] as const).flatMap((key) =>
      plan[key] === undefined
        ? []
        : [
            [
              key,
              {
                ...(plan[key].media === undefined ? {} : { media: plan[key].media }),
                ...(plan[key].mounts === undefined ? {} : { mounts: mountsOf(plan, key) }),
              },
            ],
          ],
    ),
  ),
});

const drive = (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const loaded = loadConfig(fileOf(plan), AbsolutePath.make(HOME));
  if (Result.isFailure(loaded)) {
    observe("refused", loaded.failure);
    return;
  }
  const scans = loaded.success.config.scans;
  observe(
    "scans",
    Object.fromEntries(
      KEYS.map((key) => {
        const scan = scans.find((one) => one.driver === DRIVERS[key].driver);
        return [key, { media: scan?.media, mounts: scan?.mounts }];
      }),
    ),
  );
};

// What a refusal names: for a medium a driver does not support, the key, the driver, the medium and
// every medium it supports; for a name that is no medium, the key and the name. Else, for two
// mounts of one section naming one folder, the list and both. Empty when the file loads.
const owed = (plan: Plan): ReadonlyArray<string> => {
  const media = KEYS.flatMap((key) => {
    const { driver, label, supports } = DRIVERS[key];
    return (plan[key]?.media ?? []).flatMap((name) => {
      if (!MEDIA.has(name)) return [`${key}.media`, `"${name}" is no medium`];
      if ((supports as ReadonlyArray<string>).includes(name)) return [];
      return [
        `${key}.media`,
        `${label} (${driver}) cannot scan "${name}"`,
        `it supports ${supports.map((one) => `"${one}"`).join(", ")}`,
      ];
    });
  });
  if (media.length > 0) return [...new Set(media)];
  return KEYS.flatMap((key) => {
    const mounts = mountsOf(plan, key);
    return mounts.flatMap((mount, index) => {
      const first = mounts.findIndex((other) => resolved(other) === resolved(mount));
      return first < index ? [`${key}.mounts`, `"${mounts[first]}"`, `"${mount}"`] : [];
    });
  });
};

const scansOf = (plan: Plan) =>
  Object.fromEntries(
    KEYS.map((key) => [
      key,
      {
        media: plan[key]?.media ?? DRIVERS[key].defaults,
        mounts: mountsOf(plan, key).map((one) => resolved(one)),
      },
    ]),
  );

const LAW =
  "CF7 a section naming a medium its driver does not support, or a name that is no medium, is refused, naming the key, the driver, the medium and every medium the driver supports; two mounts of one section naming one folder are refused, naming both; else each driver scans the media its section names, else its defaults, and the mounts it names, absolute and normalised";

const check = (
  plan: Plan,
  observations: ReadonlyArray<{ checkpoint: string; value: unknown }>,
): Verdict => {
  const refusal = observations.find((one) => one.checkpoint === "refused");
  const parts = owed(plan);
  if (parts.length > 0 || refusal !== undefined) {
    const message = typeof refusal?.value === "string" ? refusal.value : "";
    return (
      differs(
        "refused",
        LAW,
        { refused: refusal !== undefined, named: parts.filter((part) => message.includes(part)) },
        { refused: parts.length > 0, named: parts },
      ) ?? pass
    );
  }
  const scans = observations.find((one) => one.checkpoint === "scans")?.value;
  return differs("scans", LAW, scans, scansOf(plan)) ?? pass;
};

const mount = (start: string, ...names: Array<string>): MountPlan => ({
  start,
  names,
  trailing: false,
});

oracleProperty<Plan, null>({
  id: "configMedia",
  law: {
    statement:
      "For every config.json whose repos, cloud and docker sections name any media and mounts, loadConfig refuses a medium the driver does not support (repos: Local, Removable, Network, VmShare; cloud: FileProvider, Local; docker: Local) or a name that is no medium, naming the key, the driver, the medium and every medium it supports; else refuses two mounts of one section naming one folder, naming both; else each driver scans the media its section names or, left out, its defaults (repos Local, cloud FileProvider, docker Local), and the mounts it names, absolute and normalised with `~/` the home folder (CF7)",
    authority:
      "owner decision 2026-12-08 (what a driver scans is configurable in its own section: `media` replacing its defaults within what it supports, `mounts` besides; asking outside what it supports refused at load naming the driver, the medium and what it supports; an unknown medium never selectable); README.md's generated Drivers table (scripts/docs.ts from engine/drivers/manifest.ts)",
    limits:
      "Three of the sections that choose (apps, xcode and downloads have Docker's shape); a mount's own medium is known only from a run's mount table: tests/oracles/medium.oracle.test.ts (M2, M3, M5) and tests/driver-media.test.ts",
  },
  owns: [
    "src/domain/driverMedia.ts#scansOf",
    "src/domain/driverMedia.ts#scanOf",
    "src/domain/driverMedia.ts#mediaRefusals",
    "src/domain/scan.ts#choiceRefusals",
  ],
  histories: {
    arbitrary: historyArb,
    runs: 300,
    fixedSeeds: [1, 2],
    fixed: [
      { name: "every section says nothing: the defaults", history: {} },
      {
        name: "repositories on an external disk and OrbStack's share; the cloud on this disk too",
        history: {
          repos: { media: ["Local", "Removable"], mounts: [mount("~/", "OrbStack")] },
          cloud: { media: ["Local", "FileProvider"] },
        },
      },
      {
        name: "the system volume asked of repos, a name that is no medium of the cloud, Docker off this disk",
        history: {
          repos: { media: ["System"] },
          cloud: { media: ["Floppy"] },
          docker: { media: ["Removable"] },
        },
      },
      {
        name: "repos only on the mount it names, written twice",
        history: {
          repos: {
            media: [],
            mounts: [mount("~/", ".", "OrbStack"), mount(`${HOME}/`, "OrbStack")],
          },
        },
      },
    ],
  },
  model: () => null,
  driver: recording(drive),
  check: (history, observations) => thrownVerdict(observations) ?? check(history, observations),
});
