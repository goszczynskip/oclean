// A failed job rejects with its own reason, never a request's timeout.
import { Schema } from "effect";
import type { JobView } from "../rpc.ts";

const POLL_MS = 1000;

export class JobFailed extends Error {}

export const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

// What polling needs of the RPC client.
export interface JobPoll {
  readonly job: (input: { readonly id: string }) => Promise<JobView | null>;
}

// The job's value, once done.
export const untilDone = async <A>(
  rpc: JobPoll,
  started: Promise<JobView>,
  value: Schema.Decoder<A>,
): Promise<A> => {
  let job: JobView | null = await started;
  while (job?._tag === "Running") {
    await wait(POLL_MS);
    job = await rpc.job({ id: job.id });
  }
  if (job === null) throw new JobFailed("The server part restarted; try again.");
  if (job._tag === "Failed") throw new JobFailed(job.message);
  return Schema.decodeUnknownSync(value)(job.value);
};
