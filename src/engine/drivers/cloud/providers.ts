// Folder names are <Provider>-<account>; one account signed in twice shows as OneDrive-X next to
// OneDrive-OneDrive-X.
export interface Provider {
  readonly key: string;
  readonly label: string;
}

const providers: ReadonlyArray<readonly [prefix: string, provider: Provider]> = [
  ["GoogleDrive", { key: "googleDrive", label: "Google Drive" }],
  ["OneDrive", { key: "oneDrive", label: "OneDrive" }],
  ["Dropbox", { key: "dropbox", label: "Dropbox" }],
  ["Box", { key: "box", label: "Box" }],
];

// Null for a name that is no File Provider domain (".DS_Store").
export const providerOf = (name: string): Provider | null => {
  if (name.startsWith(".")) return null;
  const prefix = name.split("-")[0] ?? name;
  const found = providers.find(([start]) => start === prefix);
  if (found !== undefined) return found[1];
  return { key: `fileProvider:${prefix}`, label: prefix };
};

// "OneDrive-OneDrive-Acme" → "OneDrive-Acme": the provider repeated.
const canonical = (name: string) => {
  const [first, second, ...rest] = name.split("-");
  return first !== undefined && first === second ? [first, ...rest].join("-") : name;
};

// Groups of two or more folder names that name one account.
export const duplicateDomains = (
  names: ReadonlyArray<string>,
): ReadonlyArray<ReadonlyArray<string>> =>
  [...Map.groupBy(names, canonical).values()].filter((group) => group.length > 1);
