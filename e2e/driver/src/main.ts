// Inert unless the app was started with OCLEAN_E2E_PORT and OCLEAN_E2E_TOKEN (e2e/support/app.ts
// does), so it does nothing in anyone's everyday app.
import { Plugin } from "@opencode/plugin/gui";
import type { MainContext } from "@opencode/plugin/gui/main";
import { Option, Schema } from "effect";
import type { ConsoleMessage } from "./protocol.ts";
import { serve } from "./server.ts";
import type { AppWindow } from "./window.ts";

// oxlint-disable-next-line no-redeclare -- a schema and its type share one name, as Effect does.
const Settings = Schema.Struct({
  OCLEAN_E2E_PORT: Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: 65_535 }),
  ),
  OCLEAN_E2E_TOKEN: Schema.String.check(Schema.isMinLength(16)),
});

const settingsOf = Schema.decodeUnknownOption(Settings);

// How many console messages are kept unread; the oldest go first.
const KEPT = 1_000;

type Settings = typeof Settings.Type;

// Serves the app's window until the returned cleanup runs.
const serveWindows = (ctx: MainContext, settings: Settings) => {
  const { OCLEAN_E2E_PORT: port, OCLEAN_E2E_TOKEN: token } = settings;
  const unread: Array<ConsoleMessage> = [];
  const listened = new Set<number>();
  const listen = (window: AppWindow) => {
    if (listened.has(window.id)) return;
    listened.add(window.id);
    window.webContents.on("console-message", (event) => {
      unread.push({
        level: event.level,
        message: event.message,
        source: event.sourceId,
        line: event.lineNumber,
      });
      if (unread.length > KEPT) unread.shift();
    });
  };
  const windows = () => ctx.windows.list() as ReadonlyArray<AppWindow>;
  for (const window of windows()) listen(window);
  ctx.windows.on("open", (window) => listen(window as AppWindow));
  const close = serve(
    {
      token,
      window: () => {
        const open = windows().find((window) => !window.isDestroyed());
        if (open !== undefined) listen(open);
        return open;
      },
      drainConsole: () => unread.splice(0),
    },
    port,
  );
  ctx.log.write("info", "the e2e driver serves its window", { port });
  return close;
};

export default Plugin.define({
  main: (ctx) =>
    Option.getOrUndefined(Option.map(settingsOf(process.env), (one) => serveWindows(ctx, one))),
});
