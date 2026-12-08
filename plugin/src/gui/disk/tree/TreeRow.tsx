// Nothing is read here.
import { For, type JSX, Match, Show, Switch } from "solid-js";
import { usePlugin } from "@opencode/plugin/gui";
import type { Definition } from "../../definition.ts";
import { AppIcon } from "../../ui/Bits.tsx";
import { FigureWord } from "../../ui/Figure.tsx";
import { human } from "../../words.ts";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Button, Icon } from "../../ui/host.tsx";
import { InfoTip } from "../../ui/InfoTip.tsx";
import { Row, RowWhy, Tree, TreeItem } from "../../ui/Row.tsx";
import { DepthSegment, WorktreeSegment } from "./Depth.tsx";
import { nodeFigure } from "./figures.ts";
import { FigureView, RunFigureView, StepFigure } from "./Figure.tsx";
import { nodeRiskOf } from "./marks.ts";
import { BranchTitle, RiskIcon } from "./Marks.tsx";
import { canPutIn, coveredBy, mostOf, type Root, scopeWholeOf, setStop } from "./pick.ts";
import { runFigureOf, whyWords } from "./runFigures.ts";
import { nodeState, setWorktreeStop, toggleNode } from "./ticks.ts";
import { groupTip, keptTip } from "./tips.ts";
import { isOpen, type TreeCtx } from "./treeCtx.ts";
import { type Group, isAppOwner, type Leaf, shownChildren, type TreeNode } from "./types.ts";

interface RowProps<N extends TreeNode> {
  readonly node: N;
  readonly root: Root;
  readonly ctx: TreeCtx;
}

const Right = (props: RowProps<TreeNode>) => {
  const step = () => (props.node._tag === "Leaf" ? props.ctx.run?.get(props.node.id) : undefined);
  return (
    <Switch fallback={<FigureView figure={nodeFigure(props.ctx.pick, props.root, props.node)} />}>
      <Match when={step()}>{(at) => <StepFigure step={at()} />}</Match>
      <Match when={props.ctx.run}>
        {(steps) => (
          <RunFigureView
            figure={runFigureOf(steps(), props.node)}
            could={mostOf(props.node).bytes}
            small
          />
        )}
      </Match>
    </Switch>
  );
};

// An owner that offers only its whole removal as a stop, or no stop at all,
// is put in by its segment or its rows, never by its checkbox alone.
const Check = (props: RowProps<TreeNode> & { disabled: boolean }) => {
  const tick = () => nodeState(props.ctx.pick, props.node, props.root);
  const idle = () => props.node === props.root && tick() === "none" && !canPutIn(props.root);
  return (
    <Checkbox
      tick={tick()}
      label={`Include ${props.node.label} in this cleanup`}
      disabled={props.ctx.frozen || props.ctx.locked || props.disabled || idle()}
      onChange={() => props.ctx.onPick(toggleNode(props.ctx.pick, props.node, props.root))}
    />
  );
};

const Title = (props: { node: TreeNode }) => (
  <Show
    when={props.node.branch}
    fallback={
      <span
        class="mc-label"
        classList={{ "mc-strong": props.node._tag === "Group" && props.node.role === "Owner" }}
      >
        {props.node.label}
      </span>
    }
  >
    {(branch) => (
      <BranchTitle
        label={props.node.label}
        branch={branch()}
        main={props.node._tag === "Group" && props.node.main}
        dirty={props.node._tag === "Group" ? props.node.dirty : 0}
      />
    )}
  </Show>
);

const LeafRow = (props: RowProps<Leaf>) => {
  const covered = () => coveredBy(props.ctx.pick, props.node) !== null;
  const step = () => props.ctx.run?.get(props.node.id);
  return (
    <TreeItem>
      <Row
        tone={step()?.phase === "Failed" ? "failed" : covered() ? "covered" : undefined}
        check={<Check {...props} disabled={covered()} />}
        title={<Title node={props.node} />}
        marks={
          <>
            <RiskIcon mark={nodeRiskOf(props.node)} />
            <InfoTip rows={props.node.tip} />
          </>
        }
        figure={<Right {...props} />}
      />
      <Show when={step()?.why}>{(text) => <RowWhy>{text()}</RowWhy>}</Show>
    </TreeItem>
  );
};

// An owner's depth, or a worktree's own choice.
const Control = (props: RowProps<Group> & { disabled: boolean }) => (
  <Switch>
    <Match when={props.node === props.root}>
      <DepthSegment
        owner={props.node}
        pick={props.ctx.pick}
        disabled={props.disabled}
        onStop={(at) => props.ctx.onPick(setStop(props.ctx.pick, props.node, at))}
      />
    </Match>
    <Match when={props.node.role === "Worktree"}>
      <WorktreeSegment
        worktree={props.node}
        pick={props.ctx.pick}
        disabled={props.disabled}
        onStop={(at) => props.ctx.onPick(setWorktreeStop(props.ctx.pick, props.node, at))}
      />
    </Match>
  </Switch>
);

// Ignore keeps the owner (its driver's keep list); a kept owner its list names by its own entry
// can stop being kept here (one kept by a glob or a hold, in the settings or by releasing it).
const KeepButton = (props: RowProps<Group>) => (
  <Show when={!props.ctx.frozen}>
    <Switch>
      <Match when={props.node.kept?.listed === true && props.node === props.root}>
        <Button size="small" variant="ghost" onClick={() => props.ctx.onUnkeep(props.node)}>
          Stop keeping
        </Button>
      </Match>
      <Match when={props.node.ignoreKey !== null}>
        <Button size="small" variant="ghost" onClick={() => props.ctx.onIgnore(props.node)}>
          Ignore
        </Button>
      </Match>
    </Switch>
  </Show>
);

// A kept owner's lock, its tip saying why; any other group's "?".
const GroupMarks = (props: { node: Group }) => {
  const ctx = usePlugin<Definition>();
  return (
    <Show when={props.node.kept !== null} fallback={<InfoTip rows={groupTip(props.node)} />}>
      <InfoTip
        rows={keptTip(props.node)}
        label="Kept: why"
        glyph={<Icon name={ctx.icons.lock} size="small" />}
      />
    </Show>
  );
};

const GroupRow = (props: RowProps<Group>) => {
  const children = () => shownChildren(props.node);
  const open = () => isOpen(props.ctx, props.node);
  const covered = () => {
    const whole = scopeWholeOf(props.ctx.pick, props.root, props.node);
    return whole !== null && props.ctx.pick.sel.has(whole.id);
  };
  const toggle = () => props.ctx.onToggle(props.node.id);
  // Why its steps were skipped or failed, while its own rows, which say it each, are folded.
  const why = () => {
    const steps = props.ctx.run;
    return steps === null ? null : whyWords(runFigureOf(steps, props.node));
  };
  const icon = (): JSX.Element =>
    isAppOwner(props.node) ? <AppIcon src={props.ctx.iconOf(props.node.bundle)} /> : undefined;
  const kept = () => props.node.kept !== null;
  return (
    <TreeItem>
      <Row
        tone={kept() ? "muted" : covered() ? "covered" : undefined}
        chevron={
          children().length > 0
            ? { open: open(), label: `Show what ${props.node.label} holds`, onToggle: toggle }
            : null
        }
        check={<Check {...props} disabled={covered()} />}
        icon={icon()}
        title={<Title node={props.node} />}
        onTitle={toggle}
        marks={
          <>
            <RiskIcon mark={nodeRiskOf(props.node)} />
            <GroupMarks node={props.node} />
          </>
        }
        control={
          <Show when={!kept()}>
            <Control {...props} disabled={props.ctx.frozen || props.ctx.locked || covered()} />
          </Show>
        }
        action={<KeepButton {...props} />}
        figure={
          <Show when={kept()} fallback={<Right {...props} />}>
            <FigureWord sub="kept">{human(props.node.bytes)}</FigureWord>
          </Show>
        }
      />
      <Show when={!open() && why()}>{(text) => <RowWhy>{text()}</RowWhy>}</Show>
      <Show when={open() && children().length > 0}>
        <Tree>
          <For each={children()}>
            {(child) => <TreeRow node={child} root={props.root} ctx={props.ctx} />}
          </For>
        </Tree>
      </Show>
    </TreeItem>
  );
};

export const TreeRow = (props: RowProps<TreeNode>): JSX.Element => (
  <Switch>
    <Match when={props.node._tag === "Group" && props.node}>
      {(group) => <GroupRow node={group()} root={props.root} ctx={props.ctx} />}
    </Match>
    <Match when={props.node._tag === "Leaf" && props.node}>
      {(leaf) => <LeafRow node={leaf()} root={props.root} ctx={props.ctx} />}
    </Match>
  </Switch>
);
