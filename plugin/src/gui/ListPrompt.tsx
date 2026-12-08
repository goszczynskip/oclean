// Listing walks the home folder or measures apps, so only the owner starts it.
import { Match, Switch as Branch } from "solid-js";
import type { Listing } from "./appsState.ts";
import { Button } from "./ui/host.tsx";
import { Spinner } from "./ui/Placeholder.tsx";

const failureOf = (listing: Listing) => (listing._tag === "Failed" ? listing.message : null);

export const ListPrompt = (props: {
  listing: Listing;
  // What listing does, before it ran.
  idle: string;
  // What it is doing, while it runs.
  busy: string;
  action: string;
  onList: () => void;
}) => (
  <span class="mc-line mc-meta">
    <Branch
      fallback={
        <>
          <span class="mc-grow">{props.idle}</span>
          <Button size="small" onClick={() => props.onList()}>
            {props.action}
          </Button>
        </>
      }
    >
      <Match when={props.listing._tag === "Loading"}>
        <Spinner /> {props.busy}
      </Match>
      <Match when={failureOf(props.listing)}>
        {(message) => (
          <>
            <span class="mc-small mc-danger mc-grow">{message()}</span>
            <Button size="small" icon="refresh" onClick={() => props.onList()}>
              Retry
            </Button>
          </>
        )}
      </Match>
    </Branch>
  </span>
);

export const FOLDERS_PROMPT = {
  idle: "Find the folders in your home folder that hold repositories.",
  busy: "Looking for repositories in your home folder…",
  action: "Find repositories",
};

export const APPS_PROMPT = {
  idle: "List the installed apps with their sizes and last use; the first time measures every app.",
  busy: "Measuring apps; the first time takes a while…",
  action: "List apps",
};
