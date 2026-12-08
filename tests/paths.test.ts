// Paths as text: containment by whole segments, and the home folder as `~`.
// A folder sharing a prefix with another (`/a` and `/ab`) is never inside
// it; the inclusive and strict forms differ only at the root itself.
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { describe, test } from "vitest";
import { array, assert as check, constantFrom, property } from "fast-check";
import { Schema } from "effect";
import { basename, isAbsolute, normalize } from "node:path";
import { expandTilde } from "../src/domain/config.ts";
import {
  isAtOrUnder,
  isStrictlyUnder,
  lastSegment,
  overlaps,
  PathText,
  tilde,
} from "../src/domain/paths.ts";
import { AbsolutePath } from "../src/domain/primitives.ts";
import { depthBelow } from "../src/system/sizeTree.ts";
import { short } from "../src/text/describe.ts";
import { HOME } from "./support/constants.ts";

describe("containment", () => {
  test("a path is at or under itself, never strictly under itself", () => {
    assert.equal(isAtOrUnder("/a", "/a"), true);
    assert.equal(isStrictlyUnder("/a", "/a"), false);
  });

  test("a folder below the root is under it both ways", () => {
    assert.equal(isAtOrUnder("/a/b", "/a"), true);
    assert.equal(isStrictlyUnder("/a/b/c", "/a"), true);
  });

  test("a sibling sharing the root's prefix is not under it", () => {
    assert.equal(isAtOrUnder("/ab", "/a"), false);
    assert.equal(isStrictlyUnder("/ab/c", "/a"), false);
  });

  test("the parent is not under its child", () => {
    assert.equal(isAtOrUnder("/a", "/a/b"), false);
    assert.equal(isStrictlyUnder("/a", "/a/b"), false);
  });

  test("overlaps is symmetric and holds for nesting, not for siblings", () => {
    assert.equal(overlaps("/a", "/a/b"), true);
    assert.equal(overlaps("/a/b", "/a"), true);
    assert.equal(overlaps("/a", "/a"), true);
    assert.equal(overlaps("/a", "/ab"), false);
    assert.equal(overlaps("/a/b", "/a/c"), false);
  });

  test("strictly under is at-or-under less the root itself", () => {
    const segment = constantFrom("a", "ab", "b", "a.b", "..a", ".a");
    const path = array(segment, { minLength: 1, maxLength: 4 }).map((s) => `/${s.join("/")}`);
    check(
      property(path, path, (one, root) => {
        assert.equal(isStrictlyUnder(one, root), isAtOrUnder(one, root) && one !== root);
        assert.equal(overlaps(one, root), overlaps(root, one));
        assert.equal(depthBelow(root, one) !== null, isStrictlyUnder(one, root));
      }),
    );
  });

  test("a folder whose name starts with two dots is below its parent", () => {
    assert.equal(depthBelow("/a", "/a/..cache"), 1);
    assert.equal(depthBelow("/a", "/a/..cache/x"), 2);
    assert.equal(depthBelow("/a/b", "/a"), null);
  });
});

describe("the home folder as ~", () => {
  test("a path in the home folder is written from ~", () => {
    assert.equal(tilde(`${HOME}/Code/x`, HOME), "~/Code/x");
    assert.equal(tilde(HOME, HOME), "~");
  });

  test("a folder that only shares the home folder's prefix keeps its path", () => {
    assert.equal(tilde("/Users/testother/x", HOME), "/Users/testother/x");
    assert.equal(tilde("/Users/testother", HOME), "/Users/testother");
  });

  test("a path outside the home folder keeps its path", () => {
    assert.equal(tilde("/Applications/X.app", HOME), "/Applications/X.app");
  });

  test("steps in words shorten only paths really in the home folder", () => {
    const home = homedir();
    assert.equal(short(`${home}/Code`), "~/Code");
    assert.equal(short(`${home}other/Code`), `${home}other/Code`);
  });

  test("~/ resolves against the home folder and round-trips", () => {
    assert.equal(expandTilde("~/Code/x", HOME), `${HOME}/Code/x`);
    assert.equal(tilde(expandTilde("~/Code/x", HOME), HOME), "~/Code/x");
  });

  test("only a leading ~/ is expanded", () => {
    assert.equal(expandTilde("/opt/~/x", HOME), "/opt/~/x");
    assert.equal(expandTilde("~other/x", HOME), "~other/x");
  });
});

describe("path text in config.json", () => {
  const isPathText = Schema.is(PathText);

  test("accepts absolute paths and paths from ~/", () => {
    assert.equal(isPathText("/Users/test/x"), true);
    assert.equal(isPathText("~/x"), true);
  });

  test("refuses relative paths and other users' homes", () => {
    assert.equal(isPathText("x/y"), false);
    assert.equal(isPathText("~other/x"), false);
    assert.equal(isPathText("~"), false);
  });
});

const asNodeSays = (text: string) =>
  isAbsolute(text) && normalize(text) === text && (text === "/" || !text.endsWith("/"));

// AbsolutePath and lastSegment need no Node (the plugin's window decodes
// with them); they must agree with Node's own path functions.
describe("normalised absolute paths without Node", () => {
  const isAbsolutePath = Schema.is(AbsolutePath);
  const segment = constantFrom("a", "bb", ".", "..", "", "~", "x.app", " ");
  const pathText = array(segment, { maxLength: 6 }).map((parts) => parts.join("/"));

  test("AbsolutePath accepts exactly what POSIX normalize leaves alone, from the root", () => {
    check(
      property(pathText, (text) => {
        assert.equal(isAbsolutePath(text), asNodeSays(text), text);
        assert.equal(isAbsolutePath(`/${text}`), asNodeSays(`/${text}`), `/${text}`);
      }),
    );
  });

  test("the last segment of an AbsolutePath is its basename", () => {
    check(
      property(pathText, (text) => {
        const path = `/${text}`;
        if (isAbsolutePath(path)) assert.equal(lastSegment(path), basename(path));
      }),
    );
  });
});
