// Claude Code keeps every version it updated to in ~/.local/share/claude/versions, Cursor's agent in
// ~/.local/share/cursor-agent/versions; ~/.local/bin/<cli> links to the one in use. Claude Code's
// transcripts are history, pruned by its cleanupPeriodDays setting: reported.
//
// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12: lib/clean/dev.sh:3538-4252 (versioned agent
// retention: active symlink, keep one previous, unknown link ⇒ keep all).
import { join } from "node:path";
import { Effect, Schema } from "effect";
import { AbsolutePath, type EpochSeconds } from "../../../domain/primitives.ts";
import type { Claim, OwnerRef } from "../../claim.ts";
import type { SurveyContext } from "../../driver.ts";
import { Host } from "../../host.ts";
import { ActionKind, DriverId, OwnerKey } from "../../ids.ts";
import { linkTarget } from "../shared/probes.ts";
import { freesOf, type Held, notice, trashProposal } from "../shared/proposals.ts";
import { compareVersions, oldVersions } from "../shared/versions.ts";

export const TrashOldVersion = ActionKind.make("TrashOldVersion");
export const OldVersionFacts = Schema.Struct({
  version: Schema.String,
  active: Schema.NullOr(AbsolutePath),
});

const ID = DriverId.make("devToolData");
// The active version and this many before it stay.
const KEEP_PREVIOUS = 1;

interface Agent {
  readonly key: string;
  readonly label: string;
  readonly versions: string;
  readonly link: string;
}

const agents: ReadonlyArray<Agent> = [
  {
    key: "claudeCode",
    label: "Claude Code",
    versions: ".local/share/claude/versions",
    link: ".local/bin/claude",
  },
  {
    key: "cursorAgent",
    label: "Cursor Agent",
    versions: ".local/share/cursor-agent/versions",
    link: ".local/bin/cursor-agent",
  },
];

const ownerOf = (agent: Agent): OwnerRef => ({
  driver: ID,
  key: OwnerKey.make(agent.key),
  label: agent.label,
});

export const agentKeys: ReadonlySet<string> = new Set([...agents.map((one) => one.key), "codex"]);

const claim = (path: AbsolutePath, owner: OwnerRef, facet: string): Claim => ({
  path,
  owner,
  strength: "Exact",
  evidence: [{ _tag: "Name", name: owner.label, source: "the agent's install layout" }],
  facet,
  boundary: null,
});

// The versions to let go of: older than the active one and the KEEP_PREVIOUS
// before it; none when the active one is unknown.
export const agentOldVersions = (
  paths: ReadonlyArray<AbsolutePath>,
  active: AbsolutePath | null,
): ReadonlyArray<AbsolutePath> => {
  if (active === null || !paths.includes(active)) return [];
  const all = paths.map((path) => ({ group: "", version: path.split("/").at(-1) ?? "", path }));
  const activeVersion = all.find((one) => one.path === active)?.version ?? "";
  const older = all.filter((one) => compareVersions(one.version, activeVersion) < 0);
  return oldVersions(older, KEEP_PREVIOUS).map((one) => one.path);
};

const agentClaims = (agent: Agent, home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const root = AbsolutePath.make(join(home, agent.versions));
    if (!(yield* host.exists(root))) return [];
    const paths = (yield* host.list(root)).map((name) => AbsolutePath.make(join(root, name)));
    const active = yield* linkTarget(AbsolutePath.make(join(home, agent.link)));
    const old = new Set(agentOldVersions(paths, active));
    const owner = ownerOf(agent);
    return [
      claim(root, owner, "Versions"),
      ...paths.map((path) => claim(path, owner, old.has(path) ? "old" : "kept")),
    ];
  });

const extraClaims = (home: AbsolutePath) =>
  Effect.gen(function* () {
    const host = yield* Host;
    const transcripts = AbsolutePath.make(join(home, ".claude/projects"));
    const runtimes = AbsolutePath.make(join(home, ".cache/codex-runtimes"));
    const codex: OwnerRef = { driver: ID, key: OwnerKey.make("codex"), label: "Codex" };
    const claude = ownerOf(agents[0] as Agent);
    return [
      ...((yield* host.exists(transcripts)) ? [claim(transcripts, claude, "Transcripts")] : []),
      ...((yield* host.exists(runtimes)) ? [claim(runtimes, codex, "Runtimes")] : []),
    ];
  });

export const agentsClaims = (context: SurveyContext) =>
  Effect.gen(function* () {
    const found = yield* Effect.forEach(agents, (agent) => agentClaims(agent, context.home));
    return [...found.flat(), ...(yield* extraClaims(context.home))];
  });

// The version the CLI's link names now, for verify.
export const activeVersionOf = (key: string, home: AbsolutePath) => {
  const agent = agents.find((one) => one.key === key);
  return agent === undefined
    ? Effect.succeed(null)
    : linkTarget(AbsolutePath.make(join(home, agent.link)));
};

export const proposeAgent = (one: Held, active: AbsolutePath | null, now: EpochSeconds) => {
  const owner = one.claim.owner;
  if (one.claim.facet === "Transcripts") {
    return notice({
      owner,
      target: one.claim.path,
      hint: "Claude Code's session transcripts: set cleanupPeriodDays in ~/.claude/settings.json to keep fewer days.",
      open: one.claim.path,
    });
  }
  if (one.claim.facet !== "old") return null;
  const version = one.claim.path.split("/").at(-1) ?? "";
  const facts: typeof OldVersionFacts.Encoded = { version, active };
  return trashProposal([one.claim.path], {
    owner,
    kind: TrashOldVersion,
    frees: freesOf([one.own]),
    risk: "Low",
    regenerates: "Redownloaded",
    guards: [
      { _tag: "NoOpenHandles", paths: [one.claim.path] },
      { _tag: "NotModifiedSince", paths: [one.claim.path], since: now },
    ],
    facts,
    why: `${owner.label} ${version}: an older version than the one in use and the one before it.`,
  });
};
