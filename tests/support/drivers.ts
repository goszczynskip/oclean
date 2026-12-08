// A driver for tests: it claims the folders it is given (one owner each) and
// proposes moving each one's own bytes to the Trash, with the guards and the
// consent the test asks for. Verify and execute are the shared ones, so a
// test sees the engine's checks and the Host's Trash.
import { Effect, Schema } from "effect";
import { AbsolutePath } from "../../src/domain/primitives.ts";
import { actionId, type ActionProposal, type Consent } from "../../src/engine/action.ts";
import type { Claim, Strength } from "../../src/engine/claim.ts";
import type { Driver, FactsSchema, OwnedView } from "../../src/engine/driver.ts";
import type { Category } from "../../src/engine/drivers/manifest.ts";
import { executeEffect, verifyWith } from "../../src/engine/effects.ts";
import type { Guard } from "../../src/engine/guard.ts";
import { ActionKind, DriverId, OwnerKey } from "../../src/engine/ids.ts";

export interface FakeFolder {
  readonly path: string;
  readonly key: string;
  readonly label?: string;
  readonly strength?: Strength;
}

export interface FakeDriverOptions {
  readonly category?: Category;
  readonly kind?: string;
  readonly consent?: Consent;
  readonly guards?: ReadonlyArray<Guard>;
  // Also a Deeper action per folder ("Remove"), replacing the Default one.
  readonly deeper?: boolean;
  // Also a report-only notice per folder, which runs nothing.
  readonly notice?: boolean;
  // More facts its actions were planned on than its label (a worktree's say
  // whether it had uncommitted changes).
  readonly facts?: Record<string, unknown>;
}

const noticeOf = (base: ActionProposal): ActionProposal => {
  const kind = ActionKind.make("Notice");
  return {
    ...base,
    id: actionId(base.owner, kind, base.targets[0]),
    kind,
    effect: { _tag: "ReportOnly", hint: "look at it", open: null },
    why: `${base.owner.label}: worth a look.`,
  };
};

const deeperOf = (base: ActionProposal): ActionProposal => {
  const kind = ActionKind.make("Remove");
  return {
    ...base,
    id: actionId(base.owner, kind, base.targets[0]),
    kind,
    risk: "High",
    regenerates: "Lost",
    mode: "Deeper",
    alternativeOf: base.id,
    why: `${base.owner.label}: removed with what it keeps.`,
  };
};

export const fakeDriver = (
  id: string,
  folders: ReadonlyArray<FakeFolder>,
  options: FakeDriverOptions = {},
): Driver => {
  const driver = DriverId.make(id);
  const kind = ActionKind.make(options.kind ?? "ClearCache");
  const claims = folders.map((folder): Claim => ({
    path: AbsolutePath.make(folder.path),
    owner: { driver, key: OwnerKey.make(folder.key), label: folder.label ?? folder.key },
    strength: folder.strength ?? "Exact",
    evidence: [{ _tag: "Name", name: folder.key, source: "test" }],
    facet: "Cache",
    boundary: null,
  }));
  const baseOf = (
    view: OwnedView,
    { claim, own }: OwnedView["claims"][number],
  ): ActionProposal => ({
    id: actionId(view.owner, kind, claim.path),
    owner: view.owner,
    kind,
    targets: [claim.path],
    effect: { _tag: "Trash", paths: [claim.path] },
    risk: "Low",
    regenerates: "Rebuilt",
    frees: { _tag: "Known", bytes: own.bytes as never },
    facts: { label: view.owner.label, ...options.facts },
    guards: [{ _tag: "NotProtected", paths: [claim.path] }, ...(options.guards ?? [])],
    consent: options.consent ?? "Required",
    why: `${view.owner.label}: rebuilt when needed.`,
  });
  const propose = (view: OwnedView) =>
    Effect.succeed(
      view.claims.flatMap((held) => {
        const base = baseOf(view, held);
        return [
          base,
          ...(options.deeper === true ? [deeperOf(base)] : []),
          ...(options.notice === true ? [noticeOf(base)] : []),
        ];
      }),
    );
  return {
    id: driver,
    label: id,
    category: options.category ?? "DevTools",
    platforms: ["darwin", "linux"],
    actions: new Map<ActionKind, FactsSchema>([
      [kind, Schema.Struct({ label: Schema.String })],
      [ActionKind.make("Remove"), Schema.Struct({ label: Schema.String })],
      [ActionKind.make("Notice"), Schema.Struct({ label: Schema.String })],
    ]),
    availability: Effect.succeed({ _tag: "Available", version: "test" }),
    discover: () => Effect.succeed(claims),
    propose,
    verify: (action, context) => verifyWith(action, context, Effect.succeed(null)),
    execute: (action) => executeEffect(driver, action),
  };
};
