import {
  createMcpHandler, hostHeaderValidationResponse, originValidationResponse,
  localhostAllowedHostnames, localhostAllowedOrigins,
  type AuthInfo, type McpHttpHandler, type PerRequestResponseMode,
} from "@modelcontextprotocol/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { pipeline } from "node:stream/promises";
import { redact } from "plaky115";
import { buildServer, type ServerOptions } from "./index.js";
import { UsageError } from "./modes.js";
import { mountedTools } from "./scopes.js";

export const DEFAULT_MCP_HTTP_MAX_BODY_BYTES = 4 * 1024 * 1024;
export const MAX_MCP_HTTP_BODY_BYTES = 35 * 1024 * 1024;
export const MCP_HTTP_SHUTDOWN_GRACE_MS = 10_000;
export const MCP_HTTP_REFUSED_BODY_DISCARD_BYTES = 64 * 1024 * 1024;
export const MCP_HTTP_REFUSED_BODY_DISCARD_MS = 30_000;

export type HttpHandlerOptions = ServerOptions & {
  path?: string;
  allowedHostnames?: readonly string[];
  allowedOrigins?: readonly string[];
  authToken?: string;
  tokenVerifier?: (token: string, request: Request) => Promise<AuthInfo | undefined>;
  allowUnauthenticatedLocalhost?: boolean;
  maxRequestBodySize?: number;
  responseMode?: PerRequestResponseMode;
};
export type HttpServerOptions = HttpHandlerOptions & { host?: string; port?: number; allowRemoteBind?: boolean };
export type PlakyHttpHandler = {
  fetch: (request: Request) => Promise<Response>;
  close: McpHttpHandler["close"];
};
export type PlakyHttpServer = {
  url: string;
  host: string;
  port: number;
  path: string;
  close: () => Promise<void>;
};

const securityHeaders = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

// Requests that passed the route, Host, Origin and authentication checks of a handler created here. When one of
// these is refused while its body is still arriving, the listener discards the rest of the body, and only then.
const admitted = new WeakSet<Request>();
// The connections whose served request was admitted, and so may be owed the receipt of a write.
const admittedSockets = new WeakSet<Duplex>();
// What was dropped on a connection and since when. The body of a refused request and what arrives while the
// connection ends share MCP_HTTP_REFUSED_BODY_DISCARD_BYTES and MCP_HTTP_REFUSED_BODY_DISCARD_MS.
const discards = new WeakMap<Duplex, { since: number; bytes: number }>();

function hardened(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(securityHeaders)) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}

function rejection(status: number, error: string): Response {
  return Response.json({ error }, {
    status,
    headers: {
      ...securityHeaders,
      ...(status === 401 ? { "www-authenticate": "Bearer" } : {}),
      ...(status === 405 ? { allow: "POST" } : {}),
    },
  });
}

function endpointPath(path = "/mcp"): string {
  if (!path.startsWith("/") || path.startsWith("//") || /[\s\p{Cc}?#\\]/u.test(path) || path.includes("..") ||
      new URL(path, "http://localhost").pathname !== path) throw new UsageError("Invalid HTTP endpoint path.");
  return path;
}

function bodyLimit(size = DEFAULT_MCP_HTTP_MAX_BODY_BYTES): number {
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_MCP_HTTP_BODY_BYTES) {
    throw new RangeError("Invalid MCP HTTP request body limit.");
  }
  return size;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function authenticator(opts: HttpHandlerOptions, hosts: string[]) {
  const { authToken, tokenVerifier, allowUnauthenticatedLocalhost } = opts;
  const anonymous = allowUnauthenticatedLocalhost === true;
  if (Number(anonymous) + Number(authToken !== undefined) + Number(tokenVerifier !== undefined) !== 1) {
    throw new Error("Configure exactly one MCP HTTP authentication mode.");
  }
  if (anonymous && hosts.some(host => !localhostAllowedHostnames().includes(host))) {
    throw new Error("Unauthenticated MCP HTTP requires loopback hostnames.");
  }
  if (authToken !== undefined && (typeof authToken !== "string" || authToken.length < 16 ||
      /[^\x21-\x7e]|,/u.test(authToken) || timingSafeEqual(digest(authToken), digest(opts.apiKey)))) {
    throw new Error("Invalid MCP HTTP bearer token.");
  }
  if (tokenVerifier !== undefined && typeof tokenVerifier !== "function") throw new Error("Invalid MCP HTTP token verifier.");
  const expected = authToken === undefined ? undefined : digest(authToken);
  const scopes = [...opts.scopes];
  return async (request: Request): Promise<AuthInfo | Response | undefined> => {
    if (anonymous) return undefined;
    const token = /^Bearer ([\x21-\x7e]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    if (token && !token.includes(",")) {
      if (expected && timingSafeEqual(expected, digest(token))) return { token, clientId: "plaky115-http", scopes: [...scopes] };
      if (tokenVerifier) {
        try {
          const info = await whileLive(request.signal, () => tokenVerifier(token, request));
          if (info) return info;
        } catch {
          return rejection(401, "Unauthorized");
        }
      }
    }
    return rejection(401, "Unauthorized");
  };
}

// A verifier that never settles is awaited only while its request is live, so the exchange of a caller that has
// gone ends here and is not held until shutdown. The abort promise exists only once the verifier has returned and
// is always raced: made earlier, a verifier that throws would leave it unobserved, and a later abort would reject
// it with nothing to handle that, which ends the process. A verifier may abort the signal itself, so it is checked
// again before the listener is added, and the listener never outlives the answer.
async function whileLive<T>(signal: AbortSignal, verify: () => T | PromiseLike<T>): Promise<T> {
  signal.throwIfAborted();
  const verdict = Promise.resolve(verify());
  let leave = (): void => undefined;
  const gone = new Promise<never>((_, reject) => {
    leave = () => reject(signal.reason);
    if (signal.aborted) leave();
    else signal.addEventListener("abort", leave, { once: true });
  });
  return Promise.race([verdict, gone]).finally(() => signal.removeEventListener("abort", leave));
}

function validAuthority(host: string | null): boolean {
  return host !== null && /^(?:[a-z0-9.-]+|\[[\da-f:.]+\])(?::\d+)?$/i.test(host) && URL.canParse(`http://${host}`);
}

export function createPlakyHttpHandler(opts: HttpHandlerOptions): PlakyHttpHandler {
  const path = endpointPath(opts.path);
  // buildServer runs once per request. A selection that mounts no tool fails here, before a listener exists.
  mountedTools(opts.mode, opts.scopes);
  const hosts = (opts.allowedHostnames ?? localhostAllowedHostnames()).map(host => isIP(host) === 6 ? `[${host}]` : host);
  const origins = [...(opts.allowedOrigins ?? localhostAllowedOrigins())];
  const authenticate = authenticator(opts, hosts);
  const serverOptions: ServerOptions = {
    apiKey: opts.apiKey, mode: opts.mode, scopes: [...opts.scopes],
    ...(opts.serverURL === undefined ? {} : { serverURL: opts.serverURL }),
  };
  const maxRequestBodySize = bodyLimit(opts.maxRequestBodySize);
  const responseMode = opts.responseMode ?? "auto";
  if (!["auto", "sse", "json"].includes(responseMode)) throw new UsageError("Invalid HTTP response mode.");
  const handler = createMcpHandler(() => buildServer(serverOptions).server, {
    legacy: "reject", maxRequestBodySize, responseMode,
  });

  return {
    close: handler.close,
    async fetch(request) {
      try {
        const url = new URL(request.url);
        if (url.href !== url.origin + path) return rejection(404, "Not found");
        if (!validAuthority(request.headers.get("host")) || hostHeaderValidationResponse(request, hosts)) {
          return rejection(403, "Forbidden");
        }
        const origin = request.headers.get("origin");
        if (origin !== null) {
          if (!/^https?:\/\//i.test(origin) || !URL.canParse(origin) || new URL(origin).origin !== origin) {
            return rejection(403, "Forbidden");
          }
          const allowed = origins.includes(origin) ? [new URL(origin).hostname] : origins;
          if (originValidationResponse(request, allowed)) return rejection(403, "Forbidden");
        }
        const authInfo = await authenticate(request);
        if (authInfo instanceof Response) return authInfo;
        admitted.add(request);
        if (Number(request.headers.get("content-length")) > maxRequestBodySize) return rejection(413, "Payload too large");
        return hardened(await handler.fetch(request, authInfo ? { authInfo } : {}));
      } catch {
        return rejection(500, "Internal server error");
      }
    },
  };
}

function boundedBody(req: IncomingMessage, limit: number, onOverflow: () => void): ReadableStream<Uint8Array> {
  const chunks = req.iterator({ destroyOnReturn: false });
  let bytes = 0;
  return new ReadableStream({
    async pull(controller) {
      const { value, done } = await chunks.next();
      if (done) {
        controller.close();
        return;
      }
      bytes += value.length;
      if (bytes > limit) {
        onOverflow();
        controller.error(new RangeError("Payload too large"));
        await chunks.return?.();
      } else {
        controller.enqueue(value);
      }
    },
    async cancel() { await chunks.return?.(); },
  }, { highWaterMark: 0 });
}

async function sendResponse(res: ServerResponse, response: Response): Promise<void> {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.flushHeaders();
  if (response.body) await pipeline(response.body, res);
  else res.end();
}

type NodeExchange = { response: Response; discard: boolean };

async function dispatchNodeRequest(
  req: IncomingMessage, signal: AbortSignal, handler: PlakyHttpHandler, path: string, limit: number,
): Promise<NodeExchange> {
  const refused = (status: number, error: string): NodeExchange => ({ response: rejection(status, error), discard: false });
  if (req.url !== path) return refused(404, "Not found");
  if (!validAuthority(req.headers.host ?? null)) return refused(403, "Forbidden");
  const declaredTooLarge = Number(req.headers["content-length"]) > limit;

  const headers = new Headers();
  for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
  const method = req.method ?? "GET";
  if (/^(?:CONNECT|TRACE|TRACK)$/i.test(method)) {
    return declaredTooLarge ? refused(413, "Payload too large") : refused(405, "Method not allowed");
  }
  const hasBody = method !== "GET" && method !== "HEAD";
  if (!declaredTooLarge && !hasBody && (headers.has("transfer-encoding") || Number(headers.get("content-length")) > 0)) {
    return refused(400, "Unexpected request body");
  }
  let overflow = false;
  // A request that declares too large a body is answered 413 whatever the handler says. The handler still sees
  // its headers, never its body, and its Host, Origin and authentication checks decide whether the body the
  // caller keeps sending is discarded or the connection closes at once.
  const init = {
    method, headers, signal,
    ...(hasBody && !declaredTooLarge ? { body: boundedBody(req, limit, () => { overflow = true; }), duplex: "half" } : {}),
  };
  const request = new Request(`http://${req.headers.host}${path}`, init);
  // request.signal follows `signal` only while the request is reachable, and a handler step that never settles
  // keeps nothing reachable. Held from `signal` until the handler has answered, the request is still told when
  // its connection closes.
  const held = () => request;
  signal.addEventListener("abort", held);
  const answer = await handler.fetch(request).finally(() => signal.removeEventListener("abort", held));
  const response = declaredTooLarge || overflow ? rejection(413, "Payload too large") : answer;
  // The handler refuses a method other than POST and a media type other than JSON from the headers, with the body
  // unread, and reads a body it serves to its end. A refusal is short and complete, so it can be written whole.
  if (admitted.has(request)) admittedSockets.add(req.socket);
  return { response, discard: response.status >= 400 && admitted.has(request) };
}

// Closing a connection under an upload resets it, and the reset can reach the caller before it has read the
// response. The caller of this function has written the whole response and left it open. The rest of the request
// body is read and dropped, never buffered, until it ends, the connection closes,
// MCP_HTTP_REFUSED_BODY_DISCARD_BYTES were dropped or MCP_HTTP_REFUSED_BODY_DISCARD_MS passed. Ending the response
// then closes the connection. The open response keeps the connection claimed, so a request parsed behind the
// body is refused as pipelined.
function discardRequestBody(req: IncomingMessage, res: ServerResponse): void {
  const release = boundedDiscard(req.socket, finish);
  function finish(): void {
    release();
    req.off("data", release.count).off("end", finish).pause();
    res.off("close", finish);
    if (!res.destroyed) res.end();
  }
  if (req.destroyed || req.readableEnded || res.destroyed) return finish();
  res.once("close", finish);
  req.on("data", release.count).once("end", finish).resume();
}

// Calls `expired` once when the bounds of a discard are reached on this connection, unless it is released first.
function boundedDiscard(socket: Duplex, expired: () => void): (() => void) & { count: (chunk: Buffer) => void } {
  const state = discards.get(socket) ?? { since: performance.now(), bytes: 0 };
  discards.set(socket, state);
  const timer = setTimeout(expired, Math.max(0, MCP_HTTP_REFUSED_BODY_DISCARD_MS - Math.floor(performance.now() - state.since)));
  return Object.assign(() => { clearTimeout(timer); }, {
    count: (chunk: Buffer) => {
      state.bytes += chunk.length;
      if (state.bytes > MCP_HTTP_REFUSED_BODY_DISCARD_BYTES) expired();
    },
  });
}

async function serveRequest(
  req: IncomingMessage, res: ServerResponse, handler: PlakyHttpHandler, path: string, limit: number,
): Promise<void> {
  const controller = new AbortController();
  res.on("close", () => { if (!res.writableEnded) controller.abort(); });
  try {
    const { response, discard } = await dispatchNodeRequest(req, controller.signal, handler, path, limit);
    const unfinished = !req.complete || response.status === 413;
    if (unfinished) res.setHeader("connection", "close");
    if (discard && unfinished) {
      const body = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, { ...Object.fromEntries(response.headers), "content-length": body.length });
      res.write(body);
      // Writing the body of a response to HEAD sends nothing, the headers included.
      res.flushHeaders();
      discardRequestBody(req, res);
    } else {
      await sendResponse(res, response);
    }
  } catch {
    if (!res.headersSent && !res.destroyed) await sendResponse(res, rejection(500, "Internal server error"));
    else res.destroy();
  }
}

export async function startPlakyHttpServer(opts: HttpServerOptions): Promise<PlakyHttpServer> {
  const host = opts.host ?? "127.0.0.1";
  const port = opts.port ?? 3115;
  const path = endpointPath(opts.path);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError("Invalid HTTP port.");
  if (!["127.0.0.1", "::1", "localhost"].includes(host)) {
    if (!host || opts.allowRemoteBind !== true || !opts.allowedHostnames?.length || opts.allowUnauthenticatedLocalhost ||
        !(opts.tokenVerifier || (opts.authToken?.length ?? 0) >= 32)) {
      throw new Error("Remote MCP HTTP requires explicit bind permission, allowed hostnames and strong authentication.");
    }
  }
  const limit = bodyLimit(opts.maxRequestBodySize);
  const handler = createPlakyHttpHandler(opts);
  const connections = new Set<Socket>();
  const draining = new Set<Promise<void>>();
  const listening = new Set<Promise<void>>();
  // A connection carries one exchange at a time. Node emits a pipelined request while the response ahead of it
  // still owns the socket and can close it, which would drop the response of a write that was already dispatched.
  // `outstanding` holds the last exchange started on each connection until its response closes, and whether it
  // is served or was refused; `faulted` marks a connection to end once a response on it has closed, `refused` one
  // whose further bytes are no longer parsed, and `ending` one that endConnection was called for.
  const outstanding = new WeakMap<Duplex, { req: IncomingMessage; res: ServerResponse; served: boolean }>();
  const faulted = new WeakSet<Duplex>();
  const refused = new WeakSet<Duplex>();
  const ending = new WeakSet<Duplex>();
  const claim = (req: IncomingMessage, res: ServerResponse): boolean => {
    const { socket } = req;
    const served = socket.writable && !outstanding.has(socket);
    if (served) admittedSockets.delete(socket);
    outstanding.set(socket, { req, res, served });
    res.once("close", () => {
      if (outstanding.get(socket)?.res === res) outstanding.delete(socket);
      if (faulted.has(socket)) endConnection(socket);
    });
    return served;
  };
  // Ends a connection after a last response, on a timeout, and behind bytes that are no request. A shutdown, a CONNECT
  // and the end of the caller's side behind an owed response do not lead here. A socket closed while it receives is reset, and the reset
  // discards the responses its caller has not read yet, the receipt of a write among them. So this side ends behind
  // the responses, and what an admitted caller still sends is read and dropped until it closes or the bounds of a
  // discard are reached. Any other caller is owed nothing, and its connection closes as soon as what was written
  // to it has left.
  const endConnection = (socket: Socket): void => {
    if (socket.destroyed || ending.has(socket)) return;
    ending.add(socket);
    const release = boundedDiscard(socket, () => socket.destroy());
    const closed = new Promise<void>(resolve => {
      socket.once("close", () => { release(); draining.delete(closed); resolve(); });
    });
    ignoreRest(socket);
    if (!admittedSockets.has(socket)) return void socket.end(() => socket.destroy());
    socket.on("data", release.count);
    draining.add(closed);
    socket.end();
  };
  // What follows on this connection is read and thrown away unparsed. Adding a listener makes Node hand its own
  // reads back to the socket.
  const ignoreRest = (socket: Socket): void => {
    if (refused.has(socket)) return;
    refused.add(socket);
    const parsers = socket.listeners("data") as ((chunk: Buffer) => void)[];
    socket.on("data", () => undefined);
    for (const parser of parsers) socket.off("data", parser);
  };
  // Refuses a request that was pipelined behind another, before any check. It is never served, and neither is
  // anything behind it, so the first refusal on a connection is its only one, and the bytes that follow are read
  // and thrown away unparsed. They have to be read: a connection that Node stops reading, because a body is left
  // unread or because the refusals queued on it are too large, does not report that its caller has gone, and the
  // call in flight would keep writing. The send may never settle, so nothing awaits it.
  const refuse = (req: IncomingMessage, res: ServerResponse, status: number, message: string): void => {
    const { socket } = req;
    if (refused.has(socket)) return;
    ignoreRest(socket);
    res.setHeader("connection", "close");
    void sendResponse(res, rejection(status, message)).catch(() => res.destroy());
  };
  const server = createServer({ requireHostHeader: false, headersTimeout: 15_000, requestTimeout: 120_000, keepAliveTimeout: 5_000 },
    (req, res) => {
      if (!claim(req, res)) return refuse(req, res, 400, "Pipelined requests are not supported");
      const closed = new Promise<void>(resolve => { res.once("close", resolve); });
      const exchange = serveRequest(req, res, handler, path, limit).catch(() => { res.destroy(); }).then(() => closed);
      const exchanges = req.headers["mcp-method"] === "subscriptions/listen" ? listening : draining;
      exchanges.add(exchange);
      void exchange.finally(() => exchanges.delete(exchange));
    });
  // node:http ends a connection through destroySoon after its last response.
  server.on("connection", (socket: Socket) => {
    socket.destroySoon = () => endConnection(socket);
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
  });
  server.on("timeout", endConnection);
  server.on("checkExpectation", (req, res) => {
    if (!claim(req, res)) return refuse(req, res, 417, "Expectation failed");
    res.setHeader("connection", "close");
    void sendResponse(res, rejection(417, "Expectation failed")).catch(() => res.destroy());
  });
  server.on("clientError", (_err, duplex) => {
    const socket = duplex as Socket;
    const last = outstanding.get(socket);
    // An error while the served request is still arriving belongs to that request, which has dispatched nothing,
    // and is answered at once. Any other error lies behind a response that is still owed: writing here would
    // precede that response and end the socket under it. When the error is that the caller's side ended inside a
    // message, the caller has gone, and the socket is ended as Node ends it when that side ends between messages:
    // a call in flight is aborted, and the bytes already written to the socket are still flushed.
    if (last && (!last.served || last.req.complete)) {
      if (socket.readableEnded) return socket.end();
      faulted.add(socket);
      return ignoreRest(socket);
    }
    // A response already written for this exchange is its only answer. That is the state while a refused body
    // is being discarded, and the connection ends without a second response.
    if (socket.writable && !last?.res.headersSent) {
      const headers = Object.entries(securityHeaders).map(([key, value]) => `${key}: ${value}`);
      socket.write(["HTTP/1.1 400 Bad Request", ...headers, "Connection: close", "Content-Length: 0", "", ""].join("\r\n"));
    }
    endConnection(socket);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => { server.off("error", reject); resolve(); });
    });
  } catch (error) {
    await handler.close();
    const code = (error as NodeJS.ErrnoException).code;
    throw Object.assign(new Error(redact(`MCP HTTP listen failed (${code ?? "unknown"}).`)), { code });
  }
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing MCP HTTP listening address.");
  const url = `http://${isIP(host) === 6 ? `[${host}]` : host}:${address.port}${path}`;
  async function drain(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>(resolve => { timer = setTimeout(resolve, MCP_HTTP_SHUTDOWN_GRACE_MS); });
    const settled = async (...exchanges: Set<Promise<void>>[]) => {
      while (exchanges.some(({ size }) => size > 0)) await Promise.all(exchanges.flatMap(some => [...some]));
    };
    for (const socket of connections) {
      if (outstanding.has(socket)) faulted.add(socket);
      else endConnection(socket);
    }
    await Promise.race([settled(draining), deadline]);
    await handler.close();
    await Promise.race([settled(draining, listening), deadline]);
    clearTimeout(timer);
    server.closeAllConnections();
  }
  let closing: Promise<void> | undefined;
  function close(): Promise<void> {
    return closing ??= Promise.all([
      new Promise<void>((resolve, reject) => {
        server.closeIdleConnections = () => undefined;
        server.close(error => error ? reject(error) : resolve());
      }),
      drain(),
    ]).then(() => undefined);
  }
  return { host, port: address.port, path, url, close };
}
