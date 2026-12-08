import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { Schema } from "effect";
import { CHECKOUT, type PluginPlace } from "./app.ts";

const run = promisify(execFile);

const placeEnv = (place: PluginPlace) => ({
  ...process.env,
  ...(place.home === undefined ? {} : { OCLEAN_HOME: place.home }),
  ...(place.state === undefined ? {} : { OCLEAN_STATE: place.state }),
  ...(place.readOnly === true ? { OCLEAN_READ_ONLY: "1" } : {}),
});

export interface Said {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

// Runs `cleanup <args> --config <config>` and says how it ended.
export const cli = async (place: PluginPlace, args: ReadonlyArray<string>): Promise<Said> => {
  const argv = [join(CHECKOUT, "src", "main.ts"), ...args, "--config", place.config];
  try {
    const { stdout, stderr } = await run(process.execPath, argv, {
      env: placeEnv(place),
      maxBuffer: 64 << 20,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const { code, stdout, stderr } = error as {
      readonly code?: unknown;
      readonly stdout?: unknown;
      readonly stderr?: unknown;
    };
    return {
      code: typeof code === "number" ? code : -1,
      stdout: typeof stdout === "string" ? stdout : "",
      stderr: typeof stderr === "string" ? stderr : String(error),
    };
  }
};

const ReportStep = Schema.Struct({
  ref: Schema.String,
  state: Schema.Struct({ _tag: Schema.String }),
  spec: Schema.Unknown,
  detail: Schema.NullOr(Schema.String),
});

// oxlint-disable-next-line no-redeclare -- a schema and its type share one name, as Effect does.
export const Report = Schema.Struct({ steps: Schema.Array(ReportStep) });
export type Report = typeof Report.Type;

// The newest run, as `report --json` says.
export const latestReport = async (place: PluginPlace) => {
  const said = await cli(place, ["report", "--json"]);
  if (said.code !== 0) throw new Error(`cleanup report: ${said.stderr}`);
  return Schema.decodeUnknownSync(Schema.fromJsonString(Report))(said.stdout);
};

// Every path a step names as what it acts on (`targets`, an effect's `paths`).
export const pathsIn = (value: unknown): ReadonlyArray<string> => {
  if (Array.isArray(value)) return value.flatMap((one) => pathsIn(one));
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) =>
    (key === "targets" || key === "paths") && Array.isArray(inner)
      ? inner.filter((one): one is string => typeof one === "string")
      : pathsIn(inner),
  );
};
