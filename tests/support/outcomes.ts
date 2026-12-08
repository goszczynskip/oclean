// How a command the test double answers for ended: it exited with `code`.
import type { Outcome } from "../../src/system/exec.ts";

export const exited = (stdout: string, code = 0, stderr?: string): Outcome => ({
  _tag: "Exited",
  code,
  stdout,
  ...(stderr === undefined ? {} : { stderr }),
});
