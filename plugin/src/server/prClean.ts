// The CLI cleans up only if the plan still has the preview's fingerprint: the owner's click (or
// answer to the agent) is the consent for that plan. The CLI removes the worktree with git after
// checking it; Desktop is only told to refresh its worktree list, so there is one removal, the
// checked one. Then the session moves to the main repository.
import { Effect } from "effect";
import { MergedPrJson, PrCleanedJson } from "../../../src/contract/pr.ts";
import { type CliFailed, decodeCli } from "../cli.ts";
import type { CleanResult } from "../rpc.ts";
import type { OpenCodeFailed } from "./opencode.ts";

export interface SessionPlace {
  readonly directory: string;
  readonly projectID: string;
}

type Failed = CliFailed | OpenCodeFailed;

// What cleaning needs from the CLI and from OpenCode.
export interface PrPorts {
  // Runs the CLI with --json and returns what it printed, parsed.
  readonly cli: (args: ReadonlyArray<string>) => Effect.Effect<unknown, Failed>;
  readonly session: (sessionID: string) => Effect.Effect<SessionPlace, Failed>;
  readonly refreshWorktrees: (projectID: string) => Effect.Effect<void, Failed>;
  readonly moveSession: (sessionID: string, directory: string) => Effect.Effect<void, Failed>;
}

// The directory's merged pull request and what cleaning would do; null when
// it is not a worktree whose pull request was merged.
export const previewIn = (ports: PrPorts, directory: string) =>
  ports.cli(["pr", directory]).pipe(Effect.flatMap(decodeCli(MergedPrJson)));

export const prStatus = (ports: PrPorts, sessionID: string) =>
  ports.session(sessionID).pipe(Effect.flatMap((place) => previewIn(ports, place.directory)));

// After the worktree is gone: Desktop's list follows git, and the session
// moves to the main repository.
const leaveWorktree = (ports: PrPorts, sessionID: string, place: SessionPlace, to: string) =>
  ports
    .refreshWorktrees(place.projectID)
    .pipe(Effect.andThen(ports.moveSession(sessionID, to)), Effect.as(to));

const removedWorktree = (cleaned: PrCleanedJson) =>
  cleaned.steps.some((step) => step.kind === "RemoveWorktree" && step.state === "Done");

export const cleanSession = (ports: PrPorts, sessionID: string, fingerprint: string) =>
  Effect.gen(function* () {
    const place = yield* ports.session(sessionID);
    const cleaned = yield* ports
      .cli(["pr", place.directory, "--clean", fingerprint])
      .pipe(Effect.flatMap(decodeCli(PrCleanedJson)));
    const mainRepo = cleaned.preview?.mainRepo;
    const movedTo =
      removedWorktree(cleaned) && mainRepo !== undefined
        ? yield* leaveWorktree(ports, sessionID, place, mainRepo)
        : null;
    const outcome =
      cleaned.outcome === "Cleaned" && movedTo === null ? "Incomplete" : cleaned.outcome;
    return { ...cleaned, outcome, movedTo } satisfies CleanResult;
  });
