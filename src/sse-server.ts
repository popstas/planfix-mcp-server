#!/usr/bin/env node
import { createPlanfixServer } from "./server.js";
import { createSseApp, resolveSseConfig, type SseConfig } from "./sseApp.js";
import { log } from "./helpers.js";

log("Starting Planfix MCP Server (SSE mode)");

let config: SseConfig | undefined;
try {
  config = resolveSseConfig(process.env);
} catch (error) {
  console.error(
    `planfix-mcp-server-sse: ${error instanceof Error ? error.message : error}`,
  );
  process.exit(1);
}

if (config) {
  const { host, port, authToken } = config;
  createSseApp(config, createPlanfixServer).listen(port, host, () => {
    console.log(
      `SSE server listening on ${host}:${port}` +
        (authToken ? " (bearer token required)" : ""),
    );
  });
}
