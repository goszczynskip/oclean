// Paths gone since verify are skipped, not failed. An uninstall boots out the app's LaunchAgents and
// runs a cask's own `brew uninstall --cask --zap` first, and trashes the bundle through Finder when
// Finder must ask for the password (App Store apps, bundles the owner may not change). A reset runs
// `defaults delete` first, so cfprefsd does not write the preferences back.
import { Effect } from "effect";
import type { AbsolutePath } from "../../../domain/primitives.ts";
import type { ActionProposal } from "../../action.ts";
import { DriverError } from "../../driver.ts";
import { disposeOf } from "../../effects.ts";
import { Host } from "../../host.ts";
import { ID } from "./claims.ts";
import { AppFacts, ResetApp, Uninstall, UninstallFacts } from "./facts.ts";
import { factsOf } from "./verify.ts";

const failed = (cause: { readonly message: string }) =>
  new DriverError({ driver: ID, message: cause.message });

// What is there goes to the Trash, or is deleted when it comes back by itself (an app's caches:
// disposal.ts); what is gone already is fine.
const trashExisting = (
  action: ActionProposal,
  paths: ReadonlyArray<AbsolutePath> = action.targets,
) => disposeOf(ID, action, paths).pipe(Effect.mapError(failed));

// The path goes in as an argument, not inside the script's text.
const finderTrash = (bundle: AbsolutePath) =>
  Effect.gen(function* () {
    const script = 'tell application "Finder" to delete (POSIX file (item 1 of argv) as alias)';
    yield* (yield* Host)
      .run(["osascript", "-e", "on run argv", "-e", script, "-e", "end run", bundle])
      .pipe(Effect.mapError(failed));
  });

// An agent not loaded is fine: bootout fails, nothing is lost.
const bootOut = (labels: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (labels.length === 0) return;
    const host = yield* Host;
    const uid = (yield* host.run(["id", "-u"]).pipe(Effect.mapError(failed))).trim();
    yield* Effect.forEach(labels, (label) =>
      host.run(["launchctl", "bootout", `gui/${uid}/${label}`]).pipe(Effect.ignore),
    );
  });

const uninstall = (action: ActionProposal) =>
  Effect.gen(function* () {
    const facts = yield* factsOf(UninstallFacts, action);
    const host = yield* Host;
    yield* bootOut(facts.launchAgents);
    if (facts.via === "Homebrew" && facts.cask !== null) {
      yield* host
        .run(["brew", "uninstall", "--cask", "--zap", facts.cask])
        .pipe(Effect.mapError(failed));
    }
    if (facts.via === "Finder" && (yield* host.exists(facts.path))) yield* finderTrash(facts.path);
    return yield* trashExisting(action);
  });

const reset = (action: ActionProposal) =>
  Effect.gen(function* () {
    const facts = yield* factsOf(AppFacts, action);
    yield* (yield* Host).run(["defaults", "delete", facts.bundleId]).pipe(Effect.ignore);
    return yield* trashExisting(action);
  });

export const executeAction = (action: ActionProposal) => {
  if (action.effect._tag !== "Trash") {
    return Effect.fail(new DriverError({ driver: ID, message: "a notice has nothing to run" }));
  }
  if (action.kind === Uninstall) return uninstall(action);
  if (action.kind === ResetApp) return reset(action);
  return trashExisting(action, action.effect.paths);
};
