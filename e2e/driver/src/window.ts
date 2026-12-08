// The app provides Electron at runtime, and its types are not installed: typed here.
import { Data, Effect, Match } from "effect";
import type { ConsoleMessage, InputEvent, Rect } from "./protocol.ts";

export class DriverFailed extends Data.TaggedError("DriverFailed")<{
  readonly status: number;
  readonly message: string;
}> {}

interface NativeImage {
  readonly toPNG: () => Uint8Array;
  readonly getSize: () => { readonly width: number; readonly height: number };
  readonly resize: (options: { readonly width: number; readonly quality: string }) => NativeImage;
}

interface ConsoleEvent {
  readonly level: ConsoleMessage["level"];
  readonly message: string;
  readonly sourceId: string;
  readonly lineNumber: number;
}

interface WebContents {
  readonly getURL: () => string;
  readonly capturePage: (rect?: Rect) => Promise<NativeImage>;
  readonly executeJavaScript: (code: string, userGesture: boolean) => Promise<unknown>;
  readonly sendInputEvent: (event: Readonly<Record<string, unknown>>) => void;
  readonly insertText: (text: string) => Promise<void>;
  readonly on: (event: "console-message", listener: (event: ConsoleEvent) => void) => void;
}

export interface AppWindow {
  readonly id: number;
  readonly webContents: WebContents;
  readonly isDestroyed: () => boolean;
  readonly setContentSize: (width: number, height: number) => void;
  readonly getContentSize: () => ReadonlyArray<number>;
}

const failed = (message: string) => (cause: unknown) =>
  new DriverFailed({ status: 500, message: `${message}: ${String(cause)}` });

export const evaluate = (window: AppWindow, expression: string) =>
  Effect.tryPromise({
    try: () => window.webContents.executeJavaScript(expression, true),
    catch: failed("the page threw"),
  });

// The page or a rectangle of it, `scale` image pixels per CSS pixel.
export const capture = (window: AppWindow, rect: Rect | undefined, scale: number) =>
  Effect.tryPromise({
    try: async () => {
      const image = await window.webContents.capturePage(rect);
      const cssWidth = rect?.width ?? window.getContentSize()[0] ?? image.getSize().width;
      const width = Math.max(1, Math.round(cssWidth * scale));
      const sized =
        image.getSize().width === width ? image : image.resize({ width, quality: "best" });
      return sized.toPNG();
    },
    catch: failed("capturePage failed"),
  });

const mouse = (type: string, x: number, y: number, button = "left") => ({
  type,
  x: Math.round(x),
  y: Math.round(y),
  button,
  clickCount: 1,
});

// One input event as Electron's sendInputEvent takes it.
const send = (window: AppWindow, event: InputEvent) => {
  const contents = window.webContents;
  const input = (one: Readonly<Record<string, unknown>>) =>
    Effect.sync(() => contents.sendInputEvent(one));
  return Match.valueTags(event, {
    MouseMove: ({ x, y }) => input(mouse("mouseMove", x, y)),
    MouseDown: ({ x, y, button }) => input(mouse("mouseDown", x, y, button)),
    MouseUp: ({ x, y, button }) => input(mouse("mouseUp", x, y, button)),
    Wheel: ({ x, y, deltaX, deltaY }) => input({ type: "mouseWheel", x, y, deltaX, deltaY }),
    Key: ({ key }) =>
      input({ type: "keyDown", keyCode: key }).pipe(
        Effect.andThen(input({ type: "keyUp", keyCode: key })),
      ),
    Text: ({ text }) =>
      Effect.tryPromise({
        try: () => contents.insertText(text),
        catch: failed("insertText failed"),
      }),
  });
};

export const sendAll = (window: AppWindow, events: ReadonlyArray<InputEvent>) =>
  Effect.forEach(events, (event) => send(window, event), { discard: true });
