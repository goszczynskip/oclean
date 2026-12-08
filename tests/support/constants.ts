// The made-up Mac every test shares: whose home it is, what time it is, and
// how a size the walker measured looks. (Sizes in GB: src/text/bytes.ts.)
import { AbsolutePath, Bytes, EpochSeconds } from "../../src/domain/primitives.ts";
import type { Sized } from "../../src/engine/walker.ts";

export const HOME = AbsolutePath.make("/Users/test");

// A path inside the home folder.
export const at = (relative: string) => AbsolutePath.make(`${HOME}/${relative}`);
export const lib = (relative: string) => at(`Library/${relative}`);

// 2033-05-18T03:33:20Z
export const NOW = EpochSeconds.make(2_000_000_000);

export const measured = (bytes: number): Sized => ({
  _tag: "Measured",
  bytes: Bytes.make(bytes),
  complete: true,
});
