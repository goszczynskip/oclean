// The box over the bottom bar: why no run may start, the apps to close, or one other ask. A
// neutral box with a thin warning edge, little text, no option buttons (owner decision
// 2026-12-06): what can be done about it is the bottom bar's. An app's row has its own small
// Close, and its status slot says how closing it went, in place.
import { For, Match, Show, Switch } from "solid-js";
import type { IconName } from "@opencode/plugin/gui";
import { Button, Icon } from "../ui/host.tsx";
import { AppIcon } from "../ui/Bits.tsx";
import { Spinner } from "../ui/Placeholder.tsx";
import { type Annex as AnnexShown, annexTitle, APPS_TITLE } from "./annexModel.ts";
import { askMeta, outcomeLines } from "./askModel.ts";
import { type AppEntry, type AppStatus, type AskEntry, failureOf } from "./gateModel.ts";

// The CLI's reason without its "measure again": the bar's button says it.
export const refusalWords = (why: string) => `${why.replace(/: measure again$/, "")}.`;

type Tone = "muted" | "success" | "warning" | "danger";

// What an app's slot says once asking it went somewhere.
const SLOT: Record<Exclude<AppStatus, "Open" | "Closing">, readonly [Tone, IconName, string]> = {
  Closed: ["success", "check", "Closed"],
  Asking: ["warning", "warning", "Waiting for you"],
  StillRunning: ["warning", "warning", "Still running"],
  NotPermitted: ["danger", "circle-exclamation", "Not allowed"],
  Refused: ["danger", "circle-exclamation", "Didn't close"],
};

const Slot = (props: { entry: AppEntry; rowClose: boolean; onClose: () => void }) => (
  <span
    class="mc-annex-slot"
    title={props.entry.message ?? undefined}
    data-status={props.entry.status}
  >
    <Switch>
      <Match when={props.entry.status === "Open"}>
        <Show when={props.rowClose}>
          <Button size="small" variant="neutral" onClick={() => props.onClose()}>
            Close
          </Button>
        </Show>
      </Match>
      <Match when={props.entry.status === "Closing"}>
        <Spinner />
        <span class="mc-muted">Closing…</span>
      </Match>
      <Match when={SLOT[props.entry.status as keyof typeof SLOT]}>
        {(said) => (
          <>
            <span class="mc-toned" data-tone={said()[0]}>
              <Icon name={said()[1]} size="small" />
            </span>
            <span class="mc-toned" data-tone={said()[0] === "success" ? "muted" : said()[0]}>
              {said()[2]}
            </span>
          </>
        )}
      </Match>
    </Switch>
  </span>
);

const Title = (props: { text: string; more: number }) => (
  <div class="mc-line">
    <span class="mc-toned" data-tone="warning">
      <Icon name="warning" size="small" />
    </span>
    <span class="mc-strong mc-grow mc-label" title={props.text}>
      {props.text}
    </span>
    <Show when={props.more > 0}>
      <span class="mc-small mc-faint mc-num">{`+${props.more} more`}</span>
    </Show>
  </div>
);

// What answering it said, when that is not on an app's row.
const Failure = (props: { entry: AskEntry | null }) => (
  <Show when={props.entry === null ? null : failureOf(props.entry.phase)}>
    {(message) => (
      <div class="mc-stack" aria-label="What happened">
        <For each={outcomeLines(message())}>
          {(line) => (
            <span class={`mc-small mc-wrap ${line.ok ? "mc-muted" : "mc-danger"}`}>
              {line.text}
            </span>
          )}
        </For>
      </div>
    )}
  </Show>
);

const Apps = (props: {
  annex: Extract<AnnexShown, { _tag: "Apps" }>;
  iconOf: (bundle: string | null) => string;
  onCloseApp: (bundleId: string) => void;
}) => (
  <>
    <Title text={APPS_TITLE} more={props.annex.more} />
    <ul class="mc-annex-apps" aria-label="Apps to close">
      <For each={props.annex.apps}>
        {(entry) => (
          <li class="mc-annex-app" data-app={entry.app.bundleId}>
            <AppIcon src={props.iconOf(entry.app.bundle)} />
            <span class="mc-label" data-app-name="true">
              {entry.app.name}
              <Show when={entry.app.note}>
                {(note) => <span class="mc-small mc-faint">{` · ${note()}`}</span>}
              </Show>
            </span>
            <Slot
              entry={entry}
              rowClose={props.annex.rowClose}
              onClose={() => props.onCloseApp(entry.app.bundleId)}
            />
          </li>
        )}
      </For>
    </ul>
    <Show when={!props.annex.apps.some((entry) => entry.message !== null)}>
      <Failure entry={props.annex.entry} />
    </Show>
  </>
);

const Asked = (props: { entry: AskEntry; more: number }) => (
  <>
    <Title text={annexTitle(props.entry.ask)} more={props.more} />
    <Show when={askMeta(props.entry.ask)}>
      {(meta) => <span class="mc-small mc-muted">{meta()}</span>}
    </Show>
    <Show when={props.entry.ask.detail}>
      {(detail) => <span class="mc-small mc-muted mc-wrap">{detail()}</span>}
    </Show>
    <Failure entry={props.entry} />
  </>
);

export const Annex = (props: {
  annex: AnnexShown;
  iconOf: (bundle: string | null) => string;
  onCloseApp: (bundleId: string) => void;
}) => (
  <Show when={props.annex._tag !== "None"}>
    <section
      class="mc-annex"
      aria-label={props.annex._tag === "Refused" ? "Why no cleanup can start" : "Asked of you"}
    >
      <Switch>
        <Match when={props.annex._tag === "Refused" ? props.annex : null}>
          {(refused) => (
            <>
              <Title text="Measure again before cleaning" more={0} />
              <span class="mc-small mc-muted mc-wrap" data-refusal="true">
                {refusalWords(refused().why)}
              </span>
            </>
          )}
        </Match>
        <Match when={props.annex._tag === "Apps" ? props.annex : null}>
          {(apps) => <Apps annex={apps()} iconOf={props.iconOf} onCloseApp={props.onCloseApp} />}
        </Match>
        <Match when={props.annex._tag === "EmptyTrash" ? props.annex : null}>
          {(empty) => (
            <>
              <Title text="Delete for good" more={0} />
              <span class="mc-small mc-muted mc-wrap" data-run-trash="true">
                {empty().words}
              </span>
            </>
          )}
        </Match>
        <Match when={props.annex._tag === "Ask" ? props.annex : null}>
          {(asked) => <Asked entry={asked().entry} more={asked().more} />}
        </Match>
      </Switch>
    </section>
  </Show>
);
