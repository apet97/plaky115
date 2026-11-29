import {
  createMcpHandler, hostHeaderValidationResponse, originValidationResponse,
  localhostAllowedHostnames, localhostAllowedOrigins,
  type AuthInfo, type McpHttpHandler, type PerRequestResponseMode,
} from "@modelcontextprotocol/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import { pipeline } from "node:stream/promises";
import { redact } from "plaky115";
import { buildServer, type ServerOptions } from "./index.js";
import { UsageError } from "./modes.js";

export const DEFAULT_MCP_HTTP_MAX_BODY_BYTES = 4 * 1024 * 1024;
export const MAX_MCP_HTTP_BODY_BYTES = 35 * 1024 * 1024;
export const MCP_HTTP_SHUTDOWN_GRACE_MS = 10_000;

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
          const info = await tokenVerifier(token, request);
          if (info) return info;
        } catch {
          return rejection(401, "Unauthorized");
        }
      }
    }
    return rejection(401, "Unauthorized");
  };
}

function validAuthority(host: string | null): boolean {
  return host !== null && /^(?:[a-z0-9.-]+|\[[\da-f:.]+\])(?::\d+)?$/i.test(host) && URL.canParse(`http://${host}`);
}

export function createPlakyHttpHandler(opts: HttpHandlerOptions): PlakyHttpHandler {
  const path = endpointPath(opts.path);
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

async function dispatchNodeRequest(
  req: IncomingMessage, signal: AbortSignal, handler: PlakyHttpHandler, path: string, limit: number,
): Promise<Response> {
  if (req.url !== path) return rejection(404, "Not found");
  if (!validAuthority(req.headers.host ?? null)) return rejection(403, "Forbidden");
  if (Number(req.headers["content-length"]) > limit) return rejection(413, "Payload too large");

  const headers = new Headers();
  for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
  const method = req.method ?? "GET";
  if (/^(?:CONNECT|TRACE|TRACK)$/i.test(method)) return rejection(405, "Method not allowed");
  const hasBody = method !== "GET" && method !== "HEAD";
  if (!hasBody && (headers.has("transfer-encoding") || Number(headers.get("content-length")) > 0)) {
    return rejection(400, "Unexpected request body");
  }
  let overflow = false;
  const init = {
    method, headers, signal,
    ...(hasBody ? { body: boundedBody(req, limit, () => { overflow = true; }), duplex: "half" } : {}),
  };
  const response = await handler.fetch(new Request(`http://${req.headers.host}${path}`, init));
  return overflow ? rejection(413, "Payload too large") : response;
}

async function serveRequest(
  req: IncomingMessage, res: ServerResponse, handler: PlakyHttpHandler, path: string, limit: number,
): Promise<void> {
  const controller = new AbortController();
  res.on("close", () => { if (!res.writableEnded) controller.abort(); });
  try {
    const response = await dispatchNodeRequest(req, controller.signal, handler, path, limit);
    if (!req.complete || response.status === 413) res.setHeader("connection", "close");
    await sendResponse(res, response);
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
  const draining = new Set<Promise<void>>();
  // A connection carries one exchange at a time. Node emits a pipelined request while the response ahead of it
  // still owns the socket and can close it, which would drop the response of a write that was already dispatched.
  // `outstanding` holds the last exchange started on each connection until its response closes, and whether it
  // is served or was refused; `faulted` marks a connection to drop once a response on it has closed.
  const outstanding = new WeakMap<Duplex, { req: IncomingMessage; res: ServerResponse; served: boolean }>();
  const faulted = new WeakSet<Duplex>();
  const claim = (req: IncomingMessage, res: ServerResponse): boolean => {
    const { socket } = req;
    const served = socket.writable && !outstanding.has(socket);
    outstanding.set(socket, { req, res, served });
    res.once("close", () => {
      if (outstanding.get(socket)?.res === res) outstanding.delete(socket);
      if (faulted.has(socket)) socket.destroy();
    });
    return served;
  };
  const server = createServer({ requireHostHeader: false, headersTimeout: 15_000, requestTimeout: 120_000, keepAliveTimeout: 5_000 },
    (req, res) => {
      if (!claim(req, res)) {
        // Refused before any check and never served. Its body is discarded so the socket keeps being read and
        // the earlier request's disconnect is still observed. The send may never settle, so nothing awaits it.
        req.resume();
        res.setHeader("connection", "close");
        void sendResponse(res, rejection(400, "Pipelined requests are not supported")).catch(() => res.destroy());
        return;
      }
      const exchange = serveRequest(req, res, handler, path, limit).catch(() => { res.destroy(); });
      if (req.headers["mcp-method"] === "subscriptions/listen") return;
      draining.add(exchange);
      void exchange.finally(() => draining.delete(exchange));
    });
  server.on("checkExpectation", (req, res) => {
    claim(req, res);
    res.setHeader("connection", "close");
    void sendResponse(res, rejection(417, "Expectation failed")).catch(() => res.destroy());
  });
  server.on("clientError", (_err, socket) => {
    const last = outstanding.get(socket);
    // An error while the served request is still arriving belongs to that request, which has dispatched nothing,
    // and is answered at once. Any other error lies behind a response that is still owed: writing here would
    // precede that response and end the socket under it.
    if (last && (!last.served || last.req.complete)) {
      faulted.add(socket);
      return;
    }
    if (!socket.writable) return socket.destroy();
    const headers = Object.entries(securityHeaders).map(([key, value]) => `${key}: ${value}`);
    return socket.end(["HTTP/1.1 400 Bad Request", ...headers, "Connection: close", "Content-Length: 0", "", ""].join("\r\n"));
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
    const settled = async () => { while (draining.size > 0) await Promise.all(draining); };
    await Promise.race([settled(), deadline]);
    clearTimeout(timer);
    await handler.close();
    server.closeAllConnections();
  }
  let closing: Promise<void> | undefined;
  function close(): Promise<void> {
    return closing ??= Promise.all([
      new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeIdleConnections();
      }),
      drain(),
    ]).then(() => undefined);
  }
  return { host, port: address.port, path, url, close };
}
