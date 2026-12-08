const units = ["B", "KB", "MB", "GB", "TB"] as const;

// Decimal units, as Finder counts: 1 GB is 1000 MB of 1000 KB of 1000 bytes.
export const human = (bytes: number): string => {
  let value = bytes;
  for (const unit of units) {
    if (Math.abs(value) < 1000) return `${value.toFixed(unit === "B" ? 0 : 1)} ${unit}`;
    value /= 1000;
  }
  return `${value.toFixed(1)} PB`;
};

const DAY = 86_400;

// How long ago `at` was, both in epoch seconds, as a person says it.
export const ago = (at: number, now: number): string => {
  const days = Math.floor((now - at) / DAY);
  if (days < 1) return "today";
  if (days === 1) return "yesterday";
  if (days < 60) return `${days} days ago`;
  if (days < 730) return `${Math.floor(days / 30)} months ago`;
  return `${Math.floor(days / 365)} years ago`;
};

const STATES: Record<string, string> = {
  Running: "running",
  Interrupted: "interrupted; the next run picks it up",
  AwaitingConsent: "waiting for your decision",
  Superseded: "superseded by a newer run",
  Aborted: "closed without deciding",
  Completed: "done",
};

export const runState = (status: string) => STATES[status] ?? status;

export const nowSeconds = () => Math.floor(Date.now() / 1000);

// A day as the owner reads it: `12 Mar 2027`.
export const day = (at: number) =>
  new Date(at * 1000).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

// What a failed request said.
export const messageOf = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error);

// What `apply` would do with a config, in a sentence.
export const planned = (preview: {
  readonly automatic: number;
  readonly trashOriginal: number;
  readonly trashRepo: number;
  readonly removeWorktree: number;
  readonly frees: number;
}) =>
  `A run now would do ${preview.automatic} steps on its own (rebuildable folders, git gc, archives) ` +
  `and propose ${preview.trashOriginal + preview.trashRepo} repositories and ${preview.removeWorktree} ` +
  `worktrees for the Trash, which wait for your consent. In all it frees up to ${human(preview.frees)}.`;

// A run as the owner names it: by when it started, not by its number.
export const cleanupName = (at: number, now: number) => {
  const days = Math.floor((now - at) / DAY);
  if (days < 1) return "Today's cleanup";
  if (days === 1) return "Yesterday's cleanup";
  const date = new Date(at * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return `Cleanup of ${date}`;
};

// A time of day, or a day and a time when not today: "09:00", "3 Dec 09:00".
const when = (at: number, now: number) => {
  const date = new Date(at);
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === new Date(now).toDateString()) return time;
  return `${date.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`;
};

// What an automation did and will do, in a line: "Next 3 Dec 09:00 · last
// fired 2 Dec 09:00". Times in epoch ms; empty when nothing is known.
export const scheduleNote = (
  view: {
    readonly enabled: boolean;
    readonly nextDueAt: number | null;
    readonly lastRunAt: number | null;
    readonly lastOutcome: string | null;
  },
  now: number,
) => {
  if (!view.enabled) return "";
  const next = view.nextDueAt === null ? null : `Next ${when(view.nextDueAt, now)}`;
  const last =
    view.lastRunAt === null
      ? null
      : `last ${view.lastOutcome ?? "ran"} ${when(view.lastRunAt, now)}`;
  return [next, last].filter((part) => part !== null).join(" · ");
};
