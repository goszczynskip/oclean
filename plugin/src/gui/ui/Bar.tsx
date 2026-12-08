import { For, Show } from "solid-js";
import type { BarSegment } from "../diskBar.ts";

const percent = (fraction: number) => `${(Math.max(0, Math.min(1, fraction)) * 100).toFixed(3)}%`;

export const Bar = (props: {
  label: string;
  segments: ReadonlyArray<BarSegment>;
  hover?: {
    readonly of: (key: string) => string | null;
    readonly on: (key: string | null) => void;
  };
}) => (
  <div
    class="mc-track"
    role="img"
    aria-label={props.label}
    onMouseLeave={() => props.hover?.on(null)}
  >
    <For each={props.segments}>
      {(segment) => (
        <div
          class="mc-seg"
          data-kind={segment.kind}
          data-category={segment.category ?? undefined}
          style={{ width: percent(segment.fraction) }}
          title={segment.title}
          data-hover={props.hover?.of(segment.key) ?? undefined}
          onMouseEnter={() => props.hover?.on(segment.key)}
        >
          <Show when={(segment.chosen ?? 0) > 0}>
            <div class="mc-seg-part" style={{ width: percent(segment.chosen ?? 0) }} />
          </Show>
        </div>
      )}
    </For>
  </div>
);
