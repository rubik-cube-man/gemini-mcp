#!/usr/bin/env node
import { register } from "./tools.js";
import { cleanup } from "./io.js";
await cleanup();
setInterval(() => void cleanup().catch(() => {}), 60000).unref();
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import express from "express";
import { parseArgs } from "node:util";
const {
  values: { host, port, stdio },
} = parseArgs({
  options: {
    host: { type: "string", default: process.env.HOST || "127.0.0.1" },
    port: { type: "string", default: process.env.PORT || "8080" },
    stdio: { type: "boolean" },
  },
});
function server() {
  const s = new McpServer({ name: "gemini-mcp", version: "1.0.0" });
  register(s);
  return s;
}
if (stdio) await server().connect(new StdioServerTransport());
else {
  const app = express();
  app.use((req, res, next) => {
    if (req.headers.origin) return res.sendStatus(403);
    next();
  });
  app.get("/healthz", (_, res) => res.send("ok"));
  app.post("/mcp", express.json({ limit: "96mb" }), async (req, res) => {
    const t = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => void t.close());
    await server().connect(t);
    await t.handleRequest(req, res, req.body);
  });
  app.all("/mcp", (_, res) => res.sendStatus(405));
  app.use(((err, req, res, next) => {
    res
      .status(err.status === 413 ? 413 : 400)
      .send("Invalid request or payload exceeds 96 MiB");
  }) as express.ErrorRequestHandler);
  app.listen(Number(port), host);
}
