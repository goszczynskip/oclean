import { Show } from "solid-js";
import { BranchMark as BranchIcon, DirtyMark, PrMark, RiskMark } from "../../ui/Marks.tsx";
import { prMarkOf, type RiskMark as Risk, whereOf } from "./marks.ts";
import type { BranchMark } from "./types.ts";

export const RiskIcon = (props: { mark: Risk | null }) => (
  <Show when={props.mark}>{(mark) => <RiskMark tone={mark().tone} title={mark().title} />}</Show>
);

export const BranchTitle = (props: {
  label: string;
  branch: BranchMark;
  main?: boolean;
  dirty?: number;
}) => {
  // Not said twice: a main checkout's row may already be called that.
  const where = () => {
    const place = props.main === true ? "main checkout" : whereOf(props.branch.location);
    return place === props.label ? null : place;
  };
  return (
    <>
      <BranchIcon />
      <span class="mc-label">{props.label}</span>
      <Show when={where()}>
        {(shown) => <span class="mc-small mc-faint mc-label">{shown()}</span>}
      </Show>
      <Show when={prMarkOf(props.branch.pr)}>
        {(pr) => <PrMark state={pr().state} text={pr().text} title={pr().title} />}
      </Show>
      <DirtyMark count={props.dirty ?? 0} />
    </>
  );
};
