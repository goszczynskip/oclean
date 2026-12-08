// One request at a time, since the CLI lets one command change things at a time.
import { type Accessor, createEffect, createSignal, untrack } from "solid-js";
import { type Context, usePlugin } from "@opencode/plugin/gui";
import { type Decision, MacCleanup, RunView, type StepView } from "../rpc.ts";
import type { Definition } from "./definition.ts";
import { watchChanges } from "./changes.ts";
import { untilDone } from "./jobs.ts";
import { losesChanges, outcome, selectionOf, withDecision } from "./reviewModel.ts";
import { messageOf } from "./words.ts";
import { failureOf } from "./load.ts";
import { createLoad } from "./loadState.ts";

type Busy = "mark" | "continue";
const rpcOf = (client: Context["client"]) => client.rpc(MacCleanup);
type Rpc = ReturnType<typeof rpcOf>;

// Loads the run once the block is first on screen, and again whenever the CLI
// wrote its database while it is, or before it comes back on screen: the view
// follows decisions made anywhere (here, in another view, or by the session's
// agent). The window's one changes feed asks whether the database moved, and
// only while some block is on screen; a block off screen costs nothing.
// The run is a Load (load.ts): a read answered after the owner's decision showed never undoes it.
const createLoader = (
  client: Context["client"],
  visible: Accessor<boolean>,
  load: () => Promise<void>,
) => {
  // The database stamp the view was loaded at; undefined before any load,
  // null when loaded before the feed's first answer.
  const changes = watchChanges(client, visible);
  let loadedAt: number | null | undefined;
  const stale = (at: number | null) =>
    loadedAt === undefined || (at !== null && loadedAt !== null && at !== loadedAt);
  createEffect(() => {
    const at = changes.at();
    if (!visible()) return;
    if (loadedAt === null && at !== null) loadedAt = at;
    if (!stale(at)) return;
    loadedAt = at;
    void untrack(load);
  });
  return load;
};

// Recording one decision (or, with null, none) for the selected steps. A
// worktree that would lose changes is marked for removal only as such.
const marking = (run: string, steps: ReadonlyArray<StepView>, decision: Decision | null) => ({
  run,
  // Clearing concerns only the steps that have a decision.
  decisions: steps
    .filter((step) => decision !== null || step.decision !== null)
    .map((step) => ({ step: step.ref, decision })),
  discardChanges: decision === "Trash" && steps.some((step) => losesChanges(step)),
  hold: true,
});

// Recording a decision shows on the rows at once; the CLI's answer then
// replaces the run, or a failure loads it again. Nothing to record (clearing
// steps without a decision) only drops the selection.
const createMark = (deps: {
  rpc: Rpc;
  view: () => RunView | null | undefined;
  chosen: (current: RunView) => ReadonlyArray<StepView>;
  busy: () => Busy | null;
  setBusy: (busy: Busy | null) => void;
  setFailure: (failure: string | null) => void;
  // Replaces the run and drops the selection; setViewSignal keeps it.
  setView: (view: RunView | null) => void;
  setViewSignal: (view: RunView | null) => void;
  clearSelection: () => void;
  load: () => Promise<void>;
  onChange: (() => void) | undefined;
}) => {
  return async (decision: Decision | null) => {
    const current = deps.view();
    if (current === null || current === undefined || deps.busy() !== null) return;
    const request = marking(current.ref, deps.chosen(current), decision);
    if (request.decisions.length === 0) {
      deps.clearSelection();
      return;
    }
    deps.setView(
      withDecision(current, new Set(request.decisions.map((entry) => entry.step)), decision),
    );
    deps.setBusy("mark");
    deps.setFailure(null);
    try {
      deps.setViewSignal(await untilDone(deps.rpc, deps.rpc.decide(request), RunView));
    } catch (error) {
      deps.setFailure(messageOf(error));
      await deps.load();
    } finally {
      deps.setBusy(null);
      deps.onChange?.();
    }
  };
};

// `run`: a run ref, or null for the newest; `visible`: the block is on screen,
// and it follows changes only then.
interface ReviewOf {
  readonly run: string | null;
  readonly visible: Accessor<boolean>;
  readonly onChange?: (() => void) | undefined;
}

export const createReview = ({ run, visible, onChange }: ReviewOf) => {
  const ctx = usePlugin<Definition>();
  const rpc = rpcOf(ctx.client);
  // Known null: there are no runs yet.
  const read = createLoad(() => rpc.run({ run }), "the run");
  const view = read.known;
  const setViewSignal = read.put;
  // Why the owner's last action failed.
  const [acted, setFailure] = createSignal<string | null>(null);
  const failure = () => acted() ?? failureOf(read.load());
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = createSignal<Busy | null>(null);
  // What the last decision did, in a sentence.
  const [result, setResult] = createSignal<string | null>(null);

  // A run as the CLI left it clears the selection.
  const setView = (next: RunView | null) => {
    setViewSignal(next);
    setSelected(new Set<string>());
  };

  const load = createLoader(ctx.client, visible, read.refresh);

  const select = (refs: ReadonlyArray<string>, on: boolean) => {
    const next = new Set(selected());
    for (const ref of refs) {
      if (on) next.add(ref);
      else next.delete(ref);
    }
    setSelected(next);
  };

  const chosen = (current: RunView) => selectionOf(current, selected()).steps;

  const act = async (what: Busy, request: (current: RunView) => Promise<RunView | null>) => {
    const current = view();
    if (current === null || current === undefined || busy() !== null) return;
    setBusy(what);
    setFailure(null);
    setResult(null);
    try {
      const after = await request(current);
      setView(after);
      const told = outcome(current, after);
      setResult(told === "" ? null : told);
      if (told !== "")
        ctx.toast.show({ title: "Mac cleanup", description: told, variant: "success" });
    } catch (error) {
      setFailure(messageOf(error));
      await load();
    } finally {
      setBusy(null);
      onChange?.();
    }
  };

  const mark = createMark({
    rpc,
    view,
    chosen,
    busy,
    setBusy,
    setFailure,
    setView,
    setViewSignal,
    clearSelection: () => setSelected(new Set<string>()),
    load,
    onChange,
  });

  return {
    load: read.load,
    view,
    failure,
    result,
    selected,
    select,
    busy,
    mark,
    continueRun: () =>
      act("continue", (current) =>
        untilDone(
          rpc,
          rpc.decide({ run: current.ref, decisions: [], discardChanges: false, hold: false }),
          RunView,
        ),
      ),
  };
};

export type Review = ReturnType<typeof createReview>;
