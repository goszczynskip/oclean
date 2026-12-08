// Decimal, as Finder counts.
const GB = 1e9;
const MB = 1e6;
const DAY_SECONDS = 86_400;

// A size short enough for the bottom bar: "187 GB", "9.5 GB", "640 MB".
export const shortSize = (bytes: number) => {
  if (bytes >= 10 * GB) return `${Math.round(bytes / GB)} GB`;
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  return `${Math.round(bytes / MB)} MB`;
};

// "40 s", "1½ min", "3 min": halves of a minute below five.
const roughly = (ms: number) => {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const halves = Math.round(seconds / 30);
  const minutes = Math.floor(halves / 2);
  if (minutes >= 5) return `${Math.round(seconds / 60)} min`;
  return `${minutes}${halves % 2 === 1 ? "½" : ""} min`;
};

// "about 40 s", "about 1½ min", "about 3 min".
export const aboutDuration = (ms: number) => `about ${roughly(ms)}`;

// Time on a clock: "0:42", "1:05".
export const elapsed = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

// What the header says while measuring: "about 4 min · 1:20 so far"; past the
// estimate, "longer than the usual 4 min · 5:10 so far"; with no estimate
// (no measurement before), "1:20 so far".
// Laws: tests/measure-estimate.test.ts (MT1–MT3)
export const measuringProgress = (ranMs: number, expectedMs: number | null) => {
  const soFar = `${elapsed(ranMs)} so far`;
  if (expectedMs === null || expectedMs <= 0) return soFar;
  if (ranMs < expectedMs) return `${aboutDuration(expectedMs)} · ${soFar}`;
  return `longer than the usual ${roughly(expectedMs)} · ${soFar}`;
};

// A measurement older than a day is stale: the panel suggests Measure now,
// and never measures by itself.
export const isStale = (takenAt: number, nowSeconds: number) => nowSeconds - takenAt >= DAY_SECONDS;

export const EXPLAINER =
  "Measuring reads disk usage, Docker, simulators, developer tools, package stores, " +
  "runtimes, models, and who owns every folder (read-only: nothing is removed).";
