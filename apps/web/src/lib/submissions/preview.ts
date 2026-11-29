export const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;
export const MAX_IMAGE_PREVIEW_BYTES = 10 * 1024 * 1024;
export const MAX_PDF_PREVIEW_BYTES = 20 * 1024 * 1024;
export const MAX_TABLE_PREVIEW_ROWS = 200;

const PERCENT_SEQUENCE_PATTERN = /^(?:[^%]|%[0-9A-Fa-f]{2})*$/;

const IMAGE_MEDIA_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/svg+xml",
]);

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "avif",
  "svg",
]);

const MARKDOWN_MEDIA_TYPES = new Set(["text/markdown", "text/x-markdown"]);

const MARKDOWN_EXTENSIONS = new Set(["md", "markdown"]);

const TEXT_MEDIA_TYPES = new Set([
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/javascript",
  "application/x-javascript",
  "application/typescript",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/sql",
  "application/x-sh",
  "application/jsonl",
  "application/x-ndjson",
]);

const TEXT_EXTENSIONS = new Set([
  "txt",
  "json",
  "jsonl",
  "ndjson",
  "yaml",
  "yml",
  "toml",
  "xml",
  "html",
  "htm",
  "css",
  "js",
  "mjs",
  "cjs",
  "ts",
  "tsx",
  "jsx",
  "py",
  "sh",
  "bash",
  "zsh",
  "sql",
  "rs",
  "go",
  "c",
  "h",
  "cc",
  "cpp",
  "hpp",
  "java",
  "kt",
  "rb",
  "r",
  "tex",
  "bib",
  "log",
  "ini",
  "cfg",
  "conf",
  "env",
  "gitignore",
  "dockerfile",
]);

const TEXT_BASENAMES = new Set(["makefile", "dockerfile", "license"]);

export type PreviewFormat =
  | "markdown"
  | "csv"
  | "tsv"
  | "text"
  | "image"
  | "pdf"
  | "unsupported";

export type FilePreview =
  | { kind: "empty" }
  | { kind: "too_large"; maxBytes: number }
  | { kind: "markdown"; content: string }
  | {
      kind: "table";
      headers: string[];
      rows: string[][];
      totalRows: number;
      truncated: boolean;
    }
  | { kind: "text"; content: string }
  | { kind: "image"; src: string }
  | { kind: "pdf"; src: string }
  | { kind: "unsupported" };

export function encodeFilePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function submissionFilePageUrl(submissionId: number, path: string): string {
  return `/submissions/${submissionId}/files/${encodeFilePath(path)}`;
}

export function isValidPercentEncoded(value: string): boolean {
  if (!PERCENT_SEQUENCE_PATTERN.test(value)) {
    return false;
  }
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === "%") {
      bytes.push(Number.parseInt(value.slice(i + 1, i + 3), 16));
      i += 2;
      continue;
    }
    if (bytes.length > 0) {
      if (!isValidUtf8(Uint8Array.from(bytes))) {
        return false;
      }
      bytes.length = 0;
    }
  }
  return bytes.length === 0 || isValidUtf8(Uint8Array.from(bytes));
}

export function resolveSubmissionRelativePath(
  currentPath: string,
  relativePath: string,
): string | null {
  const stack = currentPath.split("/").slice(0, -1);
  for (const rawSegment of relativePath.split("/")) {
    if (rawSegment === "" || rawSegment === ".") {
      continue;
    }
    if (!isValidPercentEncoded(rawSegment)) {
      return null;
    }
    const segment = decodeURIComponent(rawSegment);
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (stack.length === 0) {
        return null;
      }
      stack.pop();
      continue;
    }
    if (segment.includes("/") || segment.includes("\\")) {
      return null;
    }
    stack.push(segment);
  }
  if (stack.length === 0) {
    return null;
  }
  return stack.join("/").normalize("NFC");
}

function normalizeMediaType(mediaType: string): string {
  const separator = mediaType.indexOf(";");
  const base = separator === -1 ? mediaType : mediaType.slice(0, separator);
  return base.trim().toLowerCase();
}

function pathExtension(path: string): string {
  const name = (path.split("/").at(-1) ?? path).toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) {
    return "";
  }
  return name.slice(dot + 1);
}

function pathBasename(path: string): string {
  return (path.split("/").at(-1) ?? path).toLowerCase();
}

export function classifyPreviewFormat(
  path: string,
  mediaType: string,
): PreviewFormat {
  const mime = normalizeMediaType(mediaType);
  const ext = pathExtension(path);
  const genericMime = mime === "application/octet-stream" || mime === "text/plain";

  if (MARKDOWN_MEDIA_TYPES.has(mime) || (genericMime && MARKDOWN_EXTENSIONS.has(ext))) {
    return "markdown";
  }
  if (mime === "text/csv" || (genericMime && ext === "csv")) {
    return "csv";
  }
  if (mime === "text/tab-separated-values" || (genericMime && ext === "tsv")) {
    return "tsv";
  }
  if (
    IMAGE_MEDIA_TYPES.has(mime) ||
    (mime === "application/octet-stream" && IMAGE_EXTENSIONS.has(ext))
  ) {
    return "image";
  }
  if (mime === "application/pdf" || (mime === "application/octet-stream" && ext === "pdf")) {
    return "pdf";
  }
  if (
    mime.startsWith("text/") ||
    TEXT_MEDIA_TYPES.has(mime) ||
    mime.endsWith("+json") ||
    mime.endsWith("+xml") ||
    (mime === "application/octet-stream" &&
      (TEXT_EXTENSIONS.has(ext) || TEXT_BASENAMES.has(pathBasename(path))))
  ) {
    return "text";
  }
  return "unsupported";
}

export function previewSizeLimit(
  format: Exclude<PreviewFormat, "unsupported">,
): number {
  switch (format) {
    case "image":
      return MAX_IMAGE_PREVIEW_BYTES;
    case "pdf":
      return MAX_PDF_PREVIEW_BYTES;
    case "markdown":
    case "csv":
    case "tsv":
    case "text":
      return MAX_TEXT_PREVIEW_BYTES;
  }
}

export function isPdfMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

export function isValidUtf8(bytes: Uint8Array): boolean {
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 === undefined) {
      return false;
    }
    if (b0 <= 0x7f) {
      i += 1;
      continue;
    }
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      const b1 = bytes[i + 1];
      if (b1 === undefined || b1 < 0x80 || b1 > 0xbf) {
        return false;
      }
      i += 2;
      continue;
    }
    if (b0 === 0xe0) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if (
        b1 === undefined ||
        b2 === undefined ||
        b1 < 0xa0 ||
        b1 > 0xbf ||
        b2 < 0x80 ||
        b2 > 0xbf
      ) {
        return false;
      }
      i += 3;
      continue;
    }
    if ((b0 >= 0xe1 && b0 <= 0xec) || b0 === 0xee || b0 === 0xef) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if (
        b1 === undefined ||
        b2 === undefined ||
        b1 < 0x80 ||
        b1 > 0xbf ||
        b2 < 0x80 ||
        b2 > 0xbf
      ) {
        return false;
      }
      i += 3;
      continue;
    }
    if (b0 === 0xed) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if (
        b1 === undefined ||
        b2 === undefined ||
        b1 < 0x80 ||
        b1 > 0x9f ||
        b2 < 0x80 ||
        b2 > 0xbf
      ) {
        return false;
      }
      i += 3;
      continue;
    }
    if (b0 === 0xf0) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if (
        b1 === undefined ||
        b2 === undefined ||
        b3 === undefined ||
        b1 < 0x90 ||
        b1 > 0xbf ||
        b2 < 0x80 ||
        b2 > 0xbf ||
        b3 < 0x80 ||
        b3 > 0xbf
      ) {
        return false;
      }
      i += 4;
      continue;
    }
    if (b0 >= 0xf1 && b0 <= 0xf3) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if (
        b1 === undefined ||
        b2 === undefined ||
        b3 === undefined ||
        b1 < 0x80 ||
        b1 > 0xbf ||
        b2 < 0x80 ||
        b2 > 0xbf ||
        b3 < 0x80 ||
        b3 > 0xbf
      ) {
        return false;
      }
      i += 4;
      continue;
    }
    if (b0 === 0xf4) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if (
        b1 === undefined ||
        b2 === undefined ||
        b3 === undefined ||
        b1 < 0x80 ||
        b1 > 0x8f ||
        b2 < 0x80 ||
        b2 > 0xbf ||
        b3 < 0x80 ||
        b3 > 0xbf
      ) {
        return false;
      }
      i += 4;
      continue;
    }
    return false;
  }
  return true;
}

export function decodeUtf8Text(bytes: Uint8Array): string | null {
  if (bytes.includes(0x00) || !isValidUtf8(bytes)) {
    return null;
  }
  return new TextDecoder("utf-8").decode(bytes);
}

export function parseDelimitedTable(
  text: string,
  delimiter: "," | "\t",
  maxRows: number,
): {
  headers: string[];
  rows: string[][];
  totalRows: number;
  truncated: boolean;
} {
  const parsed: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = "";
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i += 1;
      }
      row.push(field);
      parsed.push(row);
      row = [];
      field = "";
      continue;
    }
    field += ch;
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    parsed.push(row);
  }

  const headers = parsed[0] ?? [];
  const dataRows = parsed.slice(1);
  const columnCount = Math.max(
    headers.length,
    ...dataRows.slice(0, maxRows).map((r) => r.length),
  );
  const normalizedHeaders = Array.from(
    { length: columnCount },
    (_, index) => headers[index] ?? "",
  );
  const visibleRows = dataRows
    .slice(0, maxRows)
    .map((cells) =>
      Array.from({ length: columnCount }, (_, index) => cells[index] ?? ""),
    );

  return {
    headers: normalizedHeaders,
    rows: visibleRows,
    totalRows: dataRows.length,
    truncated: dataRows.length > maxRows,
  };
}
