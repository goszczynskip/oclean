// oxlint-disable no-redeclare -- a schema and its type share one name, as Effect does.
import { Schema } from "effect";

export const TOKEN_HEADER = "x-oclean-e2e-token";

// A rectangle in CSS pixels of the window's page.
export const Rect = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});
export type Rect = typeof Rect.Type;

// POST /eval: a JavaScript expression run in the window's page (it may be a
// promise); answers { value } with what it returned, as JSON.
export const EvalRequest = Schema.Struct({ expression: Schema.String });
export type EvalRequest = typeof EvalRequest.Type;

// POST /screenshot: the window's page, or a rectangle of it; a PNG, `scale`
// device pixels per CSS pixel (default 1), so screenshots are the same size
// on any display.
export const ScreenshotRequest = Schema.Struct({
  rect: Schema.optionalKey(Rect),
  scale: Schema.optionalKey(Schema.Number),
});
export type ScreenshotRequest = typeof ScreenshotRequest.Type;

const MouseButton = Schema.Literals(["left", "right", "middle"]);

// Input as a person gives it (Electron's sendInputEvent): the page sees real
// pointer and key events, so :hover, tooltips and focus behave as they do.
export const InputEvent = Schema.Union([
  Schema.TaggedStruct("MouseMove", { x: Schema.Number, y: Schema.Number }),
  Schema.TaggedStruct("MouseDown", { x: Schema.Number, y: Schema.Number, button: MouseButton }),
  Schema.TaggedStruct("MouseUp", { x: Schema.Number, y: Schema.Number, button: MouseButton }),
  Schema.TaggedStruct("Wheel", {
    x: Schema.Number,
    y: Schema.Number,
    deltaX: Schema.Number,
    deltaY: Schema.Number,
  }),
  // A key by its Electron accelerator name ("Escape", "Tab", "Enter", "a").
  Schema.TaggedStruct("Key", { key: Schema.String }),
  Schema.TaggedStruct("Text", { text: Schema.String }),
]);
export type InputEvent = typeof InputEvent.Type;

// POST /input: events sent one after another.
export const InputRequest = Schema.Struct({ events: Schema.Array(InputEvent) });
export type InputRequest = typeof InputRequest.Type;

// POST /window: the page's size in CSS pixels, so layouts are the same on
// any display.
export const WindowRequest = Schema.Struct({
  width: Schema.Number,
  height: Schema.Number,
});
export type WindowRequest = typeof WindowRequest.Type;

// A message the page wrote to its console, kept until read (GET /console).
export const ConsoleMessage = Schema.Struct({
  level: Schema.Literals(["debug", "info", "warning", "error"]),
  message: Schema.String,
  source: Schema.String,
  line: Schema.Number,
});
export type ConsoleMessage = typeof ConsoleMessage.Type;

export const Health = Schema.Struct({
  windows: Schema.Number,
  url: Schema.NullOr(Schema.String),
  size: Schema.NullOr(Schema.Struct({ width: Schema.Number, height: Schema.Number })),
});
export type Health = typeof Health.Type;
