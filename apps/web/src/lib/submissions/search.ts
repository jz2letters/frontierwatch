import { isValidUtf8 } from "./preview";

const EXCERPT_MAX_CHARS = 160;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const CURSOR_PAYLOAD_PATTERN = /^v1:([1-9][0-9]*)$/;
const NON_NEGATIVE_INT_PATTERN = /^(0|[1-9][0-9]*)$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const MEDIA_TYPE_PREFIX_PATTERN = /^[!-~]+\/$/;
const MEDIA_TYPE_EXACT_PATTERN = /^[!-~]+\/[ -~]+$/;
const RANGE_BYTES_PREFIX = "bytes=";
const RANGE_SPEC_PATTERN = /^(\d*)-(\d*)$/;

export type ByteRangeResult =
  | { kind: "none" }
  | { kind: "unsatisfiable" }
  | { kind: "partial"; offset: number; length: number; end: number };

export interface MediaTypeFilter {
  kind: "prefix" | "exact";
  value: string;
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateAtWordBoundary(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const slice = text.slice(0, maxChars - 3);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxChars * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}...`;
}

export function extractExcerpt(readme: string | null): string | null {
  if (readme === null || readme.trim().length === 0) {
    return null;
  }

  const lines = readme.split(/\r?\n/);
  let fallbackHeading: string | null = null;
  const paragraph: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) {
      if (paragraph.length > 0) {
        break;
      }
      continue;
    }
    if (/^#{1,6}\s+/.test(line)) {
      if (fallbackHeading === null) {
        fallbackHeading = stripInlineMarkdown(line.replace(/^#{1,6}\s+/, ""));
      }
      if (paragraph.length > 0) {
        break;
      }
      continue;
    }
    if (/^!\[[^\]]*\]\([^)]*\)$/.test(line) || /^([-*_])\1{2,}$/.test(line)) {
      if (paragraph.length > 0) {
        break;
      }
      continue;
    }
    const cleaned = stripInlineMarkdown(line.replace(/^[-*+]\s+/, "").replace(/^>\s*/, ""));
    if (cleaned.length > 0) {
      paragraph.push(cleaned);
      if (paragraph.join(" ").length >= EXCERPT_MAX_CHARS + 40) {
        break;
      }
    }
  }

  const candidate = paragraph.length > 0 ? paragraph.join(" ") : fallbackHeading;
  if (candidate === null || candidate.length === 0) {
    return null;
  }
  return truncateAtWordBoundary(candidate, EXCERPT_MAX_CHARS);
}

export function encodeRelevanceCursor(offset: number): string {
  return btoa(`v1:${offset}`)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function decodeRelevanceCursor(raw: string): number | null {
  if (!BASE64URL_PATTERN.test(raw) || raw.length % 4 === 1) {
    return null;
  }
  const padded = raw
    .replaceAll("-", "+")
    .replaceAll("_", "/")
    .padEnd(Math.ceil(raw.length / 4) * 4, "=");
  const decoded = atob(padded);
  const match = CURSOR_PAYLOAD_PATTERN.exec(decoded);
  if (!match || !match[1]) {
    return null;
  }
  const offset = Number(match[1]);
  return Number.isSafeInteger(offset) && offset > 0 ? offset : null;
}

export function normalizeDirectoryPrefix(raw: string): string | null {
  const normalized = raw.normalize("NFC");
  if (normalized === "") {
    return "";
  }
  if (normalized.startsWith("/") || normalized.includes("\\")) {
    return null;
  }
  const withoutTrailing = normalized.endsWith("/")
    ? normalized.slice(0, -1)
    : normalized;
  if (withoutTrailing.length === 0) {
    return null;
  }
  const segments = withoutTrailing.split("/");
  if (
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    )
  ) {
    return null;
  }
  return `${segments.join("/")}/`;
}

export function prefixUpperBound(prefix: string): string {
  return `${prefix.slice(0, -1)}0`;
}

export function normalizeMediaTypeFilter(raw: string): MediaTypeFilter | null {
  const value = raw.trim().toLowerCase();
  if (MEDIA_TYPE_PREFIX_PATTERN.test(value)) {
    return { kind: "prefix", value };
  }
  if (MEDIA_TYPE_EXACT_PATTERN.test(value)) {
    return { kind: "exact", value };
  }
  return null;
}

export function parseNonNegativeInt(raw: string | null): number | null {
  if (raw === null || !NON_NEGATIVE_INT_PATTERN.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

export function parseSha256Hex(raw: string | null): string | null {
  if (raw === null || !SHA256_PATTERN.test(raw)) {
    return null;
  }
  return raw;
}

export function parseByteRange(
  header: string | null,
  totalBytes: number,
): ByteRangeResult {
  if (header === null) {
    return { kind: "none" };
  }
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith(RANGE_BYTES_PREFIX)) {
    return { kind: "none" };
  }
  const spec = trimmed.slice(RANGE_BYTES_PREFIX.length).trim();
  if (spec.includes(",")) {
    return { kind: "none" };
  }
  const match = RANGE_SPEC_PATTERN.exec(spec);
  if (!match) {
    return { kind: "none" };
  }
  const startRaw = match[1] ?? "";
  const endRaw = match[2] ?? "";
  if (startRaw === "" && endRaw === "") {
    return { kind: "none" };
  }

  if (startRaw === "") {
    const suffixLength = Number(endRaw);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0 || totalBytes === 0) {
      return { kind: "unsatisfiable" };
    }
    const length = Math.min(suffixLength, totalBytes);
    const offset = totalBytes - length;
    return { kind: "partial", offset, length, end: totalBytes - 1 };
  }

  const start = Number(startRaw);
  if (!Number.isSafeInteger(start)) {
    return { kind: "none" };
  }

  if (endRaw === "") {
    if (start >= totalBytes) {
      return { kind: "unsatisfiable" };
    }
    return {
      kind: "partial",
      offset: start,
      length: totalBytes - start,
      end: totalBytes - 1,
    };
  }

  const end = Number(endRaw);
  if (!Number.isSafeInteger(end) || start > end) {
    return { kind: "none" };
  }
  if (start >= totalBytes) {
    return { kind: "unsatisfiable" };
  }
  const clampedEnd = Math.min(end, totalBytes - 1);
  return {
    kind: "partial",
    offset: start,
    length: clampedEnd - start + 1,
    end: clampedEnd,
  };
}

export function decodeTruncatedUtf8(
  bytes: Uint8Array,
  truncated: boolean,
): string | null {
  if (bytes.includes(0x00)) {
    return null;
  }
  if (!truncated) {
    return isValidUtf8(bytes) ? new TextDecoder("utf-8").decode(bytes) : null;
  }
  for (let trim = 0; trim <= 3 && trim <= bytes.length; trim += 1) {
    const candidate = trim === 0 ? bytes : bytes.subarray(0, bytes.length - trim);
    if (isValidUtf8(candidate)) {
      return new TextDecoder("utf-8").decode(candidate);
    }
  }
  return null;
}
