// A production error is an observation, never a crash of the oracle: every
// legal history is handled without a throw (AGENTS.md: failures are typed
// errors in the error channel, not exceptions), and the law below says so.
import { violation, type Verdict } from "@tanstack/oracles";

type Observe = (checkpoint: string, value: unknown) => void;

export const THROWN = "thrown";

export const LAW = "production handles every legal history without throwing";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

// Runs the driver, recording what production threw.
export const recording =
  <P>(drive: (plan: P, observe: Observe) => void | Promise<void>) =>
  async (plan: P, observe: Observe): Promise<void> => {
    try {
      await drive(plan, observe);
    } catch (error) {
      observe(THROWN, messageOf(error));
    }
  };

// The verdict on a history whose production threw; null when it did not.
export const thrownVerdict = (
  observations: ReadonlyArray<{ readonly checkpoint: string; readonly value: unknown }>,
): Verdict | null => {
  const found = observations.find((one) => one.checkpoint === THROWN);
  return found === undefined ? null : violation(THROWN, String(found.value), LAW);
};
