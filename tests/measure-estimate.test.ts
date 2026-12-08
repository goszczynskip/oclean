// How long the next measurement should take, and what the header says while
// one runs and after.
// ES1 before any measurement, nothing is expected.
// ES2 the estimate lies between the quickest and the slowest of the newest.
// ES3 only the newest ESTIMATE_FROM count, in any order.
// ES4 one unusually slow or quick measurement among the newest moves the
//     estimate no further than the others reach.
// MT1 with no estimate, the header says only how long it has run.
// MT2 with one, it says the estimate and how long it has run; past it, that
//     it takes longer than usual.
// MT3 "Measured … ago" never says younger as time goes on.
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { array, assert as check, integer, nat, property } from "fast-check";
import { ESTIMATE_FROM, expectedSeconds } from "../src/domain/measure.ts";
import { measuredAt } from "../plugin/src/gui/diskModel.ts";
import { aboutDuration, elapsed, measuringProgress } from "../plugin/src/gui/measureModel.ts";

const seconds = integer({ min: 0, max: 4 * 3600 });
const newest = array(seconds, { minLength: 1, maxLength: ESTIMATE_FROM });
const full = array(seconds, { minLength: ESTIMATE_FROM, maxLength: ESTIMATE_FROM });

// How old a text says the measurement is, in minutes (a lower bound).
const ageOf = (said: string) => {
  const units: ReadonlyArray<readonly [RegExp, number]> = [
    [/just now/, 0],
    [/(\d+) min ago/, 1],
    [/(\d+) h ago/, 60],
    [/today/, 0],
    [/yesterday/, 24 * 60],
    [/(\d+) days ago/, 24 * 60],
    [/(\d+) months ago/, 30 * 24 * 60],
    [/(\d+) years ago/, 365 * 24 * 60],
  ];
  for (const [pattern, minutes] of units) {
    const found = pattern.exec(said);
    if (found !== null) return Number(found[1] ?? 1) * minutes;
  }
  throw new Error(`no age in "${said}"`);
};

describe("the estimate of the next measurement", () => {
  test("ES1 before any measurement, nothing is expected", () => {
    assert.equal(expectedSeconds([]), null);
  });

  test("ES2 it lies between the quickest and the slowest of the newest", () => {
    check(
      property(newest, (durations) => {
        const expected = expectedSeconds(durations) ?? -1;
        return expected >= Math.min(...durations) && expected <= Math.max(...durations);
      }),
    );
  });

  test("ES3 only the newest count, in any order", () => {
    check(
      property(full, array(seconds), (recent, older) => {
        const shuffled = recent.toReversed();
        return (
          expectedSeconds([...recent, ...older]) === expectedSeconds(recent) &&
          expectedSeconds(shuffled) === expectedSeconds(recent)
        );
      }),
    );
  });

  test("ES4 one outlier moves it no further than the others reach", () => {
    const usual = array(seconds, { minLength: 2, maxLength: ESTIMATE_FROM - 1 });
    check(
      property(usual, seconds, nat(ESTIMATE_FROM - 1), (others, outlier, at) => {
        const durations = others.toSpliced(at % (others.length + 1), 0, outlier);
        const expected = expectedSeconds(durations) ?? -1;
        return expected >= Math.min(...others) && expected <= Math.max(...others);
      }),
    );
  });

  test("a typical history", () => {
    assert.equal(expectedSeconds([65, 112]), 89);
    assert.equal(expectedSeconds([240, 230, 900, 250, 245]), 245);
  });
});

describe("what the header says", () => {
  const ms = integer({ min: 0, max: 4 * 3600 * 1000 });

  test("MT1 with no estimate, only how long it has run", () => {
    check(property(ms, (ran) => measuringProgress(ran, null) === `${elapsed(ran)} so far`));
    assert.equal(measuringProgress(80_000, null), "1:20 so far");
  });

  test("MT2 the estimate and how long it has run; past it, longer than usual", () => {
    check(
      property(ms, integer({ min: 1, max: 4 * 3600 * 1000 }), (ran, expected) => {
        const said = measuringProgress(ran, expected);
        const soFar = said.endsWith(` · ${elapsed(ran)} so far`);
        return ran < expected
          ? soFar && said.startsWith(aboutDuration(expected))
          : soFar && said.startsWith("longer than the usual ");
      }),
    );
    assert.equal(measuringProgress(80_000, 240_000), "about 4 min · 1:20 so far");
    assert.equal(measuringProgress(310_000, 240_000), "longer than the usual 4 min · 5:10 so far");
  });

  test("MT3 Measured … ago never says younger as time goes on", () => {
    const later = integer({ min: 0, max: 3 * 365 * 86_400 });
    check(
      property(later, later, (a, b) => {
        const [sooner, after] = a <= b ? [a, b] : [b, a];
        return ageOf(measuredAt(0, sooner)) <= ageOf(measuredAt(0, after));
      }),
    );
  });
});
