// Measuring from the panel's header, as the owner does. The header's text says how old the
// measurement is, or while measuring, how long it should take and has taken; data-measuring says
// whether a measurement goes or its result is still being read.
import { setTimeout as sleep } from "node:timers/promises";
import { Schema } from "effect";
import type { Disk } from "./disk.ts";
import type { Page } from "./page.ts";

const WHEN = `document.querySelector("[data-measure-when]")`;

// What the header says of the measurement.
export const measureWhen = (page: Page) => page.eval(`${WHEN}?.textContent ?? ""`, Schema.String);

// No measurement goes, and the newest one is read.
const idle = (page: Page) => page.eval(`${WHEN}?.dataset.measuring === "false"`, Schema.Boolean);

// A category's dot pulses, or the header no longer says what it said before.
const started = async (page: Page, before: string) =>
  (await page.eval(
    `document.querySelector('[data-category][data-active="true"]') !== null`,
    Schema.Boolean,
  )) || (await measureWhen(page)) !== before;

// Clicks Measure until the measurement has started (a click while the panel
// still settles can go nowhere).
const startMeasuring = async (page: Page, before: string) => {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await page.click({ selector: "header button", text: "Measure" });
    for (let waited = 0; waited < 5_000; waited += 250) {
      if (await started(page, before)) return;
      await sleep(250);
    }
  }
  throw new Error("Measure did not start a measurement");
};

// Measures and waits for the new measurement and its items; returns what the
// header said while measuring (each different text once, not what it said
// before). `whileMeasuring` runs once, as the header first says it measures.
export const measure = async (
  disk: Disk,
  whileMeasuring?: () => Promise<void>,
  timeoutMs = 240_000,
) => {
  const { page } = disk;
  // Until the stored measurement is read the header's text is a placeholder.
  await page.waitFor(`(${WHEN}?.textContent ?? "") !== ""`, "the header's text", 30_000);
  const before = await measureWhen(page);
  await startMeasuring(page, before);
  const said = new Set<string>();
  const until = Date.now() + timeoutMs;
  for (;;) {
    const now = await measureWhen(page);
    if (now.startsWith("Measured") && (await idle(page))) break;
    if (Date.now() > until) throw new Error(`the measurement did not end: "${now}"`);
    if (now.startsWith("Measuring") && said.size === 0) await whileMeasuring?.();
    if (now !== "" && now !== before) said.add(now);
    await sleep(200);
  }
  await disk.settledFooter();
  return [...said];
};
