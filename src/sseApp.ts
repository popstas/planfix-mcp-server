import http from "node:http";
import { URL } from "node:url";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";

export interface SseConfig {
  /** Interface to listen on. Loopback unless explicitly overridden. */
  host: string;
  port: number;
  /** When set, every request must carry `Authorization: Bearer <token>`. */
  authToken?: string;
  /** Extra Host header names accepted besides the loopback ones. */
  allowedHosts: string[];
  /** Browser origins accepted; requests with any other Origin get 403. */
  allowedOrigins: string[];
  maxSessions: number;
}

const LOOPBACK_HOSTNAMES = ["localhost", "127.0.0.1", "::1", "[::1]"];

function isLoopback(host: string): boolean {
  return LOOPBACK_HOSTNAMES.includes(host) || /^127\.\d+\.\d+\.\d+$/.test(host);
}

function parseList(value: string | undefined): string[] {
  return (value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseIntSetting(
  name: string,
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || value === "") return fallback;
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
    throw new Error(
      `${name} must be an integer from ${min} to ${max}, got "${value}"`,
    );
  }
  return Number(value);
}

export function resolveSseConfig(env: NodeJS.ProcessEnv): SseConfig {
  const host = env.HOST || "127.0.0.1";
  const authToken = env.MCP_AUTH_TOKEN || undefined;
  if (!isLoopback(host) && !authToken) {
    throw new Error(
      `HOST=${host} exposes the server beyond this machine. Set MCP_AUTH_TOKEN ` +
        `to require a bearer token, or leave HOST unset to listen on 127.0.0.1 only.`,
    );
  }
  return {
    host,
    port: parseIntSetting("PORT", env.PORT, 3000, 0, 65535),
    authToken,
    allowedHosts: parseList(env.MCP_ALLOWED_HOSTS).map((h) => h.toLowerCase()),
    allowedOrigins: parseList(env.MCP_ALLOWED_ORIGINS),
    maxSessions: parseIntSetting(
      "MCP_MAX_SESSIONS",
      env.MCP_MAX_SESSIONS,
      32,
      1,
      10000,
    ),
  };
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function hostnameOf(hostHeader: string | undefined): string | undefined {
  if (!hostHeader) return undefined;
  try {
    return new URL(`http://${hostHeader}`).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * HTTP handler for the MCP SSE transport.
 *
 * Every GET /sse gets its own MCP Server: the SDK's Protocol keeps a single
 * transport, so a shared Server would send each response to the client that
 * connected last.
 */
export function createSseApp(
  config: SseConfig,
  createServer: () => Server,
): http.Server {
  const sessions: Record<string, SSEServerTransport> = {};
  const tokenDigest = config.authToken ? digest(config.authToken) : undefined;
  const allowedHostnames = new Set([
    ...LOOPBACK_HOSTNAMES,
    ...config.allowedHosts.map((h) => hostnameOf(h) ?? h),
    ...(config.host === "0.0.0.0" || config.host === "::"
      ? []
      : [hostnameOf(config.host) ?? config.host.toLowerCase()]),
  ]);
  // With a token, a DNS-rebinding page cannot authenticate, so the Host check
  // is only enforced when no token is configured or an allowlist was given.
  const checkHost = !config.authToken || config.allowedHosts.length > 0;

  const reject = (
    res: http.ServerResponse,
    status: number,
    message: string,
  ) => {
    const headers: http.OutgoingHttpHeaders = { "Content-Type": "text/plain" };
    if (status === 401) headers["WWW-Authenticate"] = "Bearer";
    res.writeHead(status, headers).end(message);
  };

  const authorized = (req: http.IncomingMessage): boolean => {
    if (!tokenDigest) return true;
    const match = /^Bearer (.+)$/.exec(req.headers.authorization || "");
    return !!match && timingSafeEqual(digest(match[1]), tokenDigest);
  };

  return http.createServer(async (req, res) => {
    if (!req.url) return res.end();

    if (checkHost) {
      const hostname = hostnameOf(req.headers.host);
      if (!hostname || !allowedHostnames.has(hostname)) {
        return reject(res, 403, "Forbidden host");
      }
    }
    const origin = req.headers.origin;
    if (origin && !config.allowedOrigins.includes(origin)) {
      return reject(res, 403, "Forbidden origin");
    }
    if (!authorized(req)) {
      return reject(res, 401, "Unauthorized");
    }

    const url = new URL(req.url, "http://localhost");

    if (req.method === "GET" && url.pathname === "/sse") {
      if (Object.keys(sessions).length >= config.maxSessions) {
        return reject(res, 503, "Too many sessions");
      }
      const server = createServer();
      const transport = new SSEServerTransport("/messages", res);
      sessions[transport.sessionId] = transport;
      let closed = false;
      res.on("close", () => {
        if (closed) return;
        closed = true;
        delete sessions[transport.sessionId];
        void server.close();
      });
      await server.connect(transport);
    } else if (req.method === "POST" && url.pathname === "/messages") {
      const sessionId = url.searchParams.get("sessionId") || "";
      const transport = sessions[sessionId];
      if (transport) {
        await transport.handlePostMessage(req, res);
      } else {
        reject(res, 400, "No transport found for sessionId");
      }
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
}
