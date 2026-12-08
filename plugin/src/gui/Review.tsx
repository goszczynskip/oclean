// Nothing happens until Continue, which acts on the decided steps and leaves the rest waiting.
import { For, Show } from "solid-js";
import type { RunView } from "../rpc.ts";
import { Button, Menu, Tooltip } from "./ui/host.tsx";
import { PlaceholderRows, Spinner } from "./ui/Placeholder.tsx";
import { StepTree } from "./GroupTree.tsx";
import { ConfigBanner } from "./ConfigBanner.tsx";
import { createReview, type Review as ReviewState } from "./reviewState.ts";
import { createInView } from "./visibility.ts";
import {
  continueLabel,
  decidedLine,
  failedSteps,
  type Group,
  outcomeLines,
  type Selection,
  selectionOf,
  shortPath,
  showsConfigDiff,
  supersededLine,
  waitingGroups,
} from "./reviewModel.ts";
import { cleanupName, human, nowSeconds, runState } from "./words.ts";
import { Card } from "./ui/Bits.tsx";
import { Checkbox } from "./ui/Checkbox.tsx";
import { Row, Tree, TreeItem } from "./ui/Row.tsx";
import { tickOf } from "./stepTree.ts";

const GroupView = (props: { review: ReviewState; group: Group; roots: ReadonlyArray<string> }) => {
  const refs = () => props.group.steps.map((step) => step.ref);
  return (
    <Tree roots label={props.group.title}>
      <TreeItem>
        <Row
          check={
            <Checkbox
              tick={tickOf(refs(), props.review.selected())}
              label={`Select every step of ${props.group.title}`}
              onChange={(on) => props.review.select(refs(), on)}
            />
          }
          title={<span class="mc-label mc-strong">{props.group.title}</span>}
          control={
            <span class="mc-meta mc-num">
              {props.group.steps.length} · {human(props.group.frees)}
            </span>
          }
        />
        <Tree>
          <StepTree review={props.review} steps={props.group.steps} roots={props.roots} />
        </Tree>
      </TreeItem>
    </Tree>
  );
};

const MarkButtons = (props: { review: ReviewState; selection: Selection }) => {
  const off = () => props.selection.steps.length === 0 || props.review.busy() !== null;
  const worktreesOnly = () =>
    props.selection.steps.length > 0 &&
    props.selection.steps.every((step) => step.kind === "RemoveWorktree");
  return (
    <>
      <Button
        size="small"
        variant={props.selection.losing > 0 ? "danger" : "neutral"}
        disabled={off()}
        onClick={() => void props.review.mark("Trash")}
      >
        {worktreesOnly() ? "Remove" : "Trash"}
        {props.selection.losing > 0 ? ", lose changes" : ""}
      </Button>
      <Menu
        label="Keep…"
        trigger="button"
        disabled={off()}
        items={[
          { label: "Keep for 30 days", onSelect: () => void props.review.mark("Keep30") },
          { label: "Keep for 90 days", onSelect: () => void props.review.mark("Keep90") },
          { label: "Keep for good", onSelect: () => void props.review.mark("KeepForever") },
        ]}
      />
      <Tooltip value="Out of this run; the next run proposes it again.">
        <Button size="small" disabled={off()} onClick={() => void props.review.mark("Later")}>
          Later
        </Button>
      </Tooltip>
      <Button
        size="small"
        variant="ghost"
        disabled={off()}
        onClick={() => void props.review.mark(null)}
      >
        Clear
      </Button>
    </>
  );
};

const ActionBar = (props: { review: ReviewState; view: RunView }) => {
  const selection = () => selectionOf(props.view, props.review.selected());
  const label = () => continueLabel(props.view);
  return (
    <Card sticky>
      <div class="mc-actions">
        <span class="mc-meta mc-grow">
          <Show
            when={selection().steps.length > 0}
            fallback="Select steps, then mark what to do with them."
          >
            {selection().steps.length} selected · {human(selection().frees)}
          </Show>
        </span>
        <MarkButtons review={props.review} selection={selection()} />
      </div>
      <div class="mc-actions">
        <span class="mc-meta mc-grow">
          Marking records your decision. Continue acts on the decided steps; the rest keeps waiting.
        </span>
        <Button
          size="small"
          variant="contrast"
          busy={props.review.busy() === "continue"}
          disabled={label() === "" || props.review.busy() !== null}
          onClick={() => void props.review.continueRun()}
        >
          {label() === "" ? "Continue" : label()}
        </Button>
      </div>
    </Card>
  );
};

const Heading = (props: { view: RunView }) => (
  <div class="mc-line mc-meta">
    <Show when={props.view.status === "Running"}>
      <Spinner />
    </Show>
    <span>
      {cleanupName(props.view.createdAt, nowSeconds())}: {runState(props.view.status)}.
    </span>
  </div>
);

const Body = (props: {
  review: ReviewState;
  view: RunView;
  onChange?: (() => void) | undefined;
}) => (
  <>
    <Heading view={props.view} />
    <Show when={showsConfigDiff(props.view)}>
      <ConfigBanner view={props.view} onStarted={props.onChange} />
    </Show>
    <For each={waitingGroups(props.view)}>
      {(group) => <GroupView review={props.review} group={group} roots={props.view.scanRoots} />}
    </For>
    <Show when={supersededLine(props.view)}>
      {(line) => <div class="mc-small mc-muted">{line()}</div>}
    </Show>
    <Show when={decidedLine(props.view)}>
      {(line) => <div class="mc-small mc-muted">Decided: {line()}</div>}
    </Show>
    <For each={failedSteps(props.view)}>
      {(step) => (
        <div class="mc-small mc-danger">
          {shortPath(step.subject)}: {step.error}
        </div>
      )}
    </For>
    <For each={outcomeLines(props.view)}>
      {(line) => <div class="mc-small mc-muted">{line}</div>}
    </For>
    <Show when={props.review.result()}>{(said) => <div class="mc-small">{said()}</div>}</Show>
    <Show when={waitingGroups(props.view).length > 0}>
      <ActionBar review={props.review} view={props.view} />
    </Show>
  </>
);

// `run` is a run ref, or null for the newest run. `onChange` runs after each
// decision, for views of the run's status to update.
export const Review = (props: { run: string | null; onChange?: () => void }) => {
  const onScreen = createInView();
  const review = createReview({
    run: props.run,
    visible: onScreen.visible,
    onChange: props.onChange,
  });
  return (
    <div class="mc-screen mc-loose" ref={onScreen.observe}>
      <Show when={review.failure()}>
        {(message) => <div class="mc-small mc-danger">{message()}</div>}
      </Show>
      <Show
        when={review.load()._tag === "Known"}
        fallback={
          <Show when={review.load()._tag !== "Failed"}>
            <PlaceholderRows count={4} label="Reading the run" />
          </Show>
        }
      >
        <Show
          when={review.view()}
          fallback={<div class="mc-small mc-muted">There are no runs yet.</div>}
        >
          {(view) => <Body review={review} view={view()} onChange={props.onChange} />}
        </Show>
      </Show>
    </div>
  );
};
