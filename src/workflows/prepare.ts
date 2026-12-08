// Prepares apps for the steps that wait on them: each as its profile says
// (engine/drivers/appFootprint/profiles.ts), all at once, one wait, with what happened to each.
// Nothing here closes an app but through its profile. Laws: tests/oracles/prepare.oracle.test.ts
import { basename, join } from "node:path";
import { Effect, Match } from "effect";
import type { AppOutcome } from "../domain/ask.ts";
import { type CloseWay, profileOf } from "../engine/drivers/appFootprint/profiles.ts";
import { AppControl, type QuitOutcome } from "../system/AppControl.ts";

export interface Prepared {
  readonly bundleId: string;
  readonly name: string;
  readonly closed: boolean;
  readonly outcome: AppOutcome;
  // What happened, and what the owner can do when it did not close.
  readonly message: string;
}

const nameOf = (bundleId: string, path: string | null) =>
  path === null ? bundleId : basename(path, ".app");

// What the outcome says to the owner, with what they can do.
const wordsOf = (name: string, outcome: QuitOutcome): string =>
  Match.valueTags(outcome, {
    Quit: () => `${name}: closed`,
    Asking: () =>
      `${name}: it is asking you something (save changes? confirm quitting?): answer it in ${name}, then Try again`,
    StillRunning: () =>
      `${name}: asked to quit, still running: it may be finishing; Try again in a moment, or quit it from its menu`,
    NotPermitted: () =>
      `${name}: macOS did not let the cleanup ask it to quit: allow the app the panel runs in (OpenCode) to control ${name} in System Settings › Privacy & Security › Automation, then Try again`,
    Refused: ({ message }) =>
      `${name}: not closed (${message}): quit it from its menu, then Try again`,
  });

const OUTCOMES: Record<QuitOutcome["_tag"], AppOutcome> = {
  Quit: "Closed",
  Asking: "Asking",
  StillRunning: "StillRunning",
  NotPermitted: "NotPermitted",
  Refused: "Refused",
};

// One way of closing it, as the profile names it.
const closeBy = (bundleId: string, path: string | null, way: CloseWay) =>
  Effect.gen(function* () {
    const control = yield* AppControl;
    if (way._tag === "Quit") return yield* control.quit(bundleId);
    if (path === null) {
      return { _tag: "Refused", message: "its bundle was not found" } satisfies QuitOutcome;
    }
    return yield* control.command(bundleId, [join(path, way.inBundle), ...way.args]);
  });

// Each way of the profile in turn, until one closes it; the last one's outcome otherwise. An app
// asking the owner something is not asked another way.
const prepareOne = (bundleId: string) =>
  Effect.gen(function* () {
    const control = yield* AppControl;
    const path = yield* control.bundlePath(bundleId);
    const profile = profileOf([bundleId]);
    let outcome: QuitOutcome = { _tag: "Refused", message: "its profile names no way to close it" };
    for (const way of profile.close) {
      outcome = yield* closeBy(bundleId, path, way);
      if (outcome._tag === "Quit" || outcome._tag === "Asking") break;
    }
    const name = nameOf(bundleId, path);
    const said = wordsOf(name, outcome);
    const closing =
      outcome._tag === "Quit" && profile.closing !== null ? `; ${profile.closing}` : "";
    return {
      bundleId,
      name,
      closed: outcome._tag === "Quit",
      outcome: OUTCOMES[outcome._tag],
      message: `${said}${closing}`,
    } satisfies Prepared;
  });

// Every app at once; each one's outcome, in the order given.
export const prepareApps = (bundleIds: ReadonlyArray<string>) =>
  Effect.forEach([...new Set(bundleIds)], prepareOne, { concurrency: "unbounded" });
