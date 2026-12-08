import { human } from "../../words.ts";
import { type Group, type TipRows, wholeOf } from "./types.ts";
import { prMarkOf } from "./marks.ts";

const WHOLE_ROWS: ReadonlySet<string> = new Set([
  "What happens",
  "How to get it back",
  "Why offered",
]);

// A kept owner's lock: why it is kept, then what its "?" would say but the ways withheld (being
// kept is why).
export const keptTip = (group: Group): TipRows => {
  const rest = groupTip(group).filter(
    ([label]) => !group.stops.some((stop) => stop.label === label),
  );
  return group.kept === null ? rest : [["Kept", group.kept.reason], ...rest];
};

export const groupTip = (group: Group): TipRows => {
  const pr = prMarkOf(group.branch?.pr ?? null);
  const open = group.stops.filter((stop) => stop.blocked === null);
  const depths =
    open.length < 2
      ? null
      : open
          .map((stop) => `${stop.label}: ${stop.complete ? "" : "≥ "}${human(stop.frees)}`)
          .join(" · ");
  const whole = wholeOf(group);
  const wholeRows: TipRows =
    whole === null
      ? []
      : [["Whole removal", whole.label], ...whole.tip.filter(([label]) => WHOLE_ROWS.has(label))];
  // Each way its driver withholds, and why (owner decision 2026-12-05).
  const blocked: TipRows = group.stops.flatMap((stop) =>
    stop.blocked === null ? [] : [[stop.label, `Unavailable: ${stop.blocked}`] as const],
  );
  const rows: TipRows = [
    ...group.tip,
    ...(pr === null ? [] : [["Pull request", pr.title] as const]),
    ...(depths === null ? [] : [["Depths", depths] as const]),
    ...wholeRows,
    ...blocked,
  ];
  return rows;
};
