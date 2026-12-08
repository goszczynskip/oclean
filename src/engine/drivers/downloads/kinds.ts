type ItemKind = "Installer" | "OpenedArchive" | "File" | "Skipped";

const INSTALLERS = [".dmg", ".pkg", ".mpkg"];
// Longest first: foo.tar.gz is an archive of "foo", not of "foo.tar".
const ARCHIVES = [
  ".tar.gz",
  ".tar.bz2",
  ".tar.xz",
  ".tar.zst",
  ".tgz",
  ".tbz",
  ".txz",
  ".tar",
  ".zip",
  ".xip",
  ".7z",
];
const IN_FLIGHT = [".download", ".crdownload", ".part"];

const endsWith = (name: string, suffix: string) => name.toLowerCase().endsWith(suffix);

// What extracting the archive gives (foo.tar.gz → foo); null for no archive.
export const archiveStem = (name: string): string | null => {
  const suffix = ARCHIVES.find((one) => endsWith(name, one));
  if (suffix === undefined) return null;
  const stem = name.slice(0, -suffix.length);
  return stem === "" ? null : stem;
};

export const kindOf = (name: string, siblings: ReadonlySet<string>): ItemKind => {
  if (name.startsWith(".") || IN_FLIGHT.some((suffix) => endsWith(name, suffix))) {
    return "Skipped";
  }
  if (INSTALLERS.some((suffix) => endsWith(name, suffix))) return "Installer";
  const stem = archiveStem(name);
  return stem !== null && siblings.has(stem) ? "OpenedArchive" : "File";
};
