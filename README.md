# Gemini MCP

A TypeScript server for the Google Gemini REST API using the official Model Context Protocol SDK and Node.js 24. Run it as a local process or alongside an MCP client. It makes no Google request at startup. Calls use the server's Google project and can incur charges. Configure quotas and billing at Google. There is no local spend tracking.

## Run

Supply `GEMINI_API_KEY` through the process environment or a secret manager. Discovery, the stock voice list and health checks work without a key.

```sh
git clone https://github.com/rubik-cube-man/gemini-mcp.git
cd gemini-mcp
npm ci                 # prepare compiles TypeScript
node dist/index.js --host 127.0.0.1 --port 8080
```

For an MCP client that launches a subprocess, use `node /absolute/path/to/dist/index.js --stdio`. Alternatively, run the GitHub source with `npx --yes github:rubik-cube-man/gemini-mcp --stdio` after the server lands on main. Pin a reviewed revision with `#<commit>` for reproducibility. No npm registry publication is required.

By default connect a Streamable HTTP client to `http://127.0.0.1:8080/mcp`. This is a stateless JSON POST endpoint. GET and DELETE on that path return 405. `GET /healthz` checks the process only. Command-line host and port override the environment. Stdio opens no port.

**Trust boundary.** There is no built-in client authentication. Any connected client can spend quota, access stored project media, and delete voices. Keep the listener private and put authentication, authorization and transport encryption in front of remote access. Requests with an Origin header are rejected. Use a trusted server-side MCP client. Treat prompts, model output, external media and upload responses as untrusted data.

### Container

```sh
docker build -f Containerfile -t gemini-mcp .
docker run --rm --user 34567:0 -e GEMINI_API_KEY \
  -p 127.0.0.1:8080:8080 gemini-mcp --host 0.0.0.0
```

The example binds all interfaces inside the container and publishes only on host loopback. Use an isolated container network. The default listener works within a shared network namespace. Mount a dedicated writable directory at `/app/output` for persistent files. The image runs as an arbitrary non-root UID in group 0. Main builds publish linux/amd64 images to `ghcr.io/rubik-cube-man/gemini-mcp` with `latest` and `sha-<first 12 commit hex digits>` tags. Use a digest for deployments.

### Kubernetes sidecar

Append this entry to the Pod's `spec.containers`. The main container connects over loopback. Use an exec probe since a node's HTTP probe cannot reach the pod's loopback listener. Replace the tag with a reviewed release. Mount a shared volume with suitable permissions if the client needs direct file access.

```yaml
- name: gemini-mcp
  image: ghcr.io/rubik-cube-man/gemini-mcp:latest
  securityContext:
    runAsNonRoot: true
    runAsGroup: 0
    allowPrivilegeEscalation: false
    capabilities:
      drop: ["ALL"]
  env:
    - name: GEMINI_API_KEY
      valueFrom:
        secretKeyRef:
          name: gemini-api
          key: api-key
  readinessProbe:
    exec:
      command:
        - node
        - -e
        - "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(+!r.ok))"
    timeoutSeconds: 3
```

## Tools

Use `tools/list` for the exact JSON schemas. Each generation, token count, embedding or design call accepts a bare `model` override. Follow-up lookups use the returned ID. Availability, option combinations, quotas and retention depend on Google and your project.

| Tool | Purpose and main arguments |
| --- | --- |
| `list_models` | Discover models and supported methods. Pass `page_token` to continue. Listing alone cannot guarantee access to a paid feature. |
| `generate` | Send `prompt`, optional `system`, `temperature`, `top_p`, `max_tokens`, JSON Schema `schema`, `search`, `url_context`, `code_execution` and either `thinking_level` or `thinking_budget`. Returns grounding metadata when provided. |
| `analyze` | Ask a question with the same settings and a `media` array of images, PDFs, audio or video. |
| `transcribe` | Supply `media` and optionally a prompt for speaker labels, timestamps or translation. Defaults to verbatim transcription. |
| `count_tokens` | Count a prompt and optional media before generation. |
| `embed` | Convert `text` to a vector with optional `dimensions`. |
| `list_stock_voices` | Return 30 built-in names offline. |
| `create_voice` | Store a prompted design using `description`, `display_name`, `gender`, `language` and optional `base_voice`. Returns metadata and saves any audition. |
| `list_voices` | Page through the project's stored voices and Google's catalog without audio samples. |
| `get_voice` | Retrieve metadata, expiry and any sample by `id`. |
| `delete_voice` | Permanently delete a stored design by `id`. |
| `speech` | Generate WAV from `text` with `voice` (default Kore) or ordered `lines`. Use a stock name or a stored voice ID. Direct pace and tone with `style`. |
| `image` | Generate from a prompt or edit images in `media`. Optional `aspect_ratio`. Use `keep_session: true` to receive a `session` for follow-up prompts on the same model. |
| `imagen` | Legacy Imagen prediction from a prompt and optional aspect ratio. |
| `music_start` | Start a stored Lyria job with `prompt`, optional instrumental audio `reference`, `format` (audio/wav or audio/mpeg) and `previous_id` for edits. |
| `music_check` | Read the interaction status once by `id`. |
| `music_fetch` | Save completed model audio by `id`. Input sketches are excluded. |
| `video_start` | Start stored Omni generation with a prompt, optional reference image, `seconds` (3–15), aspect ratio and previous interaction ID. |
| `video_check` | Read the video interaction status once by `id`. |
| `video_fetch` | Save the completed video by `id`. |
| `veo_start` | Start a legacy Veo operation from a prompt and optional `image` and aspect ratio. |
| `veo_check` | Check the full operation name returned as `id`. |
| `veo_fetch` | Download a completed Veo MP4 by operation ID. |

Google has retired [Imagen](https://ai.google.dev/gemini-api/docs/imagen) and [Veo 3.1 Preview](https://ai.google.dev/gemini-api/docs/video). The legacy adapters require compatible models. Use `image` and `video_start` for current models.

For example, call `speech` with the following arguments after replacing the sample ID with one from `create_voice`.

```json
{
  "style": "Measured pace with a pause between lines",
  "lines": [
    {"speaker": "Guide", "voice": "voice_example", "text": "Look up."},
    {"speaker": "Guest", "voice": "Puck", "text": "Is that Saturn?", "style": "Curious"}
  ]
}
```

For long jobs, keep the start response's ID, check with backoff and fetch when completed. Music and Omni use background Interactions with storage enabled. Each check does one GET and may transfer the full result from Google. Network operations share a 50-second deadline per call. A timeout can leave a paid request running. Check existing jobs before starting another. Image sessions retain full turns in memory for 15 minutes of inactivity, with up to four sessions and less than 24 MiB of serialized history per session. Replaying history can increase token use. Keep session IDs private and route calls to the same process.

## Settings

| Environment variable | Default | Meaning |
| --- | --- | --- |
| GEMINI_API_KEY | unset | Sole Google credential, sent only to the Gemini API |
| HOST | 127.0.0.1 | HTTP listener |
| PORT | 8080 | HTTP port |
| TEXT_MODEL | gemini-3.6-flash | Generate, analyze, transcribe and count |
| EMBED_MODEL | gemini-embedding-2 | Embeddings |
| TTS_MODEL | gemini-3.8-flash-tts | Speech |
| VOICE_MODEL | gemini-3.8-flash-tts | Voice design |
| IMAGE_MODEL | gemini-nano-banana-3 | Image creation and editing |
| IMAGEN_MODEL | imagen-4.0-generate-001 | Legacy Imagen |
| MUSIC_MODEL | lyria-4 | Music |
| VIDEO_MODEL | gemini-omni-1.2-flash | Video interactions |
| VEO_MODEL | veo-3.1-generate-preview | Legacy Veo |
| INPUT_DIRS | empty | Comma-separated local input roots |
| INPUT_ALLOWED_URL_PREFIXES | empty | Comma-separated HTTPS media prefixes |
| OUTPUT_DIR | ./output | Dedicated directory relative to working directory or absolute path |
| OUTPUT_TTL | 24h | Local lifetime, seconds or integer with s, m, h or d suffix |
| INLINE_MAX_BYTES | 1048576 | Exclusive per-file threshold, zero disables inline results |
| UPLOAD_ALLOWED_PREFIXES | empty | Comma-separated upload prefixes, HTTP or HTTPS |

## Media and security

Accepts base64 data URLs such as `data:image/png;base64,...`, HTTPS URLs with an allowed prefix and correct Content-Type, or regular files under configured roots. Local paths resolve from the working directory. Symlinks and parent traversal are refused. Keep input roots read-only and separate from secrets and outputs. Empty allowlists disable the respective access. Google Search, URL context and code execution run at Google. Local media allowlists do not constrain Google's own grounding requests.

Up to six media items per array, 64 MiB each, with a 96 MiB HTTP request limit including base64. For a request with N items, items above 10 MiB divided by N use the [Files API](https://ai.google.dev/gemini-api/docs/files) with a short processing wait. Legacy Veo image input uses inline bytes. Google storage and retention are separate from local cleanup. Google JSON responses are capped at 136 MiB and individual output files at 96 MiB. Allow adequate memory for buffering and decoding.

File-producing calls always save a unique file and return JSON text containing the server path, MIME type and byte count. Only generated filenames are swept at startup and every minute. Small results also include MCP image, audio or embedded resource blocks. A remote client cannot read a server path unless it shares storage.

Optionally supply `upload_to` and `upload_method` (POST by default, or PUT). Each file is sent as raw bytes with its Content-Type and a generated `name` query parameter. The reply includes the final URL and endpoint response body as text (up to 1 MiB). Upload failure leaves the local copy. Avoid credentials in URLs or response bodies as clients see both.

Use trusted, narrowly scoped prefixes ending in a slash, for example `https://media.example.org/incoming/`. Both original and normalized URLs must match and the origin must agree. Redirects and embedded credentials are refused. Keep DNS and destination services under trusted control and restrict egress. Avoid forwarders, user-controlled hosts and endpoints that reinterpret paths. Prefer HTTPS for uploads.

## Development

Run `npm ci && npm test` with Node 24. Tests use mocked responses and exercise both transports. Pull requests build and smoke-test the container. Main also publishes it. See the [REST reference](https://ai.google.dev/api), [speech guide](https://ai.google.dev/gemini-api/docs/speech-generation), [voices reference](https://ai.google.dev/api/voices), [Lyria guide](https://ai.google.dev/gemini-api/docs/music-generation) and [Omni guide](https://ai.google.dev/gemini-api/docs/omni).

[MIT license](LICENSE)
