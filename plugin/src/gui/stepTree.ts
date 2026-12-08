import type { Tick } from "./ui/tick.ts";

export interface Subject {
  readonly ref: string;
  readonly subject: string;
  readonly frees: number;
}

export interface Leaf<T extends Subject> {
  readonly _tag: "Step";
  readonly step: T;
}

export interface Folder<T extends Subject> {
  readonly _tag: "Folder";
  // The folders below the scan root (or common prefix), joined: `work/client`.
  readonly label: string;
  // The folder's full path.
  readonly path: string;
  readonly bytes: number;
  readonly count: number;
  readonly refs: ReadonlyArray<string>;
  readonly children: ReadonlyArray<Node<T>>;
}

export type Node<T extends Subject> = Leaf<T> | Folder<T>;

const segmentsOf = (path: string) => path.split("/").filter((part) => part !== "");

const parentOf = (subject: string) => segmentsOf(subject).slice(0, -1);

const startsWith = (segments: ReadonlyArray<string>, prefix: ReadonlyArray<string>) =>
  prefix.length <= segments.length && prefix.every((part, index) => segments[index] === part);

const commonPrefix = (lists: ReadonlyArray<ReadonlyArray<string>>): ReadonlyArray<string> => {
  const [first, ...rest] = lists;
  if (first === undefined) return [];
  let length = first.length;
  for (const list of rest) {
    let same = 0;
    while (same < length && list[same] === first[same]) same += 1;
    length = same;
  }
  return first.slice(0, length);
};

interface Trie<T extends Subject> {
  readonly folders: Map<string, Trie<T>>;
  readonly steps: Array<T>;
}

const emptyTrie = <T extends Subject>(): Trie<T> => ({ folders: new Map(), steps: [] });

const insert = <T extends Subject>(trie: Trie<T>, folders: ReadonlyArray<string>, step: T) => {
  let at = trie;
  for (const part of folders) {
    const next = at.folders.get(part) ?? emptyTrie<T>();
    at.folders.set(part, next);
    at = next;
  }
  at.steps.push(step);
};

const bytesOf = <T extends Subject>(node: Node<T>) =>
  node._tag === "Step" ? node.step.frees : node.bytes;

const pathOf = <T extends Subject>(node: Node<T>) =>
  node._tag === "Step" ? node.step.subject : node.path;

// Largest first; equal sizes by path, so the order does not move.
const sorted = <T extends Subject>(nodes: ReadonlyArray<Node<T>>): ReadonlyArray<Node<T>> =>
  nodes.toSorted((a, b) => bytesOf(b) - bytesOf(a) || pathOf(a).localeCompare(pathOf(b)));

const folderOf = <T extends Subject>(
  label: ReadonlyArray<string>,
  path: ReadonlyArray<string>,
  children: ReadonlyArray<Node<T>>,
): Folder<T> => ({
  _tag: "Folder",
  label: label.join("/"),
  path: `/${path.join("/")}`,
  bytes: children.reduce((sum, child) => sum + bytesOf(child), 0),
  count: children.reduce((sum, child) => sum + (child._tag === "Step" ? 1 : child.count), 0),
  refs: children.flatMap((child) => (child._tag === "Step" ? [child.step.ref] : child.refs)),
  children: sorted(children),
});

const nodesOf = <T extends Subject>(
  trie: Trie<T>,
  path: ReadonlyArray<string>,
): ReadonlyArray<Node<T>> => [
  ...trie.steps.map((step): Node<T> => ({ _tag: "Step", step })),
  ...[...trie.folders].map(([name, below]) => folderNode(below, [name], [...path, name])),
];

// A folder with one folder in it is merged with it; one holding a single step
// is that step.
const folderNode = <T extends Subject>(
  trie: Trie<T>,
  label: ReadonlyArray<string>,
  path: ReadonlyArray<string>,
): Node<T> => {
  const only =
    trie.steps.length === 0 && trie.folders.size === 1 ? [...trie.folders][0] : undefined;
  if (only !== undefined) return folderNode(only[1], [...label, only[0]], [...path, only[0]]);
  const folder = folderOf(label, path, nodesOf(trie, path));
  const [child] = folder.children;
  return folder.count === 1 && child !== undefined ? child : folder;
};

// The longest scan root that holds the subject, else none.
const rootOf = (subject: string, roots: ReadonlyArray<ReadonlyArray<string>>) => {
  const holding = roots.filter((root) => startsWith(segmentsOf(subject), root));
  return holding.toSorted((a, b) => b.length - a.length)[0];
};

// Steps under a scan root are grouped by the folders below it; the others by
// the folders below the prefix they all share.
export const groupSteps = <T extends Subject>(
  steps: ReadonlyArray<T>,
  roots: ReadonlyArray<string> = [],
): ReadonlyArray<Node<T>> => {
  const rootSegments = roots.map((root) => segmentsOf(root));
  const bases = new Map<string, { base: ReadonlyArray<string>; steps: Array<T> }>();
  const loose: Array<T> = [];
  for (const step of steps) {
    const root = rootOf(step.subject, rootSegments);
    if (root === undefined) loose.push(step);
    else {
      const entry = bases.get(root.join("/")) ?? { base: root, steps: [] };
      entry.steps.push(step);
      bases.set(root.join("/"), entry);
    }
  }
  const prefix = commonPrefix(loose.map((step) => parentOf(step.subject)));
  const groups = [...bases.values(), { base: prefix, steps: loose }];
  return sorted(
    groups.flatMap(({ base, steps: inside }) => {
      const trie = emptyTrie<T>();
      for (const step of inside) insert(trie, parentOf(step.subject).slice(base.length), step);
      return nodesOf(trie, base);
    }),
  );
};

// A group's checkbox: whether none, some or all of its steps are selected.
export const tickOf = (refs: ReadonlyArray<string>, selected: ReadonlySet<string>): Tick => {
  const chosen = refs.filter((ref) => selected.has(ref)).length;
  if (chosen === 0) return "none";
  return chosen === refs.length ? "all" : "some";
};

// Groups of up to this many steps start open.
export const OPEN_UP_TO = 5;

export const startsOpen = (folder: { readonly count: number }) => folder.count <= OPEN_UP_TO;
