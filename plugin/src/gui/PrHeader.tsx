// The click is the owner's consent to exactly what is shown: the server part refuses if the plan
// changed meanwhile, and this shows the new plan instead. Asks again once a minute, only while on
// screen: a cached timeline's header (`active` false) asks nothing.
import { createKeyed, usePlugin } from "@opencode/plugin/gui";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { type CleanResult, CleanResultSchema, MacCleanup, type PrPreview } from "../rpc.ts";
import { Button } from "./ui/host.tsx";
import type { Definition } from "./definition.ts";
import { untilDone } from "./jobs.ts";
import { createInView, pageShown } from "./visibility.ts";
import { messageOf } from "./words.ts";

const POLL_MS = 60_000;

const WHAT: Readonly<Record<string, string>> = {
  RemoveWorktree: "worktree",
  DeleteLocalBranch: "local branch",
  DeleteRemoteBranch: "remote branch",
};

export const removes = (preview: PrPreview) =>
  preview.steps.map((step) => WHAT[step.kind] ?? step.kind).join(", ");

const failures = (result: CleanResult) =>
  result.steps
    .filter((step) => step.state !== "Done")
    .map((step) => `${step.description}: ${step.reason ?? step.state}`)
    .join("\n");

type Ctx = ReturnType<typeof usePlugin<Definition>>;

const toastOf = (ctx: Ctx) => (description: string, variant?: "error") =>
  ctx.toast.show({ title: "Mac cleanup", description, ...(variant ? { variant } : {}) });

// What a finished clean tells the owner; a changed plan is shown again.
const settle = (ctx: Ctx, result: CleanResult, setPreview: (next: PrPreview | null) => void) => {
  const toast = toastOf(ctx);
  if (result.outcome === "Changed") {
    setPreview(result.preview);
    toast("The plan changed since it was shown; nothing was removed. Check it again.");
    return;
  }
  setPreview(null);
  if (result.outcome === "Cleaned") toast("Cleaned up after the merged pull request.");
  else toast(`Not everything was cleaned up:\n${failures(result)}`, "error");
};

interface CleanInput {
  readonly sessionID: string;
  readonly shown: PrPreview;
  readonly setPreview: (next: PrPreview | null) => void;
  readonly setBusy: (busy: boolean) => void;
  readonly setConfirming: (confirming: boolean) => void;
}

// Cleans exactly what was shown, as a job of the server part: the request
// never waits for git and gh, and a failure keeps its reason, with Retry.
const cleanShown = async (ctx: Ctx, input: CleanInput): Promise<void> => {
  const rpc = ctx.client.rpc(MacCleanup);
  input.setBusy(true);
  input.setConfirming(false);
  try {
    const result = await untilDone(
      rpc,
      rpc.cleanSession({ sessionID: input.sessionID, fingerprint: input.shown.fingerprint }),
      CleanResultSchema,
    );
    settle(ctx, result, input.setPreview);
  } catch (error) {
    ctx.toast.show({
      title: "Mac cleanup did not clean up",
      description: messageOf(error),
      variant: "error",
      actions: [{ label: "Retry", run: () => void cleanShown(ctx, input) }],
    });
  } finally {
    input.setBusy(false);
  }
};

export const PrClean = (props: {
  sessionID: string;
  compact: boolean;
  block?: boolean;
  active?: boolean;
}) => {
  const ctx = usePlugin<Definition>();
  const rpc = ctx.client.rpc(MacCleanup);
  // undefined until the first answer; null when there is nothing to clean.
  const [preview, setPreview] = createSignal<PrPreview | null>();
  const [confirming, setConfirming] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  let asked: string | null = null;

  // One run per session on screen; an answer that arrives after it ended is
  // dropped.
  const watch = (sessionID: string) => {
    let live = true;
    if (asked !== sessionID) setPreview(undefined);
    asked = sessionID;
    const ask = async () => {
      if (busy()) return;
      const next = await rpc.prStatus({ sessionID }).catch(() => null);
      if (live) setPreview(next);
    };
    void ask();
    const timer = setInterval(() => void ask(), POLL_MS);
    onCleanup(() => {
      live = false;
      clearInterval(timer);
    });
  };
  // Asks only while it is on screen in a shown window.
  createKeyed(() => (props.active === false || !pageShown() ? null : props.sessionID), watch);

  const clean = (shown: PrPreview) =>
    cleanShown(ctx, { sessionID: props.sessionID, shown, setPreview, setBusy, setConfirming });

  return (
    <Show when={preview()}>
      {(shown) => (
        <div class={props.block === true ? "mc-stack mc-start" : "mc-line"}>
          <Show when={!props.compact}>
            <span class="mc-meta">
              PR #{shown().pr.number} merged · removes {removes(shown())}
            </span>
          </Show>
          <Show when={props.block === true}>
            <ul>
              <For each={shown().steps}>{(step) => <li>{step.description}</li>}</For>
            </ul>
          </Show>
          <Show
            when={confirming()}
            fallback={
              <Button size="small" busy={busy()} onClick={() => setConfirming(true)}>
                Clean
              </Button>
            }
          >
            <span class="mc-meta">Remove these?</span>
            <Button size="small" variant="danger" onClick={() => void clean(shown())}>
              Remove
            </Button>
            <Button size="small" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </Show>
        </div>
      )}
    </Show>
  );
};

// The cleanup as a block in the conversation: asks only while the block is on
// screen, since a cached timeline keeps it mounted while hidden.
export const PrBlock = (props: { sessionID: string }) => {
  const view = createInView();
  return (
    <div ref={view.observe}>
      <PrClean sessionID={props.sessionID} compact={false} block={true} active={view.visible()} />
    </div>
  );
};
