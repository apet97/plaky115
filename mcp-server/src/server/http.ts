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

const admitted = new WeakSet<Request>();
const admittedSockets = new WeakSet<Duplex>();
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
  const init = {
    method, headers, signal,
    ...(hasBody && !declaredTooLarge ? { body: boundedBody(req, limit, () => { overflow = true; }), duplex: "half" } : {}),
  };
  const request = new Request(`http://${req.headers.host}${path}`, init);
  const held = () => request;
  signal.addEventListener("abort", held);
  const answer = await handler.fetch(request).finally(() => signal.removeEventListener("abort", held));
  const response = declaredTooLarge || overflow ? rejection(413, "Payload too large") : answer;
  if (admitted.has(request)) admittedSockets.add(req.socket);
  return { response, discard: response.status >= 400 && admitted.has(request) };
}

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
  const running = new Set<Promise<void>>();
  const draining = new Set<Promise<void>>();
  const listening = new Set<Promise<void>>();
  // node:http emits a pipelined request while the response ahead of it can still close the connection.
  const outstanding = new WeakMap<Duplex, { req: IncomingMessage; res: ServerResponse; served: boolean; owed: ServerResponse }>();
  const faulted = new WeakSet<Duplex>();
  const refused = new WeakSet<Duplex>();
  const ending = new WeakSet<Duplex>();
  const claim = (req: IncomingMessage, res: ServerResponse): boolean => {
    const { socket } = req;
    const last = outstanding.get(socket);
    const served = socket.writable && !last;
    if (served) admittedSockets.delete(socket);
    outstanding.set(socket, { req, res, served, owed: last?.owed ?? res });
    res.once("close", () => {
      if (outstanding.get(socket)?.res === res) outstanding.delete(socket);
      if (faulted.has(socket)) endConnection(socket);
    });
    return served;
  };
  // A socket closed while it receives is reset, and the reset discards what its caller has not read yet.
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
  const ignoreRest = (socket: Socket): void => {
    if (refused.has(socket)) return;
    refused.add(socket);
    const parsers = socket.listeners("data") as ((chunk: Buffer) => void)[];
    socket.on("data", () => undefined);
    for (const parser of parsers) socket.off("data", parser);
  };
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
      const exchanges = req.headers["mcp-method"] === "subscriptions/listen" ? listening : running;
      exchanges.add(exchange);
      void exchange.finally(() => exchanges.delete(exchange));
    });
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
    if (last && (!last.served || last.req.complete)) {
      if (socket.readableEnded) return socket.end();
      faulted.add(socket);
      return ignoreRest(socket);
    }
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
      const last = outstanding.get(socket);
      if (!last) endConnection(socket);
      else if (last.owed.writableEnded && !admittedSockets.has(socket)) socket.destroy();
      else faulted.add(socket);
    }
    await Promise.race([settled(running), deadline]);
    await handler.close();
    await Promise.race([settled(listening, draining), deadline]);
    clearTimeout(timer);
    server.closeAllConnections();
  }
  let closing: Promise<void> | undefined;
  function close(): Promise<void> {
    return closing ??= Promise.all([
      new Promise<void>((resolve, reject) => {
        // close() of node:http destroys idle connections through this method.
        server.closeIdleConnections = () => undefined;
        server.close(error => error ? reject(error) : resolve());
      }),
      drain(),
    ]).then(() => undefined);
  }
  return { host, port: address.port, path, url, close };
}
