// README.md's generated sections (between `<!-- gen:<name> -->` and `<!-- /gen:<name> -->`);
// tests/docs-generated.test.ts fails when they drift.
import { readFile, writeFile } from "node:fs/promises";
import { NodeServices } from "@effect/platform-node";
import { Data, Effect, Option, SchemaAST } from "effect";
import { CliOutput, Command, type HelpDoc as Help } from "effect/cli";

type HelpDoc = Help.HelpDoc;
import { app } from "../src/cli/commands.ts";
import { ConfigFile, DEFAULT_SOURCES, sectionKeys } from "../src/domain/configFile.ts";
import {
  claimOrder,
  driverEntry,
  mediaOf,
  type SectionKey,
  sections as driverSections,
} from "../src/engine/drivers/manifest.ts";
import { switchedOn } from "../src/engine/switches.ts";
import {
  type AppProfile,
  DEFAULT_PROFILE,
  type Need,
} from "../src/engine/drivers/appFootprint/profiles.ts";

// --- Commands: the help each command prints for `--help`.

const helpOf = (path: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const docs: Array<HelpDoc> = [];
    const presenter: CliOutput.Presenter = {
      present: (event) =>
        Effect.sync(() => {
          if (event._tag === "Help") docs.push(event.helpDoc);
        }),
    };
    yield* Command.runWith(app, { version: "docs" })([...path, "--help"]).pipe(
      Effect.provideService(CliOutput.Presenter, presenter),
      Effect.ignore,
    );
    const [doc] = docs;
    if (doc === undefined) return yield* Effect.die(`no help for ${path.join(" ")}`);
    return doc;
  });

const flagNames = (doc: HelpDoc) => doc.flags.map((flag) => `\`--${flag.name}\``).join(", ");

const globalFlag = (flag: HelpDoc["flags"][number]) => {
  const about: string = Option.getOrElse(flag.description, () => "");
  return `\`--${flag.name}\` (${about})`;
};

const commandLine = (doc: HelpDoc) => {
  const flags = doc.flags.length === 0 ? "" : ` Flags: ${flagNames(doc)}.`;
  return `- \`${doc.usage}\`: ${doc.description}.${flags}`;
};

const commands = Effect.gen(function* () {
  const root = yield* helpOf([]);
  const names = (root.subcommands ?? []).flatMap((group) => group.commands.map((one) => one.name));
  const docs = yield* Effect.forEach(names, (name) => helpOf([name]));
  return [
    ...docs.map((doc) => commandLine(doc)),
    "",
    `Every command: ${root.flags.map((flag) => globalFlag(flag)).join(", ")}.`,
  ].join("\n");
});

// --- Configuration: each key of the ConfigFile Schema, a driver's section with each of its keys
// (drivers/manifest.ts `sections`), with their descriptions.

type Field = { readonly ast: SchemaAST.AST };

const row = (key: string, field: Field, required: string) => {
  const optional = field.ast.context?.isOptional === true ? "optional" : required;
  const about = SchemaAST.resolveDescription(field.ast) ?? "";
  return `| \`${key}\` | ${optional} | ${about} |`;
};

const sectionRows = (key: SectionKey) => {
  const section = driverSections[key];
  const fields: Readonly<Record<string, Field>> = section.schema.fields;
  const required = section.optional ? "optional" : "required";
  return [
    row(key, ConfigFile.fields[key], "required"),
    ...Object.entries(fields).map(([inner, field]) => row(`${key}.${inner}`, field, required)),
  ];
};

const configTable = () => {
  const globals = Object.entries(ConfigFile.fields)
    .filter(([key]) => !Object.hasOwn(driverSections, key))
    .map(([key, field]) => row(key, field, "required"));
  return [
    "Keys every driver shares:",
    "",
    "| Key | | Means (default) |",
    "|---|---|---|",
    ...globals,
    "",
    "Each driver's own section (a key of an optional section is optional within it):",
    "",
    "| Key | | Means (default) |",
    "|---|---|---|",
    ...sectionKeys.flatMap((key) => sectionRows(key)),
  ].join("\n");
};

// --- Drivers: the manifest's entries, and what a config without `sources`
// plans for each.

const NO_SOURCES = DEFAULT_SOURCES;

const onOff = (on: boolean) => (on ? "on" : "off");

const switchText = (id: string) => {
  const entry = driverEntry(id);
  if (entry === undefined || !entry.ownSwitch) return "none: it only reports";
  const own = `\`${id}\``;
  if (entry.offUntilOn === true) return `${own}; off until it is on`;
  const category =
    entry.categorySwitch === null
      ? ", on without it"
      : entry.categorySwitch === id
        ? ""
        : `, else \`${entry.categorySwitch}\``;
  const kinds = Object.entries(entry.kindSwitches ?? {}).map(
    ([kind, key]) => `; \`${kind}\`: ${key === null ? "on without it" : `\`${key}\``}`,
  );
  return `${own}${category}${kinds.join("")}`;
};

const codeList = (all: ReadonlyArray<string>) => all.map((one) => `\`${one}\``).join(", ");

const driverRow = (id: string) => {
  const entry = driverEntry(id);
  const label = entry?.label ?? id;
  const shown = entry?.category ?? "";
  const kinds = Object.keys(entry?.kindSwitches ?? {}).map(
    (kind) => `; \`${kind}\` ${onOff(switchedOn(NO_SOURCES, id, kind))}`,
  );
  const daily =
    entry?.ownSwitch === true ? `${onOff(switchedOn(NO_SOURCES, id, ""))}${kinds.join("")}` : "—";
  const media = mediaOf(id);
  const chosen = media.chosenIn === undefined ? "—" : `\`${media.chosenIn}\``;
  return `| \`${id}\` | ${label} | ${shown} | ${codeList(media.supports)} | ${codeList(media.defaults)} | ${chosen} | ${switchText(id)} | ${daily} |`;
};

// config.json's category keys and what each is without a key.
const CATEGORY_KEYS = {
  caches: NO_SOURCES.caches,
  packages: NO_SOURCES.packages,
  devtools: NO_SOURCES.devtools,
  simulators: NO_SOURCES.simulators,
  docker: NO_SOURCES.docker,
  runtimes: NO_SOURCES.runtimes,
  models: NO_SOURCES.models,
  merged_prs: NO_SOURCES.mergedPrs,
};

const drivers = () =>
  [
    "| Driver | Label | Shown in | Supports | Scans by default | Chosen in | `sources` switch | Without `sources` |",
    "|---|---|---|---|---|---|---|---|",
    ...claimOrder.map((id) => driverRow(id)),
    "",
    "Supports: the media (where the bytes live) a driver's code can work on; it scans its defaults unless its section (Chosen in) says `media` (a list of media it supports, replacing the defaults, `[]` for none) or names `mounts` (mount points or folders it may enter besides, when their medium is one it supports). A medium it does not support is refused when config.json is loaded, naming the driver and what it supports; a mount on such a medium is not entered. A driver plans and acts only where it scans, each effect only where it can act (nothing is trashed, deleted or run by a tool on a `Network` or `VmShare` share: they have no Trash macOS keeps for certain); a Sealed cloud folder or an excluded mount stands wherever it is. No walk goes into a place no active driver scans (`Virtual`, `System` and `Unknown` never), and the measurement lists each such place as not scanned, with what to add to scan it.",
    "",
    'For example, repositories on an external disk and in one OrbStack machine, and iCloud Drive with the legacy Dropbox folder and Google Drive\'s cache: `"repos": { …, "media": ["Local", "Removable"], "mounts": ["~/OrbStack"] }`, `"cloud": { "media": ["FileProvider", "Local"] }`.',
    "",
    `Category keys, without \`sources\`: ${Object.entries(CATEGORY_KEYS)
      .map(([key, on]) => `\`${key}\` ${onOff(on)}`)
      .join(", ")}. \`merged_prs\` gates the repos driver's merged pull requests.`,
  ].join("\n");

// --- App profiles: how each app is prepared for its steps (appFootprint/profiles.ts).

const NEED_WORDS = {
  Closed: "closed, helpers too",
  AppOnly: "closed, helpers may run",
  NotNeeded: "may run",
};

const closeWords = (profile: AppProfile) =>
  profile.close
    .map((way) =>
      way._tag === "Quit"
        ? "Quit menu"
        : `\`${[way.inBundle.split("/").at(-1), ...way.args].join(" ")}\` (its own)`,
    )
    .join(", then ");

const needWords = (profile: AppProfile) =>
  Object.entries(profile.needs)
    .filter(([kind]) => kind !== "other")
    .map(([kind, need]) => `${kind}: ${NEED_WORDS[need as Need]}`)
    .concat(`other steps: ${NEED_WORDS[profile.needs.other]}`)
    .join("; ");

const profileRow = (profile: AppProfile) =>
  `| ${profile.label} | ${profile.bundleIds.map((id) => `\`${id}\``).join(", ") || "any other"} | ${needWords(profile)} | ${closeWords(profile)} | ${profile.closing ?? ""} |`;

const appProfilesTable = () =>
  [
    "| App | Bundle ids | Needs it | Closes by | Closing also |",
    "|---|---|---|---|---|",
    ...[...(driverEntry("appFootprint")?.appProfiles ?? []), DEFAULT_PROFILE].map((profile) =>
      profileRow(profile),
    ),
  ].join("\n");

// --- The README.

export const sections = Effect.gen(function* () {
  return {
    commands: yield* commands,
    config: configTable(),
    drivers: drivers(),
    appProfiles: appProfilesTable(),
  };
});

const marker = (name: string) => [`<!-- gen:${name} -->`, `<!-- /gen:${name} -->`] as const;

export class MissingSection extends Data.TaggedError("MissingSection")<{
  readonly message: string;
}> {}

const writeSection = (text: string, name: string, body: string) => {
  const [open, close] = marker(name);
  const start = text.indexOf(open);
  const end = text.indexOf(close);
  return start === -1 || end < start
    ? Effect.fail(new MissingSection({ message: `README.md has no ${open} … ${close}` }))
    : Effect.succeed(`${text.slice(0, start + open.length)}\n${body}\n${text.slice(end)}`);
};

// The README with every generated section written anew; a section whose
// markers are missing fails, never a silent skip.
export const regenerate = (readme: string) =>
  Effect.gen(function* () {
    let text = readme;
    for (const [name, body] of Object.entries(yield* sections)) {
      text = yield* writeSection(text, name, body);
    }
    return text;
  });

export const README = new URL("../README.md", import.meta.url);

// The README as `pnpm docs:gen` writes it; the script's and the drift test's
// one way in.
export const regenerated = (readme: string) =>
  Effect.runPromise(regenerate(readme).pipe(Effect.provide(NodeServices.layer)));

if (import.meta.main) {
  await writeFile(README, await regenerated(await readFile(README, "utf8")));
}
