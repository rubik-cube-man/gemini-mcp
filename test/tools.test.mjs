import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  writeFile,
  readFile,
  symlink,
  utimes,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

test("MCP requests and media boundaries", async (t) => {
  const dir = await mkdtemp(tmpdir() + "/gemini-test-");
  t.after(() => rm(dir, { recursive: true }));
  Object.assign(process.env, {
    GEMINI_API_KEY: "dummy-test-secret",
    OUTPUT_DIR: dir,
    INPUT_DIRS: dir,
    INPUT_ALLOWED_URL_PREFIXES: "https://example.org/in/",
    UPLOAD_ALLOWED_PREFIXES: "https://example.org/out/",
    INLINE_MAX_BYTES: "8",
    OUTPUT_TTL: "1h",
  });
  const { register } = await import("../dist/tools.js");
  const io = await import("../dist/io.js");
  const requests = [],
    replies = [];
  global.fetch = async (url, init) => {
    requests.push({
      url,
      ...init,
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
    });
    const r = replies.shift();
    return r instanceof Response ? r : Response.json(r ?? {});
  };
  const s = new McpServer({ name: "mock", version: "0" }),
    c = new Client({ name: "tester", version: "0" });
  register(s);
  const [x, y] = InMemoryTransport.createLinkedPair();
  await Promise.all([s.connect(x), c.connect(y)]);
  t.after(() => c.close());
  const names = new Set((await c.listTools()).tools.map((x) => x.name));
  assert.equal(requests.length, 0);
  async function run(
    name,
    args,
    path,
    reply,
    body,
    method = body ? "POST" : "GET",
  ) {
    names.delete(name);
    replies.push(reply);
    const result = await c.callTool({ name, arguments: args });
    assert.ok(!result.isError, name + JSON.stringify(result));
    const req = requests.shift();
    assert.equal(req.url, io.api + "/v1beta/" + path);
    assert.equal(req.method, method);
    assert.equal(req.headers["x-goog-api-key"], "dummy-test-secret");
    assert.deepEqual(req.body, body);
    return result.content;
  }
  const data = "YWJj",
    wav = "data:audio/wav;base64," + data,
    png = "data:image/png;base64," + data;
  const prompt = "hello",
    model = "example",
    parts = [{ text: prompt }],
    contents = [{ role: "user", parts }],
    gen = "models/example:generateContent";
  const answer = (p) => ({
    candidates: [{ content: { role: "model", parts: [p] } }],
  });
  const redacted = await run("list_models", {}, "models", {
    value: "dummy-test-secret",
  });
  assert.doesNotMatch(redacted[0].text, /dummy-test-secret/);
  const schema = { type: "object" };
  await run(
    "generate",
    {
      model,
      prompt,
      schema,
      temperature: 1,
      thinking_level: "HIGH",
      system: "rules",
      code_execution: true,
      url_context: true,
      search: true,
    },
    gen,
    answer({ text: "ok" }),
    {
      contents,
      systemInstruction: { parts: [{ text: "rules" }] },
      generationConfig: {
        temperature: 1,
        thinkingConfig: { thinkingLevel: "HIGH" },
        responseMimeType: "application/json",
        responseJsonSchema: schema,
      },
      tools: [{ googleSearch: {} }, { urlContext: {} }, { codeExecution: {} }],
    },
  );
  for (const [tool, mimeType] of [
    ["analyze", "application/pdf"],
    ["transcribe", "audio/wav"],
  ])
    await run(
      tool,
      { model, prompt, media: ["data:" + mimeType + ";base64," + data] },
      gen,
      answer({ text: "ok" }),
      {
        contents: [
          {
            role: "user",
            parts: [...parts, { inlineData: { mimeType, data } }],
          },
        ],
        generationConfig: {},
      },
    );
  await run(
    "count_tokens",
    { model, prompt },
    "models/example:countTokens",
    {},
    { contents },
  );
  await run(
    "embed",
    { model, text: prompt, dimensions: 12 },
    "models/example:embedContent",
    {},
    { model: "models/example", content: { parts }, outputDimensionality: 12 },
  );
  const stock = await c.callTool({ name: "list_stock_voices", arguments: {} });
  names.delete("list_stock_voices");
  assert.equal(JSON.parse(stock.content[0].text).length, 30);
  const id = "voice_test",
    sample_audio = { data, mime_type: "audio/wav" };
  const info = { id, sample_audio };
  const created = await run(
    "create_voice",
    {
      model,
      description: prompt,
      display_name: "N",
      gender: "neutral",
      language: "en",
      base_voice: "Kore",
    },
    "voices",
    { voice: info },
    {
      store: true,
      voice: {
        type: "prompted",
        model,
        display_name: "N",
        gender: "neutral",
        language_code: "en",
        prompted: { input: prompt, base_voice: "Kore" },
      },
    },
  );
  assert.equal(created[2].type, "audio");
  await run("get_voice", { id }, "voices/" + id, info);
  await run("list_voices", {}, "voices", { voices: [info] });
  await run("delete_voice", { id }, "voices/" + id, {}, undefined, "DELETE");
  const result = (type, mime_type) => ({
    id,
    status: "completed",
    steps: [
      { type: "user_input", content: [{ type, data }] },
      { type: "model_output", content: [{ type, mime_type, data }] },
    ],
  });
  const audio = result("audio", "audio/wav");
  for (const multi of [true, false]) {
    const speaker = "Alice",
      style = "slowly";
    const lines = [
      { speaker, voice: id, text: prompt },
      { speaker: "Bob", voice: "Puck", text: "hi" },
    ];
    const content = (multi ? lines : [{ text: prompt }]).map(
      ({ text, speaker }) => ({
        type: "text",
        text,
        annotations: [
          { type: "speech_metadata", ...(speaker ? { speaker } : {}), style },
        ],
      }),
    );
    const speech_config = multi
      ? { speakers: lines.map(({ speaker, voice }) => ({ speaker, voice })) }
      : [{ voice: id }];
    await run(
      "speech",
      { model, style, ...(multi ? { lines } : { text: prompt, voice: id }) },
      "interactions",
      audio,
      {
        model,
        input: [{ type: "user_input", content }],
        response_format: { type: "audio" },
        generation_config: { speech_config },
      },
    );
  }
  const inlineData = { mimeType: "image/png", data };
  const image = await run(
    "image",
    {
      model,
      prompt,
      media: [png],
      keep_session: true,
      upload_to: "https://example.org/out/",
      upload_method: "PUT",
    },
    gen,
    answer({ inlineData }),
    {
      contents: [{ role: "user", parts: [...parts, { inlineData }] }],
      generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
    },
  );
  const upload = requests.shift();
  assert.equal(upload.method, "PUT");
  assert.equal(upload.headers["content-type"], "image/png");
  assert.equal(upload.headers["x-goog-api-key"], undefined);
  assert.equal(String(upload.body), "abc");
  const meta = JSON.parse(image[0].text);
  assert.equal(meta.upload.url, upload.url);
  assert.equal(meta.upload.body, "{}");
  assert.ok(upload.url.endsWith("?name=" + meta.path.split("/").pop()));
  assert.equal(await readFile(meta.path, "utf8"), "abc");
  assert.equal(image[1].type, "image");
  await run(
    "image",
    { model, prompt, session: JSON.parse(image[2].text).session },
    gen,
    answer({ inlineData }),
    {
      contents: [
        { role: "user", parts: [...parts, { inlineData }] },
        { role: "model", parts: [{ inlineData }] },
        ...contents,
      ],
      generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
    },
  );
  await run(
    "imagen",
    { model, prompt },
    "models/example:predict",
    { predictions: [{ bytesBase64Encoded: data }] },
    { instances: [{ prompt }], parameters: { sampleCount: 1 } },
  );
  for (const kind of ["music", "video"]) {
    const music = kind === "music";
    await run(
      kind + "_start",
      { model, prompt, ...(music ? { reference: wav, previous_id: id } : {}) },
      "interactions",
      { id },
      {
        model,
        input: music
          ? [
              { type: "text", text: prompt },
              { type: "audio", ...sample_audio },
            ]
          : prompt,
        ...(music ? { previous_interaction_id: id } : {}),
        background: true,
        store: true,
        response_format: music
          ? { type: "audio", mime_type: "audio/wav" }
          : { type: "video" },
      },
    );
    await run(kind + "_check", { id }, "interactions/" + id, {
      status: "in_progress",
    });
    const saved = await run(
      kind + "_fetch",
      { id },
      "interactions/" + id,
      music ? audio : result("video", "video/mp4"),
    );
    assert.equal(saved.length, 2);
    assert.equal(saved[1].type, music ? "audio" : "resource");
  }
  const op = "models/example/operations/123";
  await run(
    "veo_start",
    { model, prompt, image: png },
    "models/example:predictLongRunning",
    { name: op },
    {
      instances: [
        { prompt, image: { mimeType: "image/png", bytesBase64Encoded: data } },
      ],
      parameters: {},
    },
  );
  await run("veo_check", { id: op }, op, { done: false });
  const uri = io.api + "/download/v1beta/files/123:download?alt=media";
  await run("veo_fetch", { id: op }, op, {
    done: true,
    response: {
      generateVideoResponse: { generatedSamples: [{ video: { uri } }] },
    },
  });
  assert.equal(requests.shift().url, uri);
  assert.equal(names.size, 0);
  const file = dir + "/input.wav";
  await writeFile(file, "abc");
  await symlink(file, dir + "/link.wav");
  assert.equal((await io.input(file)).mime, "audio/wav");
  for (const src of [
    "/etc/passwd",
    dir + "/link.wav",
    dir + "/sub/../input.wav",
    "https://example.org/in/../no",
    "https://example.org.evil/in/",
    "http://example.org/in/x",
    "https://example.org@evil.test/in/x",
  ])
    await assert.rejects(io.input(src));
  assert.ok(
    (
      await c.callTool({
        name: "speech",
        arguments: { text: prompt, upload_to: "https://evil.test" },
      })
    ).isError,
  );
  assert.equal(requests.length, 0);
  replies.push(
    new Response("abc", { headers: { "content-type": "audio/wav" } }),
  );
  await io.input("https://example.org/in/a");
  assert.equal(requests.shift().redirect, "error");
  await writeFile(file, Buffer.alloc(11 * 1024 ** 2));
  const url = io.api + "/upload/v1beta/files?upload_id=123";
  replies.push(new Response("", { headers: { "x-goog-upload-url": url } }), {
    file: { state: "ACTIVE", uri },
  });
  assert.deepEqual(await io.media(file), {
    fileData: { mimeType: "audio/wav", fileUri: uri },
  });
  assert.equal(requests.shift().headers["x-goog-upload-command"], "start");
  assert.equal(
    requests.shift().headers["x-goog-upload-command"],
    "upload, finalize",
  );
  assert.equal(
    (
      await io.save(
        { upload_to: "https://example.org/out/" },
        "audio/wav",
        Buffer.alloc(8),
      )
    ).length,
    1,
  );
  assert.equal(requests.shift().method, "POST");
  process.env.INLINE_MAX_BYTES = "0";
  assert.equal((await io.save({}, "audio/wav", Buffer.alloc(1))).length, 1);
  await utimes(meta.path, 0, 0);
  await io.cleanup();
  await assert.rejects(readFile(meta.path));
  await assert.rejects(io.bytes(new Response("1234"), 3));
});
