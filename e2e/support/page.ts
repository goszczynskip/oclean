// Each scenario writes to e2e/artifacts/<scenario>/ (emptied when it starts, ignored by git):
// <name>.png screenshots, timeout-N.png (the window when a wait timed out), console.json (the
// renderer's console) and app.log. The assertions check geometry and state, not all a person sees.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Schema } from "effect";
import {
  ConsoleMessage,
  Health,
  type InputEvent,
  Rect,
  TOKEN_HEADER,
} from "../driver/src/protocol.ts";
import { describe, HELPERS, type Target, withTarget } from "./locate.ts";

export type { Target } from "./locate.ts";

export interface Driver {
  readonly port: number;
  readonly token: string;
}

const Evaluated = Schema.Struct({ value: Schema.Unknown });
const ConsoleList = Schema.Array(ConsoleMessage);

export class Page {
  // Every console message read so far, for the scenario's checks.
  readonly console: Array<ConsoleMessage> = [];
  readonly driver: Driver;
  readonly artifacts: string;
  private timeouts = 0;

  constructor(driver: Driver, artifacts: string) {
    this.driver = driver;
    this.artifacts = artifacts;
  }

  private async request(path: string, body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${this.driver.port}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { [TOKEN_HEADER]: this.driver.token },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok)
      throw new Error(`driver ${path}: ${response.status} ${await response.text()}`);
    return response;
  }

  async health() {
    const response = await this.request("/health");
    return Schema.decodeUnknownSync(Health)(await response.json());
  }

  // What `expression` returns in the page, decoded with `schema`.
  async eval<S extends Schema.Codec<unknown, unknown>>(expression: string, schema: S) {
    const response = await this.request("/eval", { expression });
    const { value } = Schema.decodeUnknownSync(Evaluated)(await response.json());
    return Schema.decodeUnknownSync(schema)(value);
  }

  // Waits until `expression` is truthy in the page; on a time-out, the
  // window as it was is saved as timeout-<n>.png.
  async waitFor(expression: string, what: string, timeoutMs = 20_000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (await this.eval(`Boolean(${expression})`, Schema.Boolean)) return;
      await sleep(250);
    }
    this.timeouts += 1;
    const shot = await this.screenshot(`timeout-${this.timeouts}`).catch(() => "none");
    // A hidden page (the window covered or minimised) polls nothing by design: say whether it was.
    const page = await this.eval(
      `document.visibilityState + (document.hasFocus() ? ", focused" : ", not focused")`,
      Schema.String,
    ).catch(() => "unknown");
    throw new Error(`timed out after ${timeoutMs} ms waiting for ${what} (${shot}; page ${page})`);
  }

  async exists(target: Target) {
    return this.eval(withTarget(target, "return h.find(t) !== null;"), Schema.Boolean);
  }

  async waitForTarget(target: Target, timeoutMs = 20_000) {
    await this.waitFor(
      withTarget(target, "return h.find(t) !== null;"),
      describe(target),
      timeoutMs,
    );
  }

  // Where the element is, in CSS pixels of the page.
  async rect(target: Target) {
    const found = await this.eval(
      withTarget(target, "const el = h.find(t); return el && h.rect(el);"),
      Schema.NullOr(Rect),
    );
    if (found === null) throw new Error(`no element ${describe(target)}`);
    return found;
  }

  async rects(target: Target) {
    return this.eval(withTarget(target, "return h.all(t).map(h.rect);"), Schema.Array(Rect));
  }

  async input(events: ReadonlyArray<InputEvent>) {
    await this.request("/input", { events });
  }

  // Scrolls the element into view unless a click at its centre reaches it
  // (outside its scrolling list, or under the panel's footer, it does not),
  // and says where it is then.
  async reveal(target: Target) {
    await this.eval(
      withTarget(
        target,
        `const el = h.find(t); const r = el?.getBoundingClientRect();
         const hit = r && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
         if (r && !(hit && (hit === el || el.contains(hit)))) el.scrollIntoView({ block: "center", behavior: "instant" });`,
      ),
      Schema.Unknown,
    );
    await sleep(150);
    return this.rect(target);
  }

  async hover(target: Target) {
    const box = await this.reveal(target);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await this.input([{ _tag: "MouseMove", x, y }]);
    return box;
  }

  // A real click at the element's centre (it is hovered first).
  async click(target: Target) {
    const box = await this.hover(target);
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await this.input([
      { _tag: "MouseDown", x, y, button: "left" },
      { _tag: "MouseUp", x, y, button: "left" },
    ]);
  }

  async key(key: string) {
    await this.input([{ _tag: "Key", key }]);
  }

  async setSize(width: number, height: number) {
    await this.request("/window", { width, height });
    await this.eval(HELPERS, Schema.Unknown);
  }

  // Saves a PNG of the window, or of a rectangle of it, and returns its path.
  async screenshot(name: string, rect?: Rect, scale = 1) {
    const response = await this.request("/screenshot", {
      scale,
      ...(rect === undefined ? {} : { rect: roundRect(rect) }),
    });
    await mkdir(this.artifacts, { recursive: true });
    const path = join(this.artifacts, `${name}.png`);
    await writeFile(path, Buffer.from(await response.arrayBuffer()));
    return path;
  }

  // The console messages since the last read, kept in `console` as well.
  async drainConsole() {
    const response = await this.request("/console");
    const messages = Schema.decodeUnknownSync(ConsoleList)(await response.json());
    this.console.push(...messages);
    return messages;
  }
}

const roundRect = (rect: Rect): Rect => ({
  x: Math.max(0, Math.floor(rect.x)),
  y: Math.max(0, Math.floor(rect.y)),
  width: Math.ceil(rect.width),
  height: Math.ceil(rect.height),
});
