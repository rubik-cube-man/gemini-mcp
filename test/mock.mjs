import assert from "node:assert/strict";
const real = fetch;
globalThis.fetch = (url, opts) => {
  if (String(url).startsWith("http://127.0.0.1:")) return real(url, opts);
  assert.equal(
    String(url),
    "https://generativelanguage.googleapis.com/v1beta/models",
  );
  return Response.json({ models: [{ name: "models/mock" }] });
};
