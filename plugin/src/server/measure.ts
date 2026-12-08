// `cleanup measure --progress` takes a minute or two, so only the measuring job (measureJob.ts)
// runs it.
import { spawn } from "node:child_process";
import { Effect, Option, Schema } from "effect";
import { ItemsJson, MeasureJson, ProgressLine, VolumeJson } from "../../../src/contract/measure.ts";
import type { MeasureEvent } from "../../../src/domain/measurePhase.ts";
import {
  CliFailed,
  type CliOptions,
  cliEnv,
  configArgs,
  failed,
  reasonIn,
  runCli,
} from "../cli.ts";
import { tracedCall } from "../diagnostics.ts";
import type { StepCategory } from "../rpc.ts";

export const latestMeasure = (options: CliOptions) =>
  runCli(options, ["measure", "--latest"], MeasureJson);

// One category's items of the newest measurement: a database read.
export const latestItems = (options: CliOptions, category: StepCategory) =>
  runCli(options, ["measure", "--items", category], ItemsJson);

// The volume that holds the home folder as the CLI reads it now (Finder's
// figures, the same a measurement records); null when it cannot be read.
// Read-only, for before any measurement.
export const volumeNow = (options: CliOptions) =>
  runCli(options, ["measure", "--volume"], VolumeJson).pipe(Effect.orElseSucceed(() => null));

const decodeLine = Schema.decodeUnknownOption(ProgressLine);

// A line of the CLI's stderr: an event of its phases, or something it said.
export const progressOf = (line: string): Option.Option<MeasureEvent> => decodeLine(line.trim());

// Complete lines out of what arrived so far, and what is left of a line.
export const splitLines = (buffered: string) => {
  const parts = buffered.split("\n");
  const rest = parts.pop() ?? "";
  return { lines: parts, rest };
};

const decodeOutput = Schema.decodeEffect(Schema.fromJsonString(MeasureJson));

interface Finished {
  readonly code: number | null;
  readonly stdout: string;
  // What the CLI said that is not an event: its reason, when it failed.
  readonly said: string;
}

const spawnMeasure = (
  options: CliOptions,
  onEvent: (event: MeasureEvent) => void,
  traced: Readonly<Record<string, string>>,
) =>
  Effect.callback<Finished, CliFailed>((resume, signal) => {
    const args = [options.main, "measure", "--progress", "--json", ...configArgs(options)];
    const child = spawn(options.node, args, {
      signal,
      env: cliEnv(options, traced),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let buffered = "";
    const said: Array<string> = [];
    const take = (line: string) =>
      Option.match(progressOf(line), { onNone: () => said.push(line), onSome: onEvent });
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => {
      const split = splitLines(buffered + chunk.toString());
      buffered = split.rest;
      split.lines.forEach(take);
    });
    child.on("error", (error) => resume(Effect.fail(failed(String(error)))));
    child.on("close", (code) => {
      take(buffered);
      resume(Effect.succeed({ code, stdout, said: said.join("\n") }));
    });
  });

// Measures now, telling each event as it comes; the new measurement.
export const measureNow = (options: CliOptions, onEvent: (event: MeasureEvent) => void) =>
  tracedCall(["measure", "--progress"], (traced) =>
    Effect.gen(function* () {
      const finished = yield* spawnMeasure(options, onEvent, traced);
      if (finished.code !== 0) {
        const reason = reasonIn(finished.said);
        return yield* new CliFailed({
          message: reason === "" ? `cleanup measure exited with ${finished.code}` : reason,
          code: finished.code,
        });
      }
      const view = yield* decodeOutput(finished.stdout).pipe(
        Effect.mapError((error) => failed(error.message)),
      );
      if (view === null) return yield* failed("nothing was measured");
      return view;
    }),
  );
