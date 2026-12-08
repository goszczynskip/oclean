// The plain property tests (fast-check outside an oracle) draw from the
// seed vitest.config.ts sets, as the oracles' random campaigns do; without
// one (`pnpm oracles:random`) they draw a fresh seed and fast-check prints it.
import { configureGlobal } from "fast-check";

const seed = process.env["ORACLE_SEED"];
if (seed !== undefined) configureGlobal({ seed: Number(seed) });
