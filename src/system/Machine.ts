// Nothing here talks to the network. On macOS the id is IOPlatformUUID (`ioreg -a` plist, read with
// `plutil -extract 0.IOPlatformUUID raw`); elsewhere /etc/machine-id. When neither can be read, the
// host name stands in (`host:<name>`), so a measurement always names one.
import { readFile } from "node:fs/promises";
import { hostname } from "node:os";
import { Context, Effect, Layer, Schema } from "effect";
import { MachineId, type MachineIdentity } from "../domain/machineIdentity.ts";
import { CommandFailed } from "../errors.ts";
import { exec, execWithInput } from "./exec.ts";

const PlatformUuid = Schema.String.check(
  Schema.isPattern(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/, {
    expected: "an IOPlatformUUID",
  }),
);
const decodeUuid = Schema.decodeUnknownEffect(PlatformUuid);

const MachineIdFile = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{32}$/, { expected: "a systemd machine id" }),
);
const decodeMachineIdFile = Schema.decodeUnknownEffect(MachineIdFile);

// What `ioreg -a -rd1 -c IOPlatformExpertDevice` printed, as its UUID.
export const platformUuidOf = (plist: string) =>
  execWithInput("plutil", ["-extract", "0.IOPlatformUUID", "raw", "-o", "-", "-"], plist).pipe(
    Effect.flatMap((out) => decodeUuid(out.trim())),
  );

const darwinId = exec("ioreg", ["-a", "-rd1", "-c", "IOPlatformExpertDevice"]).pipe(
  Effect.flatMap(platformUuidOf),
  Effect.map((uuid) => `mac:${uuid}`),
);

const linuxId = Effect.tryPromise({
  try: () => readFile("/etc/machine-id", "utf8"),
  catch: (cause) => new CommandFailed({ command: "read /etc/machine-id", message: String(cause) }),
}).pipe(
  Effect.flatMap((text) => decodeMachineIdFile(text.trim())),
  Effect.map((id) => `linux:${id}`),
);

export interface MachineApi {
  readonly identity: Effect.Effect<MachineIdentity>;
}

const idOf = (platform: NodeJS.Platform): Effect.Effect<string | null> => {
  const read: Effect.Effect<string, CommandFailed | Schema.SchemaError> =
    platform === "darwin" ? darwinId : linuxId;
  return read.pipe(Effect.orElseSucceed(() => null));
};

const identify = (platform: NodeJS.Platform): Effect.Effect<MachineIdentity> =>
  Effect.gen(function* () {
    const label = hostname();
    const id = (yield* idOf(platform)) ?? `host:${label}`;
    return { id: MachineId.make(id), label };
  });

export class Machine extends Context.Service<Machine, MachineApi>()("mac-cleanup/Machine") {
  // Asked once per process.
  static readonly layer = (platform: NodeJS.Platform) =>
    Layer.effect(
      Machine,
      Effect.map(Effect.cached(identify(platform)), (identity): MachineApi => ({ identity })),
    );

  static readonly fixed = (identity: MachineIdentity) =>
    Layer.succeed(Machine, { identity: Effect.succeed(identity) });
}
