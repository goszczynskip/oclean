import { Show } from "solid-js";
import { Command, CodeBlock, Plugin, SettingsPage, Slot, Style } from "@opencode/plugin/gui";
import { decodeBlock } from "./blocks.ts";
import { startRun } from "./gui/actions.tsx";
import { definition } from "./gui/definition.ts";
import { addDisk } from "./gui/disk.tsx";
import { createMeasure } from "./gui/measureState.ts";
import { SettingsScreen } from "./gui/SettingsScreen.tsx";
import { PrBlock, PrClean } from "./gui/PrHeader.tsx";
import { Review } from "./gui/Review.tsx";
import { RunHeader, runOfSession } from "./gui/RunHeader.tsx";
import { createStatusFeed } from "./gui/statusFeed.ts";
import { Summary } from "./gui/Summary.tsx";
import { installReporter } from "./gui/report.ts";
import { uiCss } from "./gui/ui/css.ts";

export default Plugin.define({
  ...definition,
  setup(ctx) {
    installReporter(ctx.client, import.meta.url);
    ctx.add(Style, uiCss);
    const feed = createStatusFeed(ctx.client);
    const measure = createMeasure(ctx.client);
    const openSettings = () => ctx.layout.settings("mac-cleanup");

    ctx.add(SettingsPage, {
      id: "mac-cleanup",
      icon: "trash",
      get title() {
        return ctx.t("title");
      },
      render: () => <SettingsScreen />,
    });

    addDisk(ctx, measure, feed);

    ctx.add(Slot, {
      at: "session.header",
      render: (input) => (
        <Show when={runOfSession(feed, input.session.id)}>
          {(run) => <RunHeader feed={feed} run={run()} compact={input.compact} />}
        </Show>
      ),
    });

    // A worktree's session whose pull request was merged.
    ctx.add(Slot, {
      at: "session.header",
      render: (input) => (
        <Show when={!input.session.local}>
          <PrClean sessionID={input.session.id} compact={input.compact} active={input.active} />
        </Show>
      ),
    });

    ctx.add(CodeBlock, {
      languages: ["mac-cleanup"],
      render: (props) => {
        const block = decodeBlock(props.code);
        if (block._tag === "None") return null;
        const value = block.value;
        if (value.view === "pr") {
          return <PrBlock sessionID={value.session} />;
        }
        return value.view === "settings" ? (
          <Summary feed={feed} />
        ) : (
          <Review run={value.run ?? null} onChange={() => feed.refresh()} />
        );
      },
    });

    ctx.add(Command, () => ({
      id: "start",
      title: ctx.t("command.start"),
      keywords: "cleanup disk repositories archive run",
      run: () => {
        startRun(ctx, feed, ctx.sessions.current()?.id ?? null).catch((error: unknown) =>
          ctx.toast.show({
            title: ctx.t("command.startFailed"),
            description: String(error),
            variant: "error",
          }),
        );
      },
    }));

    ctx.add(Command, () => ({
      id: "settings",
      title: ctx.t("command.settings"),
      keywords: "cleanup disk repositories archive",
      run: openSettings,
    }));
  },
});
