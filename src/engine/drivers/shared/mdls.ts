// `mdls -raw -nullMarker ""` separates its values with a NUL and ends the last with nothing, so an
// empty last value (a file never opened: no kMDItemLastUsedDate) leaves the answer ending in a NUL
// that is no terminator (checked on macOS 26 with the owner's ~/Downloads, 2026-12-05). A
// trailing NUL beyond the values expected is taken as a terminator, as older answers were read.
// Laws: tests/mdls-values.test.ts (C2)

// The `expected` values of an answer, in order; null when they do not add up.
export const mdlsValues = (said: string, expected: number): ReadonlyArray<string> | null => {
  const values = said.split("\0");
  if (values.length === expected + 1 && values.at(-1) === "") values.pop();
  return values.length === expected ? values : null;
};
