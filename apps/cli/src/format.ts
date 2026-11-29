const RELATIVE_TIME_PATTERN = /^([1-9][0-9]*)([hdw])$/;
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const YEAR_PATTERN = /^[12][0-9]{3}$/;
const NON_NEGATIVE_INT_PATTERN = /^(0|[1-9][0-9]*)$/;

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
  "md",
  "markdown",
  "csv",
  "tsv",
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
  "svg",
]);

const TEXT_BASENAMES = new Set(["makefile", "dockerfile", "license"]);

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(1)} ${units[unitIndex] ?? "TiB"}`;
}

export function formatNumber(value: number): string {
  return value.toLocaleString("en-US");
}

export function formatFileCount(count: number): string {
  return `${formatNumber(count)} ${count === 1 ? "file" : "files"}`;
}

export function formatDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function formatIsoTimestamp(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function formatHandle(handle: string, suspended: boolean): string {
  return suspended ? `@${handle} [suspended]` : `@${handle}`;
}

const CONTROL_CHARACTER_PATTERN =
  /\x1b\[[01]m|[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

export function stripControlCharacters(value: string): string {
  return value.replace(CONTROL_CHARACTER_PATTERN, (match) =>
    match.length === 4 ? match : "",
  );
}

export function stripControlBytes(bytes: Uint8Array): Uint8Array {
  return bytes.filter(
    (byte) => byte === 0x09 || byte === 0x0a || (byte >= 0x20 && byte !== 0x7f),
  );
}

export function printLine(line: string): void {
  console.log(stripControlCharacters(line));
}

export function formatSnippet(snippet: string, isTty: boolean): string {
  if (isTty) {
    return snippet.replace(/\[\[([^\]]+)\]\]/g, "\x1b[1m$1\x1b[0m");
  }
  return snippet.replace(/\[\[([^\]]+)\]\]/g, "[$1]");
}

export function parseTimeBound(
  raw: string,
  boundary: "start" | "end",
): number | null {
  const value = raw.trim();
  if (YEAR_PATTERN.test(value)) {
    const year = Number(value);
    return boundary === "start"
      ? Date.UTC(year, 0, 1)
      : Date.UTC(year + 1, 0, 1) - 1;
  }
  if (NON_NEGATIVE_INT_PATTERN.test(value)) {
    const ms = Number(value);
    return Number.isSafeInteger(ms) ? ms : null;
  }

  const relative = RELATIVE_TIME_PATTERN.exec(value);
  if (relative && relative[1] && relative[2]) {
    const amount = Number(relative[1]);
    const unit = relative[2];
    const unitMs =
      unit === "h"
        ? 60 * 60 * 1000
        : unit === "d"
          ? 24 * 60 * 60 * 1000
          : 7 * 24 * 60 * 60 * 1000;
    return Math.max(0, Date.now() - amount * unitMs);
  }

  const dateOnly = DATE_ONLY_PATTERN.exec(value);
  if (dateOnly && dateOnly[1] && dateOnly[2] && dateOnly[3]) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      return null;
    }
    return boundary === "start"
      ? Date.UTC(year, month - 1, day, 0, 0, 0, 0)
      : Date.UTC(year, month - 1, day, 23, 59, 59, 999);
  }

  const parsed = Date.parse(value);
  return Number.isNaN(parsed) || parsed < 0 ? null : parsed;
}

export function isTextFile(path: string, mediaType: string): boolean {
  const separator = mediaType.indexOf(";");
  const mime = (separator === -1 ? mediaType : mediaType.slice(0, separator))
    .trim()
    .toLowerCase();
  if (
    mime.startsWith("text/") ||
    TEXT_MEDIA_TYPES.has(mime) ||
    mime.endsWith("+json") ||
    mime.endsWith("+xml")
  ) {
    return true;
  }
  if (mime !== "application/octet-stream") {
    return false;
  }
  const basename = (path.split("/").at(-1) ?? path).toLowerCase();
  if (TEXT_BASENAMES.has(basename)) {
    return true;
  }
  const dot = basename.lastIndexOf(".");
  if (dot <= 0 || dot === basename.length - 1) {
    return false;
  }
  return TEXT_EXTENSIONS.has(basename.slice(dot + 1));
}

type DiffOp =
  | { kind: "equal"; line: string }
  | { kind: "delete"; line: string }
  | { kind: "insert"; line: string };

function splitLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const normalized = text.replaceAll("\r\n", "\n");
  const lines = normalized.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  return lines;
}

function diffLines(before: string[], after: string[]): DiffOp[] {
  let prefix = 0;
  while (
    prefix < before.length &&
    prefix < after.length &&
    before[prefix] === after[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midBefore = before.slice(prefix, before.length - suffix);
  const midAfter = after.slice(prefix, after.length - suffix);

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ kind: "equal", line: before[i] ?? "" });
  }

  const m = midBefore.length;
  const n = midAfter.length;
  if (m * n > 2_000_000) {
    for (const line of midBefore) {
      ops.push({ kind: "delete", line });
    }
    for (const line of midAfter) {
      ops.push({ kind: "insert", line });
    }
  } else {
    const dp = new Int32Array((m + 1) * (n + 1));
    const width = n + 1;
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midBefore[i] === midAfter[j]) {
          dp[i * width + j] = (dp[(i + 1) * width + (j + 1)] ?? 0) + 1;
        } else {
          const down = dp[(i + 1) * width + j] ?? 0;
          const right = dp[i * width + (j + 1)] ?? 0;
          dp[i * width + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midBefore[i] === midAfter[j]) {
        ops.push({ kind: "equal", line: midBefore[i] ?? "" });
        i += 1;
        j += 1;
      } else if (
        (dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + (j + 1)] ?? 0)
      ) {
        ops.push({ kind: "delete", line: midBefore[i] ?? "" });
        i += 1;
      } else {
        ops.push({ kind: "insert", line: midAfter[j] ?? "" });
        j += 1;
      }
    }
    while (i < m) {
      ops.push({ kind: "delete", line: midBefore[i] ?? "" });
      i += 1;
    }
    while (j < n) {
      ops.push({ kind: "insert", line: midAfter[j] ?? "" });
      j += 1;
    }
  }

  for (let k = before.length - suffix; k < before.length; k += 1) {
    ops.push({ kind: "equal", line: before[k] ?? "" });
  }

  return ops;
}

export function formatUnifiedDiff(
  path: string,
  beforeText: string,
  afterText: string,
  contextLines = 3,
): string {
  const ops = diffLines(splitLines(beforeText), splitLines(afterText));
  const changedIndices: number[] = [];
  for (let i = 0; i < ops.length; i += 1) {
    if (ops[i]?.kind !== "equal") {
      changedIndices.push(i);
    }
  }

  if (changedIndices.length === 0) {
    return "";
  }

  const hunks: Array<{ start: number; end: number }> = [];
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const prev = hunks.at(-1);
    if (prev && start <= prev.end + 1) {
      prev.end = end;
    } else {
      hunks.push({ start, end });
    }
  }

  const output: string[] = [`--- a/${path}`, `+++ b/${path}`];
  for (const hunk of hunks) {
    let oldStart = 1;
    let newStart = 1;
    for (let i = 0; i < hunk.start; i += 1) {
      const op = ops[i];
      if (!op) {
        continue;
      }
      if (op.kind !== "insert") {
        oldStart += 1;
      }
      if (op.kind !== "delete") {
        newStart += 1;
      }
    }

    let oldCount = 0;
    let newCount = 0;
    const hunkLines: string[] = [];
    for (let i = hunk.start; i <= hunk.end; i += 1) {
      const op = ops[i];
      if (!op) {
        continue;
      }
      if (op.kind === "equal") {
        oldCount += 1;
        newCount += 1;
        hunkLines.push(` ${op.line}`);
      } else if (op.kind === "delete") {
        oldCount += 1;
        hunkLines.push(`-${op.line}`);
      } else {
        newCount += 1;
        hunkLines.push(`+${op.line}`);
      }
    }

    output.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    output.push(...hunkLines);
  }

  return `${output.join("\n")}\n`;
}
