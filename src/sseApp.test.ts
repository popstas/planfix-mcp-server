import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { createSseApp, resolveSseConfig, type SseConfig } from "./sseApp.js";

const TOKEN = "s3cret-token";

function fakeServerFactory(created: Server[]) {
  return () => {
    const server = new Server(
      { name: "test", version: "0.0.0" },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [],
    }));
    created.push(server);
    return server;
  };
}

const openServers: http.Server[] = [];
const openClients: Client[] = [];

afterEach(async () => {
  await Promise.all(openClients.splice(0).map((c) => c.close()));
  await Promise.all(
    openServers.splice(0).map(
      (s) =>
        new Promise<void>((resolve) => {
          s.closeAllConnections();
          s.close(() => resolve());
        }),
    ),
  );
});

async function start(
  overrides: Partial<SseConfig> = {},
  created: Server[] = [],
): Promise<string> {
  const config: SseConfig = {
    ...resolveSseConfig({}),
    port: 0,
    ...overrides,
  };
  const app = createSseApp(config, fakeServerFactory(created));
  openServers.push(app);
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  const { port } = app.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

async function connect(base: string, headers: Record<string, string> = {}) {
  const client = new Client({ name: "c", version: "0" });
  await client.connect(
    new SSEClientTransport(new URL(`${base}/sse`), {
      requestInit: { headers },
    }),
  );
  openClients.push(client);
  return client;
}

/** Raw GET so the Host and Origin headers can be forged (fetch forbids Host). */
function rawGet(
  base: string,
  path: string,
  headers: Record<string, string>,
): Promise<number> {
  const url = new URL(path, base);
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      resolve(res.statusCode ?? 0);
      res.destroy();
    });
    req.on("error", reject);
  });
}

describe("resolveSseConfig", () => {
  it("binds to loopback on port 3000 by default", () => {
    const config = resolveSseConfig({});
    expect(config.host).toBe("127.0.0.1");
    expect(config.port).toBe(3000);
    expect(config.authToken).toBeUndefined();
  });

  it("refuses a non-loopback HOST without MCP_AUTH_TOKEN", () => {
    expect(() => resolveSseConfig({ HOST: "0.0.0.0" })).toThrow(
      /MCP_AUTH_TOKEN/,
    );
  });

  it("allows a non-loopback HOST with MCP_AUTH_TOKEN", () => {
    const config = resolveSseConfig({ HOST: "0.0.0.0", MCP_AUTH_TOKEN: TOKEN });
    expect(config.host).toBe("0.0.0.0");
    expect(config.authToken).toBe(TOKEN);
  });

  it("rejects a PORT that is not a number", () => {
    expect(() => resolveSseConfig({ PORT: "3000a" })).toThrow(/PORT/);
  });
});

describe("createSseApp", () => {
  it("gives every SSE session its own MCP server", async () => {
    const created: Server[] = [];
    const base = await start({}, created);
    const first = await connect(base);
    const second = await connect(base);

    // With one shared Server, the first client's response went to the
    // second client's stream and the first request hung.
    const timeout = <T>(p: Promise<T>) =>
      Promise.race([
        p,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("timed out")), 2000),
        ),
      ]);
    await expect(timeout(first.listTools())).resolves.toEqual({ tools: [] });
    await expect(timeout(second.listTools())).resolves.toEqual({ tools: [] });
    expect(created).toHaveLength(2);
  });

  it("requires the bearer token on /sse when MCP_AUTH_TOKEN is set", async () => {
    const base = await start({ authToken: TOKEN });
    expect(await rawGet(base, "/sse", {})).toBe(401);
    expect(await rawGet(base, "/sse", { Authorization: "Bearer wrong" })).toBe(
      401,
    );
    const client = await connect(base, { Authorization: `Bearer ${TOKEN}` });
    await expect(client.listTools()).resolves.toEqual({ tools: [] });
  });

  it("requires the bearer token on /messages when MCP_AUTH_TOKEN is set", async () => {
    const base = await start({ authToken: TOKEN });
    const res = await fetch(`${base}/messages?sessionId=whatever`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(401);
  });

  it("rejects a foreign Host header (DNS rebinding)", async () => {
    const base = await start();
    expect(await rawGet(base, "/sse", { Host: "evil.example:3000" })).toBe(403);
  });

  it("rejects a browser Origin that is not allowlisted", async () => {
    const base = await start();
    expect(await rawGet(base, "/sse", { Origin: "https://evil.example" })).toBe(
      403,
    );
  });

  it("refuses new sessions over the limit", async () => {
    const base = await start({ maxSessions: 1 });
    await connect(base);
    expect(await rawGet(base, "/sse", {})).toBe(503);
  });
});

describe("createSseApp edge cases", () => {
  it("frees a session slot when the client disconnects", async () => {
    const base = await start({ maxSessions: 1 });
    const first = await connect(base);
    await first.close();
    openClients.splice(openClients.indexOf(first), 1);
    await new Promise((r) => setTimeout(r, 50));
    const second = await connect(base);
    await expect(second.listTools()).resolves.toEqual({ tools: [] });
  });

  it("accepts a Host listed in MCP_ALLOWED_HOSTS (reverse proxy)", async () => {
    const base = await start({ allowedHosts: ["mcp.example.com"] });
    expect(await rawGet(base, "/nope", { Host: "mcp.example.com" })).toBe(404);
    expect(await rawGet(base, "/nope", { Host: "evil.example" })).toBe(403);
  });

  it("accepts its own loopback HOST other than 127.0.0.1", async () => {
    const base = await start({ host: "127.0.0.2" });
    expect(await rawGet(base, "/nope", { Host: "127.0.0.2:3000" })).toBe(404);
  });

  it("returns 400 for an unknown session", async () => {
    const base = await start();
    const res = await fetch(`${base}/messages?sessionId=unknown`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("No transport found for sessionId");
  });
});
