// The one sanctioned try-catch in this app (approved by JZ, 2026-11-29).
// JSON.parse has no non-throwing form, and request bodies are untrusted input:
// without this, malformed JSON from a client surfaces as a 500 instead of the
// 400 the spec promises. Callers treat `undefined` as an invalid request.
// Do not use this to hide errors from trusted sources.
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
