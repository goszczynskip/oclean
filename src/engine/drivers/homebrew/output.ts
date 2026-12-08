// What brew prints for a dry run:
//   Would remove: /opt/homebrew/Cellar/sqlite/3.50.4 (13 files, 5.1MB)
//   Would remove (broken link): /opt/homebrew/bin/code
//   ==> This operation would free approximately 566.2MB of disk space.
// and `brew autoremove -n`:
//   ==> Would autoremove 2 unneeded formulae:
//   libfoo
// Sizes are Homebrew's disk_usage_readable: binary units (1KB = 1024 B), one decimal.
// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Option, Schema, SchemaGetter } from "effect";
import { AbsolutePath, Bytes } from "../../../domain/primitives.ts";

const UNITS: Readonly<Record<string, number>> = {
  B: 1,
  KB: 1024,
  MB: 1024 ** 2,
  GB: 1024 ** 3,
  TB: 1024 ** 4,
};

// NaN for anything that is not a size, which Bytes then refuses.
const parseSize = (text: string): number => {
  const trimmed = text.trim();
  const unitAt = trimmed.search(/[A-Za-z]/);
  if (unitAt <= 0) return Number.NaN;
  const factor = UNITS[trimmed.slice(unitAt)];
  const amount = Number(trimmed.slice(0, unitAt));
  return factor === undefined || Number.isNaN(amount) ? Number.NaN : Math.round(amount * factor);
};

const BrewSize = Schema.String.pipe(
  Schema.decodeTo(Bytes, {
    decode: SchemaGetter.transform(parseSize),
    encode: SchemaGetter.transform((bytes: number) => `${bytes}B`),
  }),
);

const CleanupItem = Schema.Struct({
  path: AbsolutePath,
  // A broken link frees nothing worth counting.
  bytes: Bytes,
});
type CleanupItem = typeof CleanupItem.Type;

const WOULD_REMOVE = "Would remove: ";
const BROKEN_LINK = "Would remove (broken link): ";

const decodeSize = Schema.decodeUnknownOption(BrewSize);
const decodePath = Schema.decodeUnknownOption(AbsolutePath);

// "<path> (<N> files, <size>)" or "<path> (<size>)": the size is the last
// comma-separated part inside the last parentheses.
const removal = (rest: string): CleanupItem | null => {
  const open = rest.lastIndexOf(" (");
  if (open === -1 || !rest.endsWith(")")) return null;
  const size =
    rest
      .slice(open + 2, -1)
      .split(", ")
      .at(-1) ?? "";
  const path = decodePath(rest.slice(0, open));
  const bytes = decodeSize(size);
  if (Option.isNone(path) || Option.isNone(bytes)) return null;
  return { path: path.value, bytes: bytes.value };
};

const itemOf = (line: string): CleanupItem | null => {
  if (line.startsWith(BROKEN_LINK)) {
    const path = decodePath(line.slice(BROKEN_LINK.length).trim());
    return Option.isSome(path) ? { path: path.value, bytes: Bytes.make(0) } : null;
  }
  return line.startsWith(WOULD_REMOVE) ? removal(line.slice(WOULD_REMOVE.length).trim()) : null;
};

// Every item a `brew cleanup -n` would remove.
export const cleanupItems = (said: string): ReadonlyArray<CleanupItem> =>
  said.split("\n").flatMap((line) => itemOf(line.trim()) ?? []);

export const totalBytes = (items: ReadonlyArray<CleanupItem>) =>
  Bytes.make(items.reduce((sum, item) => sum + item.bytes, 0));

// The formulae `brew autoremove -n` would remove.
export const autoremoveNames = (said: string): ReadonlyArray<string> => {
  const lines = said.split("\n").map((line) => line.trim());
  const start = lines.findIndex((line) => line.startsWith("==> Would autoremove"));
  if (start === -1) return [];
  return lines.slice(start + 1).filter((line) => line !== "" && !line.startsWith("==>"));
};

// Formulae with more than one version in the Cellar: name → versions.
export const multiVersion = (
  cellar: ReadonlyArray<readonly [formula: string, versions: ReadonlyArray<string>]>,
) => cellar.filter(([, versions]) => versions.length > 1);
