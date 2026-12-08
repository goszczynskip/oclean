// The migrations in drizzle/ are the schema in src/store/schema*.ts: drizzle
// -kit, asked to generate into a copy of drizzle/, has nothing to write. A
// changed table, or a changed state shape in src/domain/machine.ts (the step
// table's CHECK constraints are written from it, src/store/checks.ts), fails
// this until `pnpm db:generate` runs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, describe, test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "oclean-drift-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const filesIn = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).toSorted();

// The files drizzle-kit adds to `out` (a migrations folder) for the schema.
const generatedInto = (out: string): ReadonlyArray<string> => {
  const before = new Set(filesIn(out));
  const config = join(work, `drizzle-${before.size}.config.ts`);
  writeFileSync(
    config,
    [
      `import { defineConfig } from "drizzle-kit";`,
      `export default defineConfig({`,
      `  dialect: "sqlite",`,
      `  schema: ["./src/store/schema.ts", "./src/store/schemaSurvey.ts"],`,
      // drizzle-kit reads `out` relative to the working directory only.
      `  out: ${JSON.stringify(relative(ROOT, out))},`,
      `});`,
    ].join("\n"),
  );
  execFileSync(join(ROOT, "node_modules/.bin/drizzle-kit"), ["generate", "--config", config], {
    cwd: ROOT,
    stdio: "pipe",
  });
  return filesIn(out).filter((file) => !before.has(file));
};

describe("the migrations", () => {
  test("are the schema: generating writes nothing", { timeout: 60_000 }, () => {
    const out = join(work, "current");
    cpSync(join(ROOT, "drizzle"), out, { recursive: true });
    assert.deepEqual(
      generatedInto(out),
      [],
      "the schema (or a state shape in src/domain/machine.ts) changed without a migration: run `pnpm db:generate --name <change>`",
    );
  });

  test("a schema the migrations lack makes one", { timeout: 60_000 }, () => {
    const out = join(work, "empty");
    mkdirSync(join(out, "meta"), { recursive: true });
    writeFileSync(
      join(out, "meta/_journal.json"),
      JSON.stringify({ version: "7", dialect: "sqlite", entries: [] }),
    );
    const made = generatedInto(out);
    assert.ok(
      made.some((file) => file.endsWith(".sql")),
      made.join(", "),
    );
  });
});
