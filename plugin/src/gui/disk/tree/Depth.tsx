// Every stop says what it frees, as the server counted it.
// Laws: tests/oracles/selection.oracle.test.ts (L4, L7)
import { Show } from "solid-js";
import { RiskMark } from "../../ui/Marks.tsx";
import { Segmented, type SegmentOption } from "../../ui/Segmented.tsx";
import { human } from "../../words.ts";
import { ownerMode, type Pick, stopOf, stopUsable } from "./pick.ts";
import { worktreeStopOf } from "./ticks.ts";
import type { Group, StopDef } from "./types.ts";

const LOSES = "Destructive: removes for good";

const stopTitle = (stop: StopDef) =>
  stop.blocked === null
    ? [`${stop.complete ? "" : "≥ "}${human(stop.frees)}`, stop.destructive ? LOSES : null]
        .filter((part) => part !== null)
        .join(" · ")
    : `Unavailable: ${stop.blocked}`;

// A stop that loses data and is not the whole removal: the mark says so.
const lossMark = (stop: { whole: boolean; destructive: boolean }) =>
  stop.destructive && !stop.whole ? <RiskMark tone="danger" title={LOSES} /> : undefined;

const stopOptions = (owner: Group): ReadonlyArray<SegmentOption<string>> =>
  owner.stops.map((stop, at) => ({
    value: String(at),
    label: stop.label,
    title: stopTitle(stop),
    whole: stop.whole,
    mark: lossMark(stop),
    disabled: !stopUsable(owner, at),
  }));

export const DepthSegment = (props: {
  owner: Group;
  pick: Pick;
  disabled: boolean;
  onStop: (at: number) => void;
}) => {
  const mixed = () => ownerMode(props.pick, props.owner) === "mixed";
  const at = () => stopOf(props.pick, props.owner);
  return (
    <Show when={props.owner.stops.length > 0}>
      <Segmented
        label={`How deep to clean ${props.owner.label}`}
        title={mixed() ? "Changed by hand below · pick a depth to reset" : undefined}
        options={stopOptions(props.owner)}
        value={mixed() || at() === -1 ? null : String(at())}
        disabled={props.disabled}
        onChange={(chosen) => props.onStop(Number(chosen))}
      />
    </Show>
  );
};

export const WorktreeSegment = (props: {
  worktree: Group;
  pick: Pick;
  disabled: boolean;
  onStop: (at: number) => void;
}) => {
  const lit = () => worktreeStopOf(props.pick, props.worktree);
  return (
    <Show when={props.worktree.stops.length > 0}>
      <Segmented
        label={`${props.worktree.label}: clean or remove`}
        options={stopOptions(props.worktree)}
        value={lit() === null ? null : String(lit())}
        disabled={props.disabled}
        onChange={(at) => props.onStop(Number(at))}
      />
    </Show>
  );
};
