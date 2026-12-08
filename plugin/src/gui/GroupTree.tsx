import { createSignal, For, Show } from "solid-js";
import type { StepView } from "../rpc.ts";
import { badges, decisionLabel, shortPath } from "./reviewModel.ts";
import type { Review as ReviewState } from "./reviewState.ts";
import { type Folder, groupSteps, type Node, startsOpen, tickOf } from "./stepTree.ts";
import { Checkbox } from "./ui/Checkbox.tsx";
import { Icon, Tooltip } from "./ui/host.tsx";
import { Row, Tree, TreeItem } from "./ui/Row.tsx";
import { ago, human, nowSeconds } from "./words.ts";

const idle = (step: StepView) =>
  step.lastActivity === null
    ? ""
    : `idle ${ago(step.lastActivity, nowSeconds()).replace(" ago", "")} · `;

const Warning = (props: { step: StepView }) => (
  <Show when={badges(props.step).length > 0}>
    <Tooltip value={badges(props.step).join(", ")}>
      <span class="mc-mark" aria-label={badges(props.step).join(", ")}>
        <Icon name="circle-exclamation" size="small" />
      </span>
    </Tooltip>
  </Show>
);

const Decision = (props: { step: StepView }) => (
  <Show when={decisionLabel(props.step)}>
    {(label) => (
      <span class="mc-small mc-strong" classList={{ "mc-danger": props.step.decision === "Trash" }}>
        {`→ ${label()}`}
      </span>
    )}
  </Show>
);

const StepRow = (props: { review: ReviewState; step: StepView }) => (
  <TreeItem>
    <Row
      tone={props.review.busy() === "continue" ? "pending" : undefined}
      check={
        <Checkbox
          tick={props.review.selected().has(props.step.ref) ? "all" : "none"}
          label={`Select ${props.step.subject}`}
          onChange={(on) => props.review.select([props.step.ref], on)}
        />
      }
      title={
        <span class="mc-mono mc-label" title={props.step.subject}>
          {shortPath(props.step.subject)}
        </span>
      }
      marks={<Warning step={props.step} />}
      control={
        <>
          <span class="mc-meta mc-num">
            {idle(props.step)}
            {human(props.step.frees)}
          </span>
          <Decision step={props.step} />
        </>
      }
    />
  </TreeItem>
);

const FolderView = (props: { review: ReviewState; folder: Folder<StepView> }) => {
  const [open, setOpen] = createSignal(startsOpen(props.folder));
  const toggle = () => setOpen(!open());
  return (
    <TreeItem>
      <Row
        chevron={{ open: open(), label: `Show ${props.folder.path}`, onToggle: toggle }}
        check={
          <Checkbox
            tick={tickOf(props.folder.refs, props.review.selected())}
            label={`Select everything in ${props.folder.path}`}
            onChange={(on) => props.review.select(props.folder.refs, on)}
          />
        }
        title={
          <span class="mc-mono mc-label mc-strong" title={props.folder.path}>
            {shortPath(props.folder.path)}
          </span>
        }
        onTitle={toggle}
        control={
          <span class="mc-meta mc-num">
            {props.folder.count} · {human(props.folder.bytes)}
          </span>
        }
      />
      <Show when={open()}>
        <Tree>
          <Nodes review={props.review} nodes={props.folder.children} />
        </Tree>
      </Show>
    </TreeItem>
  );
};

const Nodes = (props: { review: ReviewState; nodes: ReadonlyArray<Node<StepView>> }) => (
  <For each={props.nodes}>
    {(node) =>
      node._tag === "Step" ? (
        <StepRow review={props.review} step={node.step} />
      ) : (
        <FolderView review={props.review} folder={node} />
      )
    }
  </For>
);

// Steps under a scan root of the run's config are grouped by the folders below it.
export const StepTree = (props: {
  review: ReviewState;
  steps: ReadonlyArray<StepView>;
  roots: ReadonlyArray<string>;
}) => <Nodes review={props.review} nodes={groupSteps(props.steps, props.roots)} />;
