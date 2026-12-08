// A hold is kept in the database at once, not in the draft: it needs no Save.
import { createSignal } from "solid-js";
import type { Context } from "@opencode/plugin/gui";
import { AppsAnswer, type AppView, type Candidate, DiscoverAnswer, MacCleanup } from "../rpc.ts";
import { untilDone } from "./jobs.ts";
import { messageOf } from "./words.ts";

export const rpcOf = (client: Context["client"]) => client.rpc(MacCleanup);
export type Rpc = ReturnType<typeof rpcOf>;

const without = (items: ReadonlySet<string>, item: string) =>
  new Set([...items].filter((entry) => entry !== item));

// Holds on apps, one request per app at a time: a row is busy until the CLI
// answered and the apps were measured again, so quick clicks do not race.
const createHolds = (rpc: Rpc, reload: () => Promise<void>) => {
  const [pending, setPending] = createSignal<ReadonlySet<string>>(new Set());
  const [holdError, setHoldError] = createSignal<string | null>(null);
  const track = async (bundleId: string, request: () => Promise<unknown>) => {
    if (pending().has(bundleId)) return;
    setPending(new Set([...pending(), bundleId]));
    setHoldError(null);
    try {
      await request();
      await reload();
    } catch (error) {
      setHoldError(messageOf(error));
    } finally {
      setPending(without(pending(), bundleId));
    }
  };
  return {
    holding: (bundleId: string) => pending().has(bundleId),
    holdError,
    // Keeps the app for good, from the GUI.
    keepApp: (app: AppView) =>
      track(app.bundleId, () =>
        rpc.keepApp({ bundleId: app.bundleId, label: app.name, path: app.path, forever: true }),
      ),
    releaseApp: (bundleId: string) => track(bundleId, () => rpc.releaseApp({ bundleId })),
  };
};

// Where listing the folders or the apps is: not asked for yet, going, or
// failed with why. Listing walks the home folder or measures every app, so
// it runs only when the owner asks.
export type Listing =
  | { readonly _tag: "Unknown" }
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Failed"; readonly message: string }
  | { readonly _tag: "Ready" };

const listing = <A>(load: () => Promise<A>, set: (value: A) => void) => {
  const [state, setState] = createSignal<Listing>({ _tag: "Unknown" });
  const run = async () => {
    if (state()._tag === "Loading") return;
    setState({ _tag: "Loading" });
    try {
      set(await load());
      setState({ _tag: "Ready" });
    } catch (error) {
      setState({ _tag: "Failed", message: messageOf(error) });
    }
  };
  return { state, setState, run };
};

export const createLists = (rpc: Rpc) => {
  const [candidates, setCandidates] = createSignal<ReadonlyArray<Candidate> | null>(null);
  const [apps, setApps] = createSignal<ReadonlyArray<AppView> | null>(null);
  const folders = listing(
    () => untilDone(rpc, rpc.discover({ refresh: true }), DiscoverAnswer),
    (out) => setCandidates(out.candidates),
  );
  const installed = listing(
    () => untilDone(rpc, rpc.apps({ refresh: true }), AppsAnswer),
    (out) => setApps(out.apps),
  );
  // What the server part remembers, at once and without running anything.
  const loadRemembered = async () => {
    const known = await rpc.remembered({});
    if (known.candidates !== null) {
      setCandidates(known.candidates);
      folders.setState({ _tag: "Ready" });
    }
    if (known.apps !== null) {
      setApps(known.apps);
      installed.setState({ _tag: "Ready" });
    }
  };
  // After a hold changed: the listed apps no longer say how each is kept.
  // Sizes are remembered per app version, so this is quick.
  const reloadApps = async () => {
    if (apps() !== null) await installed.run();
  };
  return {
    candidates,
    apps,
    folders: folders.state,
    installed: installed.state,
    loadRemembered,
    loadCandidates: folders.run,
    loadApps: installed.run,
    ...createHolds(rpc, reloadApps),
  };
};
