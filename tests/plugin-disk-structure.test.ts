// The Disk panel has one primary action, in its bottom bar (owner decision 2026-12-06): no other
// component of the panel draws a primary-looking button, the bar draws what its model says
// (tests/plugin-disk-bar.test.ts), and the annex's only control is an app row's own Close.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, test } from "vitest";

// ---- the panel's structure ---------------------------------------------------------------------

const GUI = join(import.meta.dirname, "../plugin/src/gui");
const walk = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
// The Disk panel: disk.tsx and everything under disk/.
const panelFiles = walk(join(GUI, "disk"))
  .concat([join(GUI, "disk.tsx")])
  .filter((file) => file.endsWith(".tsx"))
  .map((file) => ({ file: relative(GUI, file), text: readFileSync(file, "utf8") }));

describe("the panel's one primary action", () => {
  test("no component of the panel draws a primary-looking button; the bar draws what its model says", () => {
    const offenders = panelFiles
      .filter((source) => /contrast|variant="submit"|variant="danger"/.test(source.text))
      .map((source) => source.file);
    assert.deepEqual(offenders, []);
    const bar = panelFiles.find((source) => source.file === "disk/DockBar.tsx");
    assert.match(bar?.text ?? "", /variant=\{props\.button\.look\}/);
  });

  test("the annex's one control is an app row's Close", () => {
    const annex = panelFiles.find((source) => source.file === "disk/Annex.tsx")?.text ?? "";
    assert.equal([...annex.matchAll(/<(Button|IconButton)\b/g)].length, 1);
    assert.match(
      annex,
      /<Button size="small" variant="neutral" onClick=\{\(\) => props\.onClose\(\)\}>\s*Close\s*<\/Button>/,
    );
  });
});
