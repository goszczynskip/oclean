// Keeps the GUI on its design system (plugin/src/gui/ui): colours and sizes
// are tokens (ui/tokens.ts) and appear nowhere else; inline styles only in
// the design system's primitives (a bar's width, a tooltip's place); every
// CSS class comes from the one stylesheet, is defined there once, is used,
// and is written out whole (never pieced together from a template).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, test } from "vitest";
import { uiCss } from "../plugin/src/gui/ui/css.ts";
import { prColor } from "../plugin/src/gui/ui/tokens.ts";

const GUI = join(import.meta.dirname, "../plugin/src/gui");
const TOKENS = "ui/tokens.ts";

const walk = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );

const sources = walk(GUI)
  .filter((file) => /\.tsx?$/.test(file))
  .map((file) => ({ file: relative(GUI, file), text: readFileSync(file, "utf8") }));

// Comments say "#42" and "4 px" freely; only code counts.
const code = (text: string) =>
  text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");

const offenders = (pattern: RegExp, allowed: (file: string) => boolean) =>
  sources
    .filter((source) => !allowed(source.file))
    .flatMap((source) =>
      [...code(source.text).matchAll(pattern)].map((match) => `${source.file}: ${match[0]}`),
    );

const COLOUR = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?!\d)|\b(?:rgba?|hsla?)\(/g;
const LENGTH = /\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw)\b/g;

// Class names in the stylesheet: every `.mc-…` in a selector.
const cssClasses = new Set([...uiCss.matchAll(/\.(mc-[\w-]+)/g)].map((match) => match[1] ?? ""));

// A rule whose selector is the class alone, `.mc-x {` or `.mc-x, …`.
const standalone = (name: string) =>
  [...uiCss.matchAll(/(?:^|[},])\s*([^{}]+)\{/g)]
    .flatMap((match) => (match[1] ?? "").split(","))
    .filter((selector) => selector.trim() === `.${name}`).length;

const usedClasses = new Set(
  sources.flatMap((source) =>
    source.file.startsWith("ui/css")
      ? []
      : [...code(source.text).matchAll(/\b(mc-[\w-]+)/g)].map((match) => match[1] ?? ""),
  ),
);

describe("the design system's guard", () => {
  test("colour literals live only in the tokens", () => {
    assert.deepEqual(
      offenders(COLOUR, (file) => file === TOKENS),
      [],
    );
  });

  test("lengths live only in the tokens", () => {
    assert.deepEqual(
      offenders(LENGTH, (file) => file === TOKENS || file === "ui/icons.ts"),
      [],
    );
  });

  test("inline styles only in the design system's primitives", () => {
    assert.deepEqual(
      offenders(/\bstyle=\{/g, (file) => file.startsWith("ui/")),
      [],
    );
  });

  test("no class name is pieced together from a template", () => {
    assert.deepEqual(
      offenders(/mc-[\w-]*\$\{|`[^`]*\bmc-[\w-]*-\$\{/g, (file) => file.startsWith("ui/css")),
      [],
    );
  });

  test("every class used is in the stylesheet, and every class there is used", () => {
    assert.deepEqual(
      [...usedClasses].filter((name) => !cssClasses.has(name)),
      [],
    );
    assert.deepEqual(
      [...cssClasses].filter((name) => !usedClasses.has(name)),
      [],
    );
  });

  test("each class has one rule of its own", () => {
    assert.deepEqual(
      [...cssClasses].filter((name) => standalone(name) > 1),
      [],
    );
  });

  test("the old stylesheet's prefix is gone", () => {
    assert.deepEqual(
      offenders(/\bmac-cleanup-[\w-]+/g, () => false),
      [],
    );
  });

  test("each pull request state takes GitHub's colour from the tokens", () => {
    for (const [state, colour] of Object.entries(prColor)) {
      assert.ok(uiCss.includes(`.mc-pr[data-state=${state}] { color: ${colour}; }`), state);
    }
  });
});
