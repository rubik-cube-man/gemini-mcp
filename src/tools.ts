import { deadline } from "./io.js";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ContentBlock } from "@modelcontextprotocol/sdk/types.js";
import { randomUUID } from "node:crypto";
import {
  call,
  media,
  input,
  check,
  Problem,
  destination,
  save,
  text,
  google,
  bytes,
} from "./io.js";

const stock =
  "Zephyr Puck Charon Kore Fenrir Leda Orus Aoede Callirrhoe Autonoe Enceladus Iapetus Umbriel Algieba Despina Erinome Algenib Rasalgethi Laomedeia Achernar Alnilam Schedar Gacrux Pulcherrima Achird Zubenelgenubi Vindemiatrix Sadachbia Sadaltager Sulafat".split(
    " ",
  );
const str = z.string().min(1),
  id = str.regex(/^[a-zA-Z0-9_-]+$/),
  model = str
    .regex(/^[\w-][\w.-]*$/)
    .optional()
    .describe("Bare model ID, without models/"),
  source = str.describe(
    "Base64 data URL, allowed HTTPS URL or allowed file path",
  ),
  out = {
    upload_to: str
      .optional()
      .describe(
        "Allowed upload URL; receives raw bytes with name query parameter",
      ),
    upload_method: z.enum(["POST", "PUT"]).optional(),
  },
  page = { page_token: str.optional() },
  prompt = { model, prompt: str },
  mediaList = z.array(source).min(1).max(6),
  aspect_ratio = z.enum(["16:9", "9:16", "1:1", "4:3", "3:4"]).optional();
const defaults: Record<string, string> = {
  TEXT: "gemini-3.6-flash",
  EMBED: "gemini-embedding-2",
  TTS: "gemini-3.8-flash-tts",
  VOICE: "gemini-3.8-flash-tts",
  IMAGE: "gemini-nano-banana-3",
  IMAGEN: "imagen-4.0-generate-001",
  MUSIC: "lyria-4",
  VIDEO: "gemini-omni-1.2-flash",
  VEO: "veo-3.1-generate-preview",
};
function choose(a: any, k: string) {
  return a.model || process.env[k + "_MODEL"] || defaults[k];
}
const sessions = new Map<
  string,
  { history: any[]; model: string; expires: number }
>();
setInterval(() => {
  for (const [k, v] of sessions) if (v.expires < Date.now()) sessions.delete(k);
}, 60000).unref();

async function generate(a: any, image = false, count = false) {
  const selected = choose(a, image ? "IMAGE" : "TEXT");
  const prev = sessions.get(a.session);
  check(
    !a.session ||
      (prev && prev.expires > Date.now() && prev.model === selected),
    "Unknown or expired session. Start a new edit with the same model.",
  );
  const parts: any[] = [{ text: a.prompt }];
  for (const src of a.media || [])
    parts.push(await media(src, false, a.media.length));
  const contents = [...(prev?.history || []), { role: "user", parts }];
  const path = "models/" + selected;
  if (count) return [text(await call(path + ":countTokens", { contents }))];
  const tools = [
    a.search && { googleSearch: {} },
    a.url_context && { urlContext: {} },
    a.code_execution && { codeExecution: {} },
  ].filter(Boolean);
  check(
    a.thinking_level === undefined || a.thinking_budget === undefined,
    "Choose one thinking setting.",
  );
  const generationConfig = image
    ? {
        responseModalities: ["TEXT", "IMAGE"],
        imageConfig: a.aspect_ratio
          ? { aspectRatio: a.aspect_ratio }
          : undefined,
      }
    : {
        temperature: a.temperature,
        topP: a.top_p,
        maxOutputTokens: a.max_tokens,
        responseMimeType: a.schema ? "application/json" : undefined,
        responseJsonSchema: a.schema,
        thinkingConfig:
          a.thinking_level !== undefined || a.thinking_budget !== undefined
            ? {
                thinkingLevel: a.thinking_level,
                thinkingBudget: a.thinking_budget,
              }
            : undefined,
      };
  const r = await call(path + ":generateContent", {
    contents,
    systemInstruction: a.system ? { parts: [{ text: a.system }] } : undefined,
    generationConfig,
    tools: tools.length ? tools : undefined,
  });
  const c = r.candidates?.[0];
  check(c?.content?.parts, "No candidate. Check safety filters and prompt.");
  const blocks: ContentBlock[] = [];
  for (const p of c.content.parts) {
    if (p.thought) continue;
    if (p.inlineData)
      blocks.push(
        ...(await save(
          a,
          p.inlineData.mimeType,
          Buffer.from(p.inlineData.data, "base64"),
        )),
      );
    else blocks.push(text(p.text ?? p));
  }
  if (c.groundingMetadata || c.urlContextMetadata)
    blocks.push(
      text({ grounding: c.groundingMetadata, urls: c.urlContextMetadata }),
    );
  if (image && (a.keep_session || prev)) {
    const history = [...contents, c.content];
    check(
      JSON.stringify(history).length < 24 * 1024 ** 2,
      "Image saved but history too large. Start a new edit.",
    );
    const session = a.session || randomUUID();
    if (sessions.size >= 4 && !prev)
      sessions.delete(sessions.keys().next().value!);
    sessions.set(session, {
      history,
      model: selected,
      expires: Date.now() + 900000,
    });
    blocks.push(text({ session }));
  }
  return blocks;
}

async function outputs(a: any, r: any, kind: string) {
  const blocks: ContentBlock[] = [];
  let saved = false;
  for (const step of r.steps || []) {
    if (step.type !== "model_output") continue;
    for (const item of step.content) {
      if (item.type === "text") blocks.push(text(item.text));
      if (item.type !== kind) continue;
      let data: Buffer;
      if (item.data) data = Buffer.from(item.data, "base64");
      else if (item.uri)
        data = await bytes(await google(item.uri), 96 * 1024 ** 2);
      else continue;
      blocks.push(
        ...(await save(
          a,
          item.mime_type || (kind === "video" ? "video/mp4" : "audio/wav"),
          data,
        )),
      );
      saved = true;
    }
  }
  check(
    saved,
    "No media returned. Check job status, output format and safety filters.",
  );
  return blocks;
}
async function voice(a: any, create = false) {
  const r = create
    ? await call("voices", {
        store: true,
        voice: {
          model: choose(a, "VOICE"),
          type: "prompted",
          display_name: a.display_name,
          gender: a.gender,
          language_code: a.language,
          prompted: { input: a.description, base_voice: a.base_voice },
        },
      })
    : await call("voices/" + a.id);
  const { sample_audio, ...info } = r.voice || r;
  return [
    text(info),
    ...(sample_audio?.data
      ? await save(
          a,
          sample_audio.mime_type || "audio/wav",
          Buffer.from(sample_audio.data, "base64"),
        )
      : []),
  ];
}
async function speech(a: any) {
  check(Boolean(a.lines) !== Boolean(a.text), "Provide text or lines.");
  const lines = a.lines || [{ text: a.text, voice: a.voice || "Kore" }];
  const speakers = new Map<string, string>();
  const content = lines.map((l: any) => {
    if (l.speaker) {
      check(
        !speakers.has(l.speaker) || speakers.get(l.speaker) === l.voice,
        "Use one voice per speaker.",
      );
      speakers.set(l.speaker, l.voice);
    }
    return {
      type: "text",
      text: l.text,
      annotations: [
        {
          type: "speech_metadata",
          speaker: l.speaker,
          style: l.style || a.style,
        },
      ],
    };
  });
  const speech_config = a.lines
    ? {
        speakers: Array.from(speakers, ([speaker, voice]) => ({
          speaker,
          voice,
        })),
      }
    : [{ voice: lines[0].voice }];
  return outputs(
    a,
    await call("interactions", {
      model: choose(a, "TTS"),
      input: [{ type: "user_input", content }],
      response_format: { type: "audio" },
      generation_config: { speech_config },
    }),
    "audio",
  );
}
async function start(a: any, music: boolean) {
  const kind = music ? "audio" : "video";
  const ref = a.reference ? await media(a.reference, true) : null;
  const r = await call("interactions", {
    model: choose(a, music ? "MUSIC" : "VIDEO"),
    background: true,
    store: true,
    previous_interaction_id: a.previous_id,
    input: ref ? [{ type: "text", text: a.prompt }, ref] : a.prompt,
    response_format: music
      ? { type: kind, mime_type: a.format || "audio/wav" }
      : {
          type: kind,
          aspect_ratio: a.aspect_ratio,
          duration: a.seconds ? a.seconds + "s" : undefined,
        },
  });
  return [text({ id: r.id, status: r.status, errors: r.errors })];
}
async function job(a: any, kind: string, fetchResult: boolean) {
  const r = await call("interactions/" + a.id);
  if (!fetchResult || r.status !== "completed")
    return [text({ id: r.id, status: r.status, errors: r.errors })];
  return outputs(a, r, kind);
}
async function veo(a: any, fetchResult: boolean) {
  const r = await call(a.id);
  if (!fetchResult || !r.done || r.error)
    return [text({ id: r.name, done: !!r.done, error: r.error })];
  const uri =
    r.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
  check(uri, "No video. Check safety filters.");
  return save(a, "video/mp4", await bytes(await google(uri), 96 * 1024 ** 2));
}
export function register(s: McpServer) {
  function tool(
    name: string,
    description: string,
    inputSchema: z.ZodRawShape,
    run: (args: any) => Promise<ContentBlock[]>,
  ) {
    s.registerTool(name, { description, inputSchema }, async (args: any) => {
      try {
        destination(args);
        const content = await deadline.run(AbortSignal.timeout(50000), () =>
          run(args),
        );
        const secret = process.env.GEMINI_API_KEY;
        if (secret)
          for (const b of content)
            if (b.type === "text")
              b.text = b.text.replaceAll(secret, "[redacted]");
        return { content };
      } catch (e) {
        return {
          isError: true,
          content: [
            text(
              e instanceof Problem
                ? e.message
                : "Request failed. Check media, model and output directory permissions.",
            ),
          ],
        };
      }
    });
  }
  tool(
    "list_models",
    "Discover accessible models and supported methods. Pass the next page token to continue.",
    page,
    async (a) => [
      text(
        await call(
          "models" +
            (a.page_token
              ? "?pageToken=" + encodeURIComponent(a.page_token)
              : ""),
        ),
      ),
    ],
  );
  const opts = {
    ...prompt,
    ...out,
    system: str.optional(),
    temperature: z.number().min(0).max(2).optional(),
    top_p: z.number().min(0).max(1).optional(),
    max_tokens: z.int().positive().optional(),
    schema: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("JSON Schema for structured output"),
    search: z.boolean().optional(),
    url_context: z.boolean().optional(),
    code_execution: z.boolean().optional(),
    thinking_level: z.enum(["MINIMAL", "LOW", "MEDIUM", "HIGH"]).optional(),
    thinking_budget: z.int().min(-1).optional(),
  };
  tool(
    "generate",
    "Generate text or structured JSON. Optionally ground via Google Search, Google URL context or sandboxed code execution.",
    opts,
    (a) => generate(a),
  );
  tool(
    "analyze",
    "Answer questions about images, audio, video or PDFs in order.",
    { ...opts, media: mediaList },
    (a) => generate(a),
  );
  tool(
    "transcribe",
    "Transcribe audio or video. Use prompt for language, timestamps or speaker instructions.",
    { ...opts, prompt: str.optional(), media: mediaList },
    (a) =>
      generate({
        ...a,
        prompt: a.prompt || "Transcribe the recording verbatim.",
      }),
  );
  tool(
    "count_tokens",
    "Count input tokens for a prompt and optional media.",
    { ...prompt, media: mediaList.optional() },
    (a) => generate(a, false, true),
  );
  tool(
    "embed",
    "Embed text as a vector with optional output dimensionality.",
    { model, text: str, dimensions: z.int().positive().optional() },
    async (a) => {
      const m = "models/" + choose(a, "EMBED");
      return [
        text(
          await call(m + ":embedContent", {
            model: m,
            content: { parts: [{ text: a.text }] },
            outputDimensionality: a.dimensions,
          }),
        ),
      ];
    },
  );
  tool(
    "speech",
    "Synthesize WAV. Use text and voice (stock name or voice_ ID), or ordered lines with named speakers. Style directs tone and pace.",
    {
      model,
      ...out,
      text: str.optional(),
      voice: str.optional(),
      style: str.optional(),
      lines: z
        .array(
          z.object({
            text: str,
            speaker: str,
            voice: str,
            style: str.optional(),
          }),
        )
        .min(1)
        .optional(),
    },
    speech,
  );
  tool(
    "list_stock_voices",
    "List built-in speaker names offline.",
    {},
    async () => [text(stock)],
  );
  tool(
    "create_voice",
    "Store a prompted voice and save its audition if returned.",
    {
      model,
      ...out,
      description: str,
      display_name: str,
      gender: str,
      language: str.describe("Language code such as en-US"),
      base_voice: str.optional(),
    },
    (a) => voice(a, true),
  );
  tool(
    "list_voices",
    "List stored custom voices and catalog entries, without samples.",
    page,
    async (a) => {
      const r = await call(
        "voices" +
          (a.page_token
            ? "?page_token=" + encodeURIComponent(a.page_token)
            : ""),
      );
      return [
        text({
          ...r,
          voices: r.voices?.map(({ sample_audio, ...v }: any) => v),
        }),
      ];
    },
  );
  tool(
    "get_voice",
    "Inspect a voice by ID and save any sample audio.",
    { id, ...out },
    (a) => voice(a),
  );
  tool(
    "delete_voice",
    "Permanently delete a stored custom voice by ID.",
    { id },
    async (a) => [text(await call("voices/" + a.id, undefined, "DELETE"))],
  );
  tool(
    "image",
    "Generate an image or edit supplied images. Set keep_session to retain history, then pass session for follow-ups.",
    {
      ...prompt,
      ...out,
      aspect_ratio,
      media: mediaList.optional(),
      session: z.uuid().optional(),
      keep_session: z.boolean().optional(),
    },
    (a) => generate(a, true),
  );
  tool(
    "imagen",
    "Legacy Imagen predict endpoint where available. Prefer image.",
    { ...prompt, ...out, aspect_ratio },
    async (a) => {
      const r = await call("models/" + choose(a, "IMAGEN") + ":predict", {
        instances: [{ prompt: a.prompt }],
        parameters: { sampleCount: 1, aspectRatio: a.aspect_ratio },
      });
      const p = r.predictions[0];
      return save(
        a,
        p.mimeType || "image/png",
        Buffer.from(p.bytesBase64Encoded, "base64"),
      );
    },
  );
  for (const kind of ["music", "video"]) {
    const music = kind === "music";
    const common = {
      ...prompt,
      reference: source.optional(),
      previous_id: id.optional(),
    };
    tool(
      kind + "_start",
      music
        ? "Start stored Lyria generation with optional instrumental sketch or previous interaction."
        : "Start stored Omni video with optional reference image or previous interaction.",
      music
        ? { ...common, format: z.enum(["audio/wav", "audio/mpeg"]).optional() }
        : {
            ...common,
            aspect_ratio,
            seconds: z.int().min(3).max(15).optional(),
          },
      (a) => start(a, music),
    );
    for (const fetchResult of [false, true])
      tool(
        kind + (fetchResult ? "_fetch" : "_check"),
        fetchResult
          ? "Save completed " + kind + " by interaction ID."
          : "Read " + kind + " status once by interaction ID.",
        fetchResult ? { id, ...out } : { id },
        (a) => job(a, music ? "audio" : "video", fetchResult),
      );
  }
  tool(
    "veo_start",
    "Start legacy Veo where available. Prefer video_start.",
    { ...prompt, aspect_ratio, image: source.optional() },
    async (a) => {
      const ref = a.image ? await input(a.image) : null;
      const r = await call(
        "models/" + choose(a, "VEO") + ":predictLongRunning",
        {
          instances: [
            {
              prompt: a.prompt,
              image: ref
                ? {
                    mimeType: ref.mime,
                    bytesBase64Encoded: ref.data.toString("base64"),
                  }
                : undefined,
            },
          ],
          parameters: { aspectRatio: a.aspect_ratio },
        },
      );
      return [text({ id: r.name })];
    },
  );
  const operation = { id: str.regex(/^models\/[\w.-]+\/operations\/[\w-]+$/) };
  tool(
    "veo_check",
    "Read a Veo operation once by full operation name.",
    operation,
    (a) => veo(a, false),
  );
  tool(
    "veo_fetch",
    "Download a completed Veo MP4 by full operation name.",
    { ...operation, ...out },
    (a) => veo(a, true),
  );
}
