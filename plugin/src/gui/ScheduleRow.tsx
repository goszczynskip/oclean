// Each schedule is an OpenCode automation the plugin creates or deletes; both are off until the
// owner switches them on.
import { createSignal, onMount } from "solid-js";
import { usePlugin } from "@opencode/plugin/gui";
import { MacCleanup, type Schedule, type ScheduleKind, type ScheduleView } from "../rpc.ts";
import { SettingsRow, Switch, TextInput } from "./ui/host.tsx";
import type { Definition } from "./definition.ts";
import { messageOf, scheduleNote } from "./words.ts";

const ROWS: Record<ScheduleKind, { readonly title: string; readonly description: string }> = {
  Run: {
    title: "Run daily",
    description: "Starts a run at this time, in a session of its own.",
  },
  Measure: {
    title: "Measure disk daily",
    description:
      "Measures at this time for the Disk panel: sizes, Docker, simulators and who owns every folder. Read-only, but it keeps the Mac busy for a minute or two.",
  },
};

const VALID_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export const ScheduleRow = (props: { kind: ScheduleKind }) => {
  const rpc = usePlugin<Definition>().client.rpc(MacCleanup);
  const row = ROWS[props.kind];
  const [schedule, setSchedule] = createSignal<ScheduleView | null>(null);
  const [time, setTime] = createSignal("12:30");
  const [failure, setFailure] = createSignal<string | null>(null);
  const settle = async (ask: () => Promise<ScheduleView>) => {
    setFailure(null);
    try {
      const found = await ask();
      setSchedule(found);
      setTime(found.time);
    } catch (error) {
      setFailure(messageOf(error));
    }
  };
  const apply = (wanted: Schedule) =>
    settle(() => rpc.setSchedule({ kind: props.kind, ...wanted }));
  onMount(() => void settle(() => rpc.schedule({ kind: props.kind })));
  const valid = () => VALID_TIME.test(time());
  const note = () => {
    const found = schedule();
    return found === null ? "" : scheduleNote(found, Date.now());
  };
  return (
    <SettingsRow
      title={row.title}
      description={failure() ?? [row.description, note()].filter((part) => part !== "").join(" ")}
    >
      <TextInput
        label={`Time: ${row.title}`}
        value={time()}
        invalid={!valid()}
        disabled={schedule() === null}
        onInput={setTime}
        onSubmit={() => {
          if (valid() && schedule()?.enabled === true) void apply({ enabled: true, time: time() });
        }}
      />
      <Switch
        label={row.title}
        hideLabel
        disabled={schedule() === null || !valid()}
        checked={schedule()?.enabled === true}
        onChange={(enabled) => void apply({ enabled, time: time() })}
      />
    </SettingsRow>
  );
};
