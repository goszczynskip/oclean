// On 127.0.0.1; every request must carry the token.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Effect, Schema } from "effect";
import {
  type ConsoleMessage,
  EvalRequest,
  type Health,
  InputRequest,
  ScreenshotRequest,
  TOKEN_HEADER,
  WindowRequest,
} from "./protocol.ts";
import { type AppWindow, capture, DriverFailed, evaluate, sendAll } from "./window.ts";

export interface DriverPorts {
  readonly token: string;
  // The app's main window, if one is open.
  readonly window: () => AppWindow | undefined;
  // The console messages since the last call.
  readonly drainConsole: () => ReadonlyArray<ConsoleMessage>;
}

type Reply =
  | { readonly _tag: "Json"; readonly value: unknown }
  | { readonly _tag: "Png"; readonly bytes: Uint8Array };

const json = (value: unknown): Reply => ({ _tag: "Json", value });

const readBody = (request: IncomingMessage) =>
  Effect.tryPromise({
    try: async () => {
      const chunks: Array<Buffer> = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks).toString("utf8");
    },
    catch: (cause) => new DriverFailed({ status: 400, message: String(cause) }),
  });

const decodeBody = <S extends Schema.Codec<unknown, unknown>>(schema: S, body: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body).pipe(
    Effect.mapError((error) => new DriverFailed({ status: 400, message: error.message })),
  );

const windowOf = (ports: DriverPorts) => {
  const window = ports.window();
  return window === undefined
    ? Effect.fail(new DriverFailed({ status: 503, message: "no window is open" }))
    : Effect.succeed(window);
};

const health = (ports: DriverPorts): Health => {
  const window = ports.window();
  const [width, height] = window?.getContentSize() ?? [];
  return {
    windows: window === undefined ? 0 : 1,
    url: window?.webContents.getURL() ?? null,
    size: width === undefined || height === undefined ? null : { width, height },
  };
};

const posted = (ports: DriverPorts, path: string, body: string) =>
  Effect.gen(function* () {
    const window = yield* windowOf(ports);
    switch (path) {
      case "/eval": {
        const { expression } = yield* decodeBody(EvalRequest, body);
        return json({ value: (yield* evaluate(window, expression)) ?? null });
      }
      case "/screenshot": {
        const { rect, scale } = yield* decodeBody(ScreenshotRequest, body);
        return { _tag: "Png", bytes: yield* capture(window, rect, scale ?? 1) } satisfies Reply;
      }
      case "/input":
        yield* sendAll(window, (yield* decodeBody(InputRequest, body)).events);
        return json({});
      case "/window": {
        const { width, height } = yield* decodeBody(WindowRequest, body);
        window.setContentSize(Math.round(width), Math.round(height));
        return json(health(ports));
      }
      default:
        return yield* new DriverFailed({ status: 404, message: `no route ${path}` });
    }
  });

const route = (ports: DriverPorts, request: IncomingMessage) =>
  Effect.gen(function* () {
    if (request.headers[TOKEN_HEADER] !== ports.token) {
      return yield* new DriverFailed({ status: 401, message: "a wrong token" });
    }
    const path = request.url ?? "/";
    if (request.method === "GET" && path === "/health") return json(health(ports));
    if (request.method === "GET" && path === "/console") return json(ports.drainConsole());
    if (request.method !== "POST") {
      return yield* new DriverFailed({ status: 405, message: "GET /health, /console or POST" });
    }
    return yield* posted(ports, path, yield* readBody(request));
  });

const respond = (response: ServerResponse, reply: Reply) => {
  if (reply._tag === "Png") {
    response.writeHead(200, { "content-type": "image/png" });
    response.end(reply.bytes);
    return;
  }
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(reply.value));
};

const fail = (response: ServerResponse, error: DriverFailed) => {
  response.writeHead(error.status, { "content-type": "application/json" });
  response.end(JSON.stringify({ error: error.message }));
};

// Serves the API on 127.0.0.1:<port> until the returned close is called.
export const serve = (ports: DriverPorts, port: number) => {
  const server = createServer((request, response) => {
    void Effect.runPromise(
      route(ports, request).pipe(
        Effect.match({
          onSuccess: (reply) => respond(response, reply),
          onFailure: (error) => fail(response, error),
        }),
      ),
    );
  });
  server.listen(port, "127.0.0.1");
  return () => {
    server.close();
  };
};
