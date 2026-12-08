// Choosing a driver writes `ownership` to config.json through the save every settings change uses
// (the CLI checks it).
import { createSignal, For, Show } from "solid-js";
import { usePlugin } from "@opencode/plugin/gui";
import type { MeasureView } from "../../rpc.ts";
import { type Rpc, rpcOf } from "../appsState.ts";
import { Card } from "../ui/Bits.tsx";
import { Button } from "../ui/host.tsx";
import { Row, Tree, TreeItem } from "../ui/Row.tsx";
import type { Definition } from "../definition.ts";
import { messageOf } from "../words.ts";
import {
  type CandidateRow,
  type DecisionRow,
  decisionsOf,
  skippedLines,
  UNTIL_DECIDED,
  withOwnership,
} from "./surveyModel.ts";

const choose = async (rpc: Rpc, path: string, driver: string) => {
  const { config } = await rpc.config({});
  if (config === null) throw new Error("There is no config.json yet.");
  await rpc.save({ config: withOwnership(config, path, driver) });
};

const Candidate = (props: {
  candidate: CandidateRow;
  chosen: boolean;
  busy: boolean;
  onChoose: () => void;
}) => (
  <TreeItem>
    <Row
      tall
      subWraps
      title={<span class="mc-label">{props.candidate.label}</span>}
      sub={
        props.candidate.actions.length === 0
          ? "Would only measure it."
          : props.candidate.actions.join(" · ")
      }
      control={
        <Button
          size="small"
          variant="neutral"
          {...(props.chosen ? { icon: "check" as const } : {})}
          disabled={props.busy}
          onClick={() => props.onChoose()}
        >
          {props.chosen ? "Chosen" : "Choose"}
        </Button>
      }
    />
  </TreeItem>
);

const Decision = (props: { row: DecisionRow }) => {
  const ctx = usePlugin<Definition>();
  const [busy, setBusy] = createSignal(false);
  const [chosen, setChosen] = createSignal<string | null>(null);
  const pick = async (driver: string) => {
    setBusy(true);
    try {
      await choose(rpcOf(ctx.client), props.row.path, driver);
      setChosen(driver);
    } catch (error) {
      ctx.toast.show({
        title: "The choice was not saved",
        description: messageOf(error),
        variant: "error",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="mc-stack">
      <div class="mc-line">
        <span class="mc-grow mc-label mc-strong" title={props.row.path}>
          {props.row.path}
        </span>
        <Show when={props.row.size}>
          {(size) => <span class="mc-num mc-small mc-muted">{size()}</span>}
        </Show>
      </div>
      <span class="mc-small mc-muted mc-wrap">
        {chosen() === null
          ? `Which driver should handle this path? ${UNTIL_DECIDED}`
          : "Saved to config.json; the next measurement counts it with its driver."}
      </span>
      <Tree roots label={props.row.path}>
        <For each={props.row.candidates}>
          {(candidate) => (
            <Candidate
              candidate={candidate}
              chosen={chosen() === candidate.driver}
              busy={busy()}
              onChoose={() => void pick(candidate.driver)}
            />
          )}
        </For>
      </Tree>
    </div>
  );
};

export const Decisions = (props: { view: MeasureView }) => (
  <Show when={decisionsOf(props.view).length > 0}>
    <Card label="Needs your decision">
      <span class="mc-strong">Needs your decision</span>
      <For each={decisionsOf(props.view)}>{(row) => <Decision row={row} />}</For>
    </Card>
  </Show>
);

// Drivers that measured nothing, and places no walk went into or could not read.
export const SkippedDrivers = (props: { view: MeasureView }) => {
  const [all, setAll] = createSignal(false);
  const lines = () => skippedLines(props.view, all());
  return (
    <Show when={lines().shown.length > 0 || lines().notInstalled > 0}>
      <div class="mc-stack" aria-label="What was not measured">
        <For each={lines().shown}>
          {(row) => <span class="mc-small mc-faint mc-wrap">{row.text}</span>}
        </For>
        <Show when={lines().notInstalled > 0}>
          <div class="mc-line">
            <Button size="small" variant="ghost" onClick={() => setAll(!all())}>
              {all()
                ? "Hide what is not installed"
                : `Show all (${lines().notInstalled} not installed)`}
            </Button>
          </div>
        </Show>
      </div>
    </Show>
  );
};
