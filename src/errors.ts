// `Refused` is the owner-facing refusal: the command was understood, and doing it would be wrong.
// oxlint-disable max-classes-per-file -- one small class per failure, kept together.
import { Data } from "effect";

export class StoreError extends Data.TaggedError("StoreError")<{
  readonly operation: string;
  readonly message: string;
}> {}

// A tool such as git or tar failed.
export class CommandFailed extends Data.TaggedError("CommandFailed")<{
  readonly command: string;
  readonly message: string;
}> {}

export class ConfigError extends Data.TaggedError("ConfigError")<{
  readonly path: string;
  readonly message: string;
}> {}

// There is no config file to read yet: a client offers to make the first one.
export class ConfigMissing extends Data.TaggedError("ConfigMissing")<{
  readonly path: string;
}> {}

// Another cleanup process is changing things.
export class LockHeld extends Data.TaggedError("LockHeld")<{
  readonly lockFile: string;
}> {}

// A step's state changed between reading and writing it.
export class StepChanged extends Data.TaggedError("StepChanged")<{
  readonly step: string;
}> {}

export class Refused extends Data.TaggedError("Refused")<{
  readonly message: string;
}> {}

export class DiskUsageError extends Data.TaggedError("DiskUsageError")<{
  readonly tool: string;
  readonly message: string;
}> {}

export class PullRequestsError extends Data.TaggedError("PullRequestsError")<{
  readonly host: string;
  readonly message: string;
}> {}
