import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
test("HTTP round trip", async (t) => {
  const base = "http://127.0.0.1:18080";
  if (!process.env.IMAGE_TEST) {
    const child = spawn(
      process.execPath,
      ["--import", "./test/mock.mjs", "dist/index.js", "--port", "18080"],
      { env: { GEMINI_API_KEY: "mock-only" }, stdio: "inherit" },
    );
    t.after(() => child.kill());
  }
  for (let i = 0; i < 60; i++) {
    if (
      await fetch(base + "/healthz").then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await delay(200);
  }
  const c = new Client({ name: "test", version: "1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(base + "/mcp")));
  assert.ok((await c.listTools()).tools.some((x) => x.name === "list_models"));
  assert.match(
    JSON.stringify(await c.callTool({ name: "list_models", arguments: {} })),
    /models\/mock/,
  );
  await c.close();
});

import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
if (!process.env.IMAGE_TEST)
  test("stdio round trip without credentials", async (t) => {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["dist/index.js", "--stdio"],
        env: { GEMINI_API_KEY: "" },
      }),
    );
    t.after(() => client.close());
    assert.equal((await client.listTools()).tools.length, 23);
    assert.match(
      JSON.stringify(
        await client.callTool({ name: "list_models", arguments: {} }),
      ),
      /Set GEMINI_API_KEY/,
    );
  });
