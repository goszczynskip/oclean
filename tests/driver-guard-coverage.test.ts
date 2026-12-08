// Law GD1 (tests/support/guardStops.ts) reaches every driver: each registered driver has exactly one
// test file that calls guardCoverage on it, and that file checks, when it ends, that every action
// kind the driver declares had its guards failed one by one through the driver's verify.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { test } from "vitest";
import { Drivers } from "../src/engine/registry.ts";

const ROOT = join(import.meta.dirname, "..");

const registered = () =>
  Effect.runSync(
    Effect.gen(function* () {
      return (yield* Drivers).all.map((driver) => driver.id as string);
    }).pipe(Effect.provide(Drivers.forPlatform("darwin"))),
  );

// The registry's own table: `<manifest id>: <the driver's export>,`.
const exportsById = (): ReadonlyMap<string, string> => {
  const source = readFileSync(join(ROOT, "src/engine/registry.ts"), "utf8");
  const table = source.slice(
    source.indexOf("const byId"),
    source.indexOf("};", source.indexOf("const byId")),
  );
  return new Map(
    [...table.matchAll(/^\s+(\w+): (\w+Driver),$/gmu)].map((hit) => [hit[1] ?? "", hit[2] ?? ""]),
  );
};

// Each test file's guardCoverage(<driver>) calls.
const coverageCalls = (): ReadonlyArray<{ readonly file: string; readonly driver: string }> =>
  readdirSync(join(ROOT, "tests"))
    .filter((name) => name.endsWith(".test.ts"))
    .flatMap((name) =>
      [...readFileSync(join(ROOT, "tests", name), "utf8").matchAll(/guardCoverage\((\w+)\)/gu)].map(
        (hit) => ({ file: name, driver: hit[1] ?? "" }),
      ),
    );

test("every registered driver has its guards failed in exactly one test file", () => {
  const names = exportsById();
  const calls = coverageCalls();
  const ids = registered();
  assert.equal(names.size, ids.length, "the registry table lists every registered driver");
  const missing = ids.flatMap((id) => {
    const name = names.get(id);
    const files = calls.filter((call) => call.driver === name).map((call) => call.file);
    return files.length === 1
      ? []
      : [`${id} (${name ?? "?"}): ${files.length} files ${files.join(", ")}`];
  });
  assert.deepEqual(missing, []);
});
