// What a branch was merged as comes from the code host (src/strategy/PullRequests.ts), never from
// git. One `git ls-remote` per remote per command, not one per branch.
import { Context, Effect, Layer, Schema } from "effect";
import { CommandFailed } from "../errors.ts";
import { type AbsolutePath, CommitSha } from "../domain/primitives.ts";
import { exec } from "./exec.ts";
import { once } from "./once.ts";

interface LocalBranch {
  readonly name: string;
  readonly head: CommitSha;
}

// Where a local branch's upstream is, as this repository last fetched it.
export interface Tracking {
  // "origin/feat".
  readonly upstream: string;
  readonly remote: string;
  // The upstream's branch name on its remote.
  readonly branch: string;
  // Its commit as last fetched; null when the remote no longer has it.
  readonly head: CommitSha | null;
}

type Fx<A> = Effect.Effect<A, CommandFailed>;

// What the repository's own refs say, read at once (no network).
export interface Refs {
  readonly local: ReadonlyArray<LocalBranch>;
  // Each local branch's upstream: branch name → where it tracks.
  readonly tracking: ReadonlyMap<string, Tracking>;
  // The branches the remotes name as their default (refs/remotes/*/HEAD).
  readonly defaults: ReadonlyArray<string>;
  // Where each remote's default branch is, as last fetched ("origin/main").
  readonly defaultHeads: ReadonlyArray<RemoteHead>;
}

export interface RemoteHead {
  // "origin/main".
  readonly name: string;
  readonly head: CommitSha;
}

export interface BranchesApi {
  readonly refs: (repo: AbsolutePath) => Fx<Refs>;
  readonly local: (repo: AbsolutePath) => Fx<ReadonlyArray<LocalBranch>>;
  // The branch the main worktree has checked out; null when detached.
  readonly checkedOut: (repo: AbsolutePath) => Fx<string | null>;
  // The branches the remotes name as their default (refs/remotes/*/HEAD).
  readonly defaults: (repo: AbsolutePath) => Fx<ReadonlyArray<string>>;
  // The branches that stash entries were made on.
  readonly stashed: (repo: AbsolutePath) => Fx<ReadonlyArray<string>>;
  // Whether `commit` is `descendant` or one of its ancestors. Fails when git
  // does not have `descendant`.
  readonly reaches: (repo: AbsolutePath, commit: CommitSha, descendant: CommitSha) => Fx<boolean>;
  // The remote the branch pushes to: its upstream, else `origin` if there is one.
  readonly remoteOf: (repo: AbsolutePath, branch: string) => Fx<string | null>;
  // Where the branch is on the remote now (asks the remote); null when it is gone.
  readonly remoteHead: (repo: AbsolutePath, remote: string, branch: string) => Fx<CommitSha | null>;
  // Each local branch's upstream, from the repository's own refs (no
  // network): branch name → where it tracks.
  readonly tracking: (repo: AbsolutePath) => Fx<ReadonlyMap<string, Tracking>>;
  readonly deleteLocal: (repo: AbsolutePath, branch: string) => Fx<void>;
  // Deletes the branch on the remote only if it is still at `expected`.
  readonly deleteRemote: (
    repo: AbsolutePath,
    remote: string,
    branch: string,
    expected: CommitSha,
  ) => Fx<void>;
}

const git = (repo: AbsolutePath, ...args: ReadonlyArray<string>) =>
  exec("git", ["-C", repo, ...args]);

const lines = (text: string) => text.split("\n").filter((line) => line !== "");

const decodeSha = (command: string) => (text: string) =>
  Schema.decodeEffect(CommitSha)(text).pipe(
    Effect.mapError((error) => new CommandFailed({ command, message: error.message })),
  );

const nullIfEmpty = (text: string) => (text.trim() === "" ? null : text.trim());

// `symbolic-ref -q` exits 1 when HEAD is detached.
const checkedOut = (repo: AbsolutePath) =>
  git(repo, "symbolic-ref", "--short", "-q", "HEAD").pipe(
    Effect.map(nullIfEmpty),
    Effect.orElseSucceed(() => null),
  );

// A stash entry's subject is `WIP on <branch>: …` or `On <branch>: …`;
// `(no branch)` for a detached HEAD.
const stashBranch = (subject: string): ReadonlyArray<string> => {
  const prefix = ["WIP on ", "On "].find((start) => subject.startsWith(start));
  if (prefix === undefined) return [];
  const rest = subject.slice(prefix.length);
  const end = rest.indexOf(": ");
  const branch = end === -1 ? rest : rest.slice(0, end);
  return branch === "(no branch)" ? [] : [branch];
};

const stashed = (repo: AbsolutePath) =>
  git(repo, "stash", "list", "--format=%gs").pipe(
    Effect.map((out) => lines(out).flatMap((subject) => stashBranch(subject))),
  );

const reaches = (repo: AbsolutePath, commit: CommitSha, descendant: CommitSha) =>
  commit === descendant
    ? Effect.succeed(true)
    : git(repo, "merge-base", commit, descendant).pipe(Effect.map((out) => out.trim() === commit));

const remoteOf = (repo: AbsolutePath, branch: string) =>
  Effect.gen(function* () {
    const upstream = yield* git(repo, "config", "--get", `branch.${branch}.remote`).pipe(
      Effect.map(nullIfEmpty),
      Effect.orElseSucceed(() => null),
    );
    if (upstream !== null && upstream !== ".") return upstream;
    const remotes = lines(yield* git(repo, "remote"));
    return remotes.includes("origin") ? "origin" : null;
  });

// `ls-remote --heads` prints `<sha>\trefs/heads/<branch>` for each branch.
const parseRemoteHeads = (out: string) =>
  Effect.forEach(lines(out), (line) => {
    const [sha = "", ref = ""] = line.split("\t");
    return decodeSha("git ls-remote")(sha).pipe(
      Effect.map((head) => [ref.replace(/^refs\/heads\//, ""), head] as const),
    );
  }).pipe(Effect.map((heads) => new Map(heads)));

const remoteHeads = (repo: AbsolutePath, remote: string) =>
  git(repo, "ls-remote", "--heads", remote).pipe(Effect.flatMap(parseRemoteHeads));

const sharedRemoteHead = Effect.sync(() => {
  const listed = once<ReadonlyMap<string, CommitSha>, CommandFailed>();
  return (repo: AbsolutePath, remote: string, branch: string) =>
    listed(`${repo}\0${remote}`, remoteHeads(repo, remote)).pipe(
      Effect.map((heads) => heads.get(branch) ?? null),
    );
});

// One line per ref under refs/heads and refs/remotes:
// `<sha>\t<ref>\t<upstream remote>\t<upstream ref>\t<symref target>`; every
// field is a ref name or a sha, so none holds a tab, and a branch's name has
// no tab or space.
const REF_FORMAT = [
  "%(objectname)",
  "%(refname)",
  "%(upstream:remotename)",
  "%(upstream:lstrip=2)",
  "%(symref:lstrip=3)",
].join("%09");

interface RefLine {
  readonly sha: string;
  readonly ref: string;
  readonly remote: string;
  readonly upstream: string;
  readonly symref: string;
}

const refLine = (line: string): RefLine => {
  const [sha = "", ref = "", remote = "", upstream = "", symref = ""] = line.split("\t");
  return { sha, ref, remote, upstream, symref };
};

const HEADS = "refs/heads/";
const REMOTES = "refs/remotes/";

const trackingOf = (heads: ReadonlyArray<RefLine>, remoteShas: ReadonlyMap<string, string>) =>
  Effect.gen(function* () {
    const found = new Map<string, Tracking>();
    for (const line of heads) {
      if (line.remote === "" || line.upstream === "") continue;
      const sha = remoteShas.get(line.upstream);
      found.set(line.ref.slice(HEADS.length), {
        upstream: line.upstream,
        remote: line.remote,
        branch: line.upstream.slice(line.remote.length + 1),
        head: sha === undefined ? null : yield* decodeSha("git for-each-ref")(sha),
      });
    }
    return found;
  });

const parseRefs = (out: string): Fx<Refs> =>
  Effect.gen(function* () {
    const all = lines(out).map((line) => refLine(line));
    const heads = all.filter((line) => line.ref.startsWith(HEADS));
    const remotes = all.filter((line) => line.ref.startsWith(REMOTES));
    const local = yield* Effect.forEach(heads, (line) =>
      decodeSha("git for-each-ref")(line.sha).pipe(
        Effect.map((head) => ({ name: line.ref.slice(HEADS.length), head })),
      ),
    );
    const remoteShas = new Map(remotes.map((line) => [line.ref.slice(REMOTES.length), line.sha]));
    const named = remotes.filter((line) => line.ref.endsWith("/HEAD") && line.symref !== "");
    const defaultHeads = yield* Effect.forEach(named, (line) =>
      decodeSha("git for-each-ref")(line.sha).pipe(
        Effect.map((head) => ({
          name: `${line.ref.slice(REMOTES.length, -"/HEAD".length)}/${line.symref}`,
          head,
        })),
      ),
    );
    return {
      local,
      tracking: yield* trackingOf(heads, remoteShas),
      defaults: named.map((line) => line.symref),
      defaultHeads,
    };
  });

const refs = (repo: AbsolutePath) =>
  git(repo, "for-each-ref", `--format=${REF_FORMAT}`, "refs/heads", "refs/remotes").pipe(
    Effect.flatMap(parseRefs),
  );

export class Branches extends Context.Service<Branches, BranchesApi>()("mac-cleanup/Branches") {
  static readonly Live = Layer.effect(
    Branches,
    Effect.map(sharedRemoteHead, (remoteHead) => ({
      refs,
      local: (repo) => Effect.map(refs(repo), (found) => found.local),
      checkedOut,
      defaults: (repo) => Effect.map(refs(repo), (found) => found.defaults),
      stashed,
      reaches,
      remoteOf,
      remoteHead,
      tracking: (repo) => Effect.map(refs(repo), (found) => found.tracking),
      deleteLocal: (repo, branch) => git(repo, "branch", "-D", branch).pipe(Effect.asVoid),
      deleteRemote: (repo, remote, branch, expected) =>
        git(
          repo,
          "push",
          `--force-with-lease=refs/heads/${branch}:${expected}`,
          remote,
          "--delete",
          `refs/heads/${branch}`,
        ).pipe(Effect.asVoid),
    })),
  );
}
