import type { Context } from "@opencode/plugin/gui";
import { MacCleanup, type RunScope } from "../rpc.ts";
import type { StatusFeed } from "./statusFeed.ts";

// The desktop's own server, where the plugin's server part runs.
const builtinServer = (ctx: Context) =>
  ctx.servers
    .list()
    .map((id) => ctx.servers.get(id))
    .find((server) => server?.builtin === true);

export const openSession = (ctx: Context, session: string) => {
  const server = builtinServer(ctx);
  if (server !== undefined) ctx.tabs.open({ server: server.id, id: session }, { focus: true });
};

// A new run in its own session, under `parent` when started from one. It does
// not open the session: the run shows as running where it was started, and a
// toast offers the session. Fails when a run is going or there is no config.
// Without `scope` the run looks at everything.
export const startRun = async (
  ctx: Context,
  feed: Pick<StatusFeed, "refresh">,
  parent: string | null,
  scope?: RunScope,
) => {
  const rpc = ctx.client.rpc(MacCleanup);
  const started = await rpc.start(scope === undefined ? { parent } : { parent, scope });
  ctx.toast.show({
    title: "Mac cleanup started",
    description: "It reports in a session of its own and waits for your decisions there.",
    actions: [{ label: "Open session", run: () => openSession(ctx, started.session) }],
  });
  // The run takes the lock as it starts; then the feed polls faster.
  setTimeout(() => feed.refresh(), 1500);
};

// The Disk panel's tab key: `${plugin}:${tab id}`.
export const diskKey = (ctx: Context) => `${ctx.id}:disk`;

const WAIT_STEP_MS = 100;
const WAIT_STEPS = 100;

// Opens the Disk panel once the session's tab lists it: a session opened
// just now takes a moment to show up among the open sessions.
const openPanelWhenListed = (ctx: Context, session: string, left = WAIT_STEPS) => {
  const ref = ctx.sessions.list().find((entry) => entry.id === session);
  if (ref !== undefined) {
    ctx.layout.open(diskKey(ctx), ref, { tab: "select" });
    return;
  }
  if (left > 0) setTimeout(() => openPanelWhenListed(ctx, session, left - 1), WAIT_STEP_MS);
};

// The Disk panel in the session on screen, unless it shows there already;
// without one, in the newest run's session or the plugin's own home session,
// which the server part picks.
export const openDisk = async (ctx: Context) => {
  const current = ctx.sessions.current();
  if (current !== undefined) {
    if (ctx.layout.state(diskKey(ctx), current) !== "visible") {
      ctx.layout.open(diskKey(ctx), current, { tab: "select" });
    }
    return;
  }
  const { session } = await ctx.client.rpc(MacCleanup).openHome({});
  openSession(ctx, session);
  openPanelWhenListed(ctx, session);
};
