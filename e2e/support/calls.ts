// What the plugin really asked the CLI, as the app ran it (app.ts records every call): "nothing
// runs" is asserted by the calls the CLI got, never by what a footer says.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { App } from "./app.ts";

export interface CliCall {
  // The CLI's main.ts the plugin ran.
  readonly main: string;
  // The CLI's command (`apply`, `measure`, …) and what followed it.
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

// Every call so far, in order; the first argument is the CLI's main.ts.
export const cliCalls = async (app: App): Promise<ReadonlyArray<CliCall>> => {
  const said = await readFile(app.calls, "utf8").catch(() => "");
  return said
    .split("\u001E")
    .filter((record) => record !== "")
    .map((record) => {
      const [main = "", command = "", ...args] = record.split("\u001F").slice(0, -1);
      return { main, command, args };
    });
};

// `apply` without --pause or --abort starts, continues or plans a run.
const STOPS_ONLY: ReadonlySet<string> = new Set(["--pause", "--abort"]);

export const runCalls = async (app: App) =>
  (await cliCalls(app)).filter(
    (call) => call.command === "apply" && !call.args.some((arg) => STOPS_ONLY.has(arg)),
  );

export const assertNoRun = async (app: App, why: string) => {
  const runs = await runCalls(app);
  assert.deepEqual(
    runs.map((call) => [call.command, ...call.args].join(" ")),
    [],
    `no run was started: ${why}`,
  );
};
