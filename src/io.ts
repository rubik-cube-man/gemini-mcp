import { AsyncLocalStorage } from "node:async_hooks";
import { constants } from "node:fs";
export const deadline = new AsyncLocalStorage<AbortSignal>();
import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  stat,
  unlink,
  writeFile,
  open,
  realpath,
} from "node:fs/promises";
import { resolve, join, extname, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { ContentBlock } from "@modelcontextprotocol/sdk/types.js";
import { pathToFileURL } from "node:url";
const env = process.env,
  MB = 1024 ** 2;
const root = resolve(env.OUTPUT_DIR || "output");
export const api = "https://generativelanguage.googleapis.com";
const types: Record<string, string> = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  flac: "audio/flac",
  m4a: "audio/mp4",
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  pdf: "application/pdf",
  jpeg: "image/jpeg",
};
export class Problem extends Error {}
export function check(ok: unknown, msg: string): asserts ok {
  if (!ok) throw new Problem(msg);
}
function list(key: string) {
  return (
    env[key]
      ?.split(",")
      .map((x) => x.trim())
      .filter(Boolean) || []
  );
}
function allowed(raw: string, key: string) {
  const url = URL.parse(raw);
  check(
    url &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !/%(?:2f|5c|25)/i.test(url.pathname) &&
      (url.protocol === "https:" ||
        (key === "UPLOAD_ALLOWED_PREFIXES" && url.protocol === "http:")) &&
      list(key).some(
        (p) =>
          URL.parse(p)?.origin === url.origin &&
          raw.startsWith(p) &&
          url.href.startsWith(p),
      ),
    "URL disabled or outside " +
      key +
      "; use an allowed destination or data: input.",
  );
  return url;
}
export function destination(a: any) {
  return a.upload_to
    ? allowed(a.upload_to, "UPLOAD_ALLOWED_PREFIXES")
    : undefined;
}
export async function bytes(r: Response, max: number) {
  check(
    r.ok,
    "HTTP " +
      r.status +
      "; check permissions, model support and request options.",
  );
  const chunks: Buffer[] = [];
  let n = 0;
  if (r.body)
    for await (const b of r.body as any) {
      n += b.length;
      check(n <= max, "Response too large; request a smaller result.");
      chunks.push(b);
    }
  return Buffer.concat(chunks);
}
async function request(url: string, init: RequestInit = {}) {
  try {
    return await fetch(url, {
      ...init,
      redirect: "error",
      signal: deadline.getStore() ?? AbortSignal.timeout(50000),
    });
  } catch {
    throw new Problem(
      "Network failure, redirect or timeout. Check the endpoint; verify job status before retrying.",
    );
  }
}
export async function google(
  path: string,
  body?: any,
  method = body ? "POST" : "GET",
  headers: Record<string, string> = {},
) {
  check(env.GEMINI_API_KEY, "Set GEMINI_API_KEY on the server.");
  const url = new URL(path, api);
  check(url.origin === api, "Unexpected Google endpoint.");
  return request(url.href, {
    method,
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": env.GEMINI_API_KEY,
      ...headers,
    },
    body: Buffer.isBuffer(body) ? (body as BodyInit) : JSON.stringify(body),
  });
}
export async function json(r: Response) {
  return JSON.parse((await bytes(r, 136 * MB)).toString() || "{}");
}
export async function call(path: string, body?: any, method?: string) {
  return json(await google("/v1beta/" + path, body, method));
}
export async function input(src: string) {
  let data: Buffer, mime: string | undefined;
  const match = /^data:([^;,]+);base64,/i.exec(src);
  if (match) {
    mime = match[1];
    const encoded = src.slice(match[0].length);
    check(
      encoded.length <= Math.ceil((64 * MB) / 3) * 4 &&
        !/[^A-Za-z0-9+/=]/.test(encoded),
      "Invalid base64 or over 64 MiB. Supply a smaller data URL.",
    );
    data = Buffer.from(encoded, "base64");
  } else if (/^https:/i.test(src)) {
    const r = await request(allowed(src, "INPUT_ALLOWED_URL_PREFIXES").href);
    mime = r.headers.get("content-type")?.split(";")[0];
    data = await bytes(r, 64 * MB);
  } else {
    const path = resolve(src);
    const err =
      "Use a regular file in INPUT_DIRS without symlinks or .., or a base64 data: URL.";
    check(
      !src.split(sep).includes("..") &&
        list("INPUT_DIRS").some((p) => path.startsWith(resolve(p) + sep)) &&
        (await realpath(path).catch(() => null)) === path,
      err,
    );
    const f = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    ).catch(() => null);
    check(f, err);
    try {
      const s = await f.stat();
      check(s.isFile() && s.size <= 64 * MB, err + " Maximum 64 MiB.");
      if (process.platform === "linux")
        check((await realpath("/proc/self/fd/" + f.fd)) === path, err);
      data = Buffer.alloc(s.size);
      let n = 0;
      while (n < data.length) {
        const { bytesRead } = await f.read(data, n, data.length - n);
        check(bytesRead, err);
        n += bytesRead;
      }
    } finally {
      await f.close();
    }
    mime = types[extname(path).slice(1).toLowerCase()];
  }
  check(
    mime &&
      /^(audio|video|image)\/[\w.+-]+$|^application\/pdf$/.test(mime) &&
      data.length &&
      data.length <= 64 * MB,
    "Supply audio, image, video or PDF with a matching MIME type (1 byte to 64 MiB).",
  );
  return { mime, data };
}
export async function media(src: string, interaction = false, count = 1) {
  const { mime, data } = await input(src);
  const type = mime.split("/")[0];
  if (data.length * count <= 10 * MB)
    return interaction
      ? { type, mime_type: mime, data: data.toString("base64") }
      : { inlineData: { mimeType: mime, data: data.toString("base64") } };
  const r = await google(
    "/upload/v1beta/files",
    { file: { display_name: "input" } },
    "POST",
    {
      "x-goog-upload-protocol": "resumable",
      "x-goog-upload-command": "start",
      "x-goog-upload-header-content-length": String(data.length),
      "x-goog-upload-header-content-type": mime,
    },
  );
  const url = r.headers.get("x-goog-upload-url");
  check(
    r.ok && url && url.startsWith(api + "/upload/"),
    "Cannot start Gemini Files upload. Try smaller media.",
  );
  let { file } = await json(
    await google(url, data, "POST", {
      "content-type": mime,
      "x-goog-upload-offset": "0",
      "x-goog-upload-command": "upload, finalize",
    }),
  );
  for (let i = 0; i < 8 && file.state === "PROCESSING"; i++) {
    await delay(1500, undefined, { signal: deadline.getStore() });
    file = await call(file.name);
  }
  check(
    file.uri && (!file.state || file.state === "ACTIVE"),
    "File not ready. Try a shorter clip.",
  );
  return interaction
    ? { type, mime_type: mime, uri: file.uri }
    : { fileData: { mimeType: mime, fileUri: file.uri } };
}
export async function cleanup() {
  await mkdir(root, { recursive: true });
  const ttl = env.OUTPUT_TTL || "24h";
  const m = /^(\d+)(s|m|h|d)?$/.exec(ttl);
  check(m, "Use OUTPUT_TTL like 24h.");
  const cutoff =
    Date.now() -
    Number(m[1]) * ({ s: 1, m: 60, h: 3600, d: 86400 }[m[2]] ?? 1) * 1000;
  for (const name of await readdir(root)) {
    const path = join(root, name);
    if (
      /^gemini-[\da-f-]{36}\.\w+$/.test(name) &&
      (await stat(path).catch(() => null))?.mtimeMs! < cutoff
    )
      await unlink(path).catch(() => {});
  }
}
export const text = (value: any): ContentBlock => ({
  type: "text",
  text: typeof value === "string" ? value : JSON.stringify(value),
});
export async function save(
  a: any,
  mime: string,
  data: Buffer,
): Promise<ContentBlock[]> {
  check(
    data.length && data.length <= 96 * MB,
    "Empty or oversized output. Request less than 96 MiB.",
  );
  check(
    !env.GEMINI_API_KEY || !data.includes(env.GEMINI_API_KEY),
    "Unsafe media response.",
  );
  const name =
    "gemini-" +
    randomUUID() +
    "." +
    (Object.keys(types).find((k) => types[k] === mime) || "bin");
  const path = join(root, name);
  await mkdir(root, { recursive: true });
  await writeFile(path, data, { flag: "wx", mode: 0o600 });
  const url = destination(a);
  let upload;
  if (url) {
    url.searchParams.set("name", name);
    try {
      const r = await request(url.href, {
        method: a.upload_method || "POST",
        headers: { "content-type": mime },
        body: data as BodyInit,
      });
      upload = { url: url.href, body: (await bytes(r, MB)).toString() };
    } catch {
      throw new Problem(
        "Upload failed or reply exceeded 1 MiB; saved at " + path,
      );
    }
  }
  const blocks = [text({ path, mime, bytes: data.length, upload })];
  if (data.length < Number(env.INLINE_MAX_BYTES ?? MB)) {
    const encoded = data.toString("base64");
    blocks.push(
      mime.startsWith("audio/") || mime.startsWith("image/")
        ? {
            type: mime.startsWith("audio/") ? "audio" : "image",
            data: encoded,
            mimeType: mime,
          }
        : {
            type: "resource",
            resource: {
              uri: pathToFileURL(path).href,
              mimeType: mime,
              blob: encoded,
            },
          },
    );
  }
  return blocks;
}
